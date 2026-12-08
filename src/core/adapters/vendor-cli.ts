import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { criticCli } from "../config.ts";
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

// Checked in one live run: plan mode left the tree alone. Print mode ignores stdin, so the prompt
// names the snapshot file.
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

// What keeps other people's instructions out of the `claude` Critic, in both of its modes: no hooks (plugins
// inject text at session start), no auto-memory, no CLAUDE.md, AGENTS.md or rules files. Checked in live runs
// on 2026-12-08: without it, all of those reached the Critic, a project CLAUDE.md that claims to override
// everything included. MCP server instructions cannot be excluded without the servers; the prompt covers them.
export const CRITIC_SETTINGS = JSON.stringify({
  disableAllHooks: true,
  autoMemoryEnabled: false,
  claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md", "**/.claude/rules/**"],
});

// The Critic as `claude`: only the read tools exist and no MCP server is loaded, so it cannot write.
// `--setting-sources ""`: no user or project settings files.
// The prompt goes directly after `-p` because `--tools` is variadic.
//
// With `extraAllowedTools` (skills, MCP tools), the settings and MCP servers that provide them must load. Their
// allow rules and permission mode then apply too, hence `--disallowedTools` as for the Builder.
// `--tools` lists the built-in tools that exist; `--allowedTools` is what may run without a permission prompt,
// which print mode cannot answer. So `Bash(codegraph explore:*)` adds Bash but allows only that command.
export function claudeCriticArgs(prompt: string, model: string, extraAllowedTools: string[] = []): string[] {
  assertPromptSize(prompt);
  const head = ["-p", prompt, ...(model ? ["--model", model] : [])];
  if (!extraAllowedTools.length) return [...head, "--tools", "Read,Glob,Grep", "--strict-mcp-config", "--setting-sources", "", "--settings", CRITIC_SETTINGS];
  const builtIn = extraAllowedTools.filter((t) => !t.startsWith("mcp__")).map((t) => t.split("(")[0]!).filter(Boolean);
  return [
    ...head,
    "--tools", [...new Set(["Read", "Glob", "Grep", ...builtIn])].join(","),
    "--allowedTools", extraAllowedTools.join(","),
    "--disallowedTools", DISALLOWED_TOOLS.join(","),
    "--settings", CRITIC_SETTINGS,
  ];
}

// Resolves to stdout. The child gets no stdin.
// Rejects with exit code 130 if `o.signal` aborted, 2 if the binary or `o.cwd` is missing, else 1.
// `requireOutput`: a blank stdout is a failure too. `agy` exits 0 with nothing on stdout when a tool it
// tried was denied a permission, and says why on stderr only.
export function runCli(cmd: string, args: string[], o: { cwd: string; timeoutMs: number; signal?: AbortSignal; requireOutput?: boolean }): Promise<string> {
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

    // ponytail: only the direct child is signalled; kill the process group if vendor CLIs are seen leaving orphans.
    const child = spawn(cmd, args, { cwd: o.cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], signal }) as ChildProcessByStdio<null, Readable, Readable>;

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
      if (code === 0 && o.requireOutput && !stdout.trim()) return reject(new PeerloopError(`${cmd} printed nothing: ${stderr.trim() || "no error output either"}`, 1));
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
      async review({ prompt, cwd, signal }) {
        const cmd = criticCli(config);
        const args = cmd === "claude" ? claudeCriticArgs(prompt, config.critic.model, config.critic.extraAllowedTools) : agyArgs(prompt, config.critic.model);
        return runCli(cmd, args, { cwd, signal, timeoutMs: config.timeoutSeconds * 1000, requireOutput: true });
      },
    },
  };
}
