import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { assertPromptSize } from "../prompts.ts";
import { PeerloopError } from "../types.ts";
import type { BuilderAdapter, Config, CriticAdapter } from "../types.ts";

export const ALLOWED_TOOLS: readonly string[] = [
  "Read", "Edit", "Write", "Glob", "Grep",
  "Bash(npm test:*)", "Bash(pnpm test:*)", "Bash(cargo test:*)", "Bash(go test:*)", "Bash(pytest:*)",
  "Bash(node --test:*)", "Bash(git status:*)", "Bash(git diff:*)",
];
export const DISALLOWED_TOOLS: readonly string[] = [
  "Bash(git commit:*)", "Bash(git push:*)", "Bash(git reset:*)", "Bash(git clean:*)",
];

const OUTPUT_TAIL_CHARS = 4096;
const KILL_GRACE_MS = 2000;
// A review or build log beyond this is a runaway child, not output worth keeping in memory.
export const MAX_STDOUT_BYTES = 10 * 1024 * 1024;

// `--skip-trust`: in an untrusted folder Gemini silently drops plan mode.
export function geminiArgs(prompt: string, model: string): string[] {
  assertPromptSize(prompt);
  return ["--approval-mode=plan", "--skip-trust", ...(model ? ["-m", model] : []), "-p", prompt];
}

// Checked in one live run: plan mode left the tree alone, and print mode ignores stdin, so agy gets
// no stdin and relies on the prompt naming the snapshot file.
export function agyArgs(prompt: string, model: string): string[] {
  assertPromptSize(prompt);
  return ["--mode", "plan", ...(model ? ["--model", model] : []), "-p", prompt];
}

// The prompt goes directly after `-p` because `--allowedTools` is variadic.
export function claudeArgs(prompt: string, model: string, extraAllowedTools: string[]): string[] {
  assertPromptSize(prompt);
  return [
    "-p", prompt,
    ...(model ? ["--model", model] : []),
    "--allowedTools", [...ALLOWED_TOOLS, ...extraAllowedTools].join(","),
    "--disallowedTools", DISALLOWED_TOOLS.join(","),
  ];
}

// Resolves to stdout. `o.stdin`, when given, is written to the child and the pipe closed; otherwise stdin is ignored.
// Rejects with exit code 130 if `o.signal` aborted, 2 if the binary or `o.cwd` is missing, else 1.
export function runCli(cmd: string, args: string[], o: { cwd: string; timeoutMs: number; signal?: AbortSignal; stdin?: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new PeerloopError("interrupted", 130));
    const timeout = AbortSignal.timeout(o.timeoutMs);
    const overflow = new AbortController();
    const signal = AbortSignal.any([...(o.signal ? [o.signal] : []), timeout, overflow.signal]);
    const abortError = () =>
      o.signal?.aborted
        ? new PeerloopError("interrupted", 130)
        : overflow.signal.aborted
          ? new PeerloopError(`${cmd} wrote more than ${MAX_STDOUT_BYTES} bytes to stdout`, 1)
          : new PeerloopError(`${cmd} timed out after ${o.timeoutMs / 1000}s`, 1);

    const stdin = o.stdin === undefined ? "ignore" : "pipe";
    // ponytail: only the direct child is signalled; kill the process group if vendor CLIs are seen leaving orphans.
    const child = spawn(cmd, args, { cwd: o.cwd, shell: false, stdio: [stdin, "pipe", "pipe"], signal }) as ChildProcessByStdio<Writable | null, Readable, Readable>;
    // A child that exits without reading raises EPIPE here; its exit status is what gets reported.
    child.stdin?.on("error", () => {}).end(o.stdin);

    let stdout = "";
    let stdoutBytes = 0;
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk);
      if (stdoutBytes > MAX_STDOUT_BYTES) overflow.abort();
      else stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-OUTPUT_TAIL_CHARS)));

    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      // A grandchild can hold the pipes open after the child is gone, which would delay `close` forever.
      child.stdout.destroy();
      child.stderr.destroy();
      // A child that ignores SIGTERM would otherwise keep running, and keep this process alive.
      if (child.exitCode === null && child.signalCode === null) killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.on("exit", () => clearTimeout(killTimer));

    child.on("error", (e: NodeJS.ErrnoException) => {
      if (signal.aborted) return reject(abortError());
      // spawn reports a missing cwd as ENOENT too, which would blame the binary.
      if (!existsSync(o.cwd)) return reject(new PeerloopError(`working directory does not exist: ${o.cwd}`, 2));
      reject(new PeerloopError(`cannot run ${cmd}: ${e.message}`, e.code === "ENOENT" ? 2 : 1));
    });
    child.on("close", (code, killedBy) => {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) return reject(abortError());
      if (code === 0) return resolve(stdout);
      const how = killedBy ? `was killed by ${killedBy}` : `exited with code ${code}`;
      // Some CLIs report errors on stdout only.
      const detail = stderr.trim() || stdout.trim().slice(-OUTPUT_TAIL_CHARS);
      reject(new PeerloopError(`${cmd} ${how}: ${detail}`, 1));
    });
  });
}

export function createVendorAdapters(config: Config): { builder: BuilderAdapter; critic: CriticAdapter } {
  return {
    builder: {
      async run({ prompt, cwd, signal }) {
        const { model, extraAllowedTools, timeoutSeconds } = config.builder;
        await runCli("claude", claudeArgs(prompt, model, extraAllowedTools), { cwd, signal, timeoutMs: timeoutSeconds * 1000 });
      },
    },
    critic: {
      async review({ prompt, cwd, signal, stdin }) {
        const agy = config.critic.backend === "agy";
        const args = (agy ? agyArgs : geminiArgs)(prompt, config.critic.model);
        return runCli(agy ? "agy" : "gemini", args, { cwd, signal, stdin: agy ? undefined : stdin, timeoutMs: config.timeoutSeconds * 1000 });
      },
    },
  };
}
