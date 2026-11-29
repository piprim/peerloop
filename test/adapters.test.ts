import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { onPath, requireVendorClis } from "../src/core/adapters/detect.ts";
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, claudeArgs, geminiArgs, runCli } from "../src/core/adapters/vendor-cli.ts";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import { PeerloopError } from "../src/core/types.ts";

const node = process.execPath;
const opts = { cwd: tmpdir(), timeoutMs: 5000 };
const sleeper = ["-e", "setTimeout(() => {}, 5000)"];

const fails = (exitCode: number, message: RegExp = /./) => (e: unknown) => {
  assert.ok(e instanceof PeerloopError, String(e));
  assert.equal(e.exitCode, exitCode);
  assert.match(e.message, message);
  return true;
};

async function binDir(...names: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "peerloop-bin-"));
  for (const name of names) {
    await writeFile(join(dir, name), "#!/bin/sh\n");
    await chmod(join(dir, name), 0o755);
  }
  return dir;
}

test("gemini argv without a model", () => {
  assert.deepEqual(geminiArgs("P", ""), ["--approval-mode=plan", "--skip-trust", "-p", "P"]);
});

test("gemini argv with a model", () => {
  assert.deepEqual(geminiArgs("P", "pro"), ["--approval-mode=plan", "--skip-trust", "-m", "pro", "-p", "P"]);
});

test("claude argv", () => {
  assert.deepEqual(claudeArgs("P", "", []), [
    "-p", "P", "--allowedTools", ALLOWED_TOOLS.join(","), "--disallowedTools", DISALLOWED_TOOLS.join(","),
  ]);
});

test("claude argv with model and extra tools", () => {
  assert.deepEqual(claudeArgs("P", "opus", ["Bash(make test:*)"]), [
    "-p", "P", "--model", "opus",
    "--allowedTools", [...ALLOWED_TOOLS, "Bash(make test:*)"].join(","),
    "--disallowedTools", DISALLOWED_TOOLS.join(","),
  ]);
});

test("tool lists have the specified entries", () => {
  assert.deepEqual(ALLOWED_TOOLS, [
    "Read", "Edit", "Write", "Glob", "Grep",
    "Bash(npm test:*)", "Bash(pnpm test:*)", "Bash(cargo test:*)", "Bash(go test:*)", "Bash(pytest:*)",
    "Bash(node --test:*)", "Bash(git status:*)", "Bash(git diff:*)",
  ]);
  assert.deepEqual(DISALLOWED_TOOLS, [
    "Bash(git commit:*)", "Bash(git push:*)", "Bash(git reset:*)", "Bash(git clean:*)",
  ]);
});

test("prompt with quotes, backticks and newlines stays one argv element", () => {
  const prompt = 'a "b" `c`\n$(d)';
  assert.equal(geminiArgs(prompt, "").at(-1), prompt);
});

test("oversized prompt throws", () => {
  const big = "x".repeat(100_001);
  assert.throws(() => geminiArgs(big, ""), /byte limit/);
  assert.throws(() => claudeArgs(big, "", []), /byte limit/);
});

test("runCli resolves stdout", async () => {
  assert.equal(await runCli(node, ["-e", "console.log('hi')"], opts), "hi\n");
});

test("runCli rejects a non-zero exit with exit code 1 and stderr in the message", async () => {
  await assert.rejects(runCli(node, ["-e", "console.error('boom'); process.exit(3)"], opts), fails(1, /code 3[\s\S]*boom/));
});

test("runCli reports the tail of stdout when stderr is empty", async () => {
  const script = "process.stdout.write('x'.repeat(100000) + 'API KEY MISSING'); process.exitCode = 1";
  await assert.rejects(runCli(node, ["-e", script], opts), (e: unknown) => {
    fails(1, /code 1: x*API KEY MISSING$/)(e);
    assert.ok((e as Error).message.length < 5000);
    return true;
  });
});

test("runCli keeps only the tail of a large stderr", async () => {
  const script = "process.stderr.write('x'.repeat(100000) + 'LAST'); process.exitCode = 1";
  await assert.rejects(runCli(node, ["-e", script], opts), (e: unknown) => {
    fails(1, /LAST/)(e);
    assert.ok((e as Error).message.length < 5000);
    return true;
  });
});

test("runCli rejects a missing binary with exit code 2", async () => {
  await assert.rejects(runCli("definitely-not-a-binary", [], opts), fails(2, /definitely-not-a-binary/));
});

test("runCli timeout rejects with exit code 1", { timeout: 2000 }, async () => {
  await assert.rejects(runCli(node, sleeper, { cwd: tmpdir(), timeoutMs: 50 }), fails(1, /timed out/));
});

test("runCli interrupt rejects with exit code 130", { timeout: 2000 }, async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 50);
  await assert.rejects(runCli(node, sleeper, { ...opts, signal: ac.signal }), fails(130, /interrupted/));
});

test("runCli with an already aborted signal rejects with exit code 130 without spawning", async () => {
  // A spawn of this binary would reject with exit code 2 instead.
  await assert.rejects(runCli("definitely-not-a-binary", [], { ...opts, signal: AbortSignal.abort() }), fails(130));
});

// The child exits at once but a grandchild keeps its stdout pipe open.
const orphan = [
  "-e",
  "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'inherit' }).unref()",
];

test("runCli times out when a grandchild holds the pipes open", { timeout: 2000 }, async () => {
  await assert.rejects(runCli(node, orphan, { cwd: tmpdir(), timeoutMs: 500 }), fails(1, /timed out/));
});

test("runCli SIGKILLs a child that ignores SIGTERM", { timeout: 8000 }, async () => {
  const pidFile = join(await mkdtemp(join(tmpdir(), "peerloop-pid-")), "pid");
  // The pid is written after the trap is installed, so reading it proves SIGTERM was being ignored.
  const script = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 10000)`;
  // 500 ms, not 50: the child must be up and trapping before the timeout fires.
  await assert.rejects(runCli(node, ["-e", script], { cwd: tmpdir(), timeoutMs: 500 }), fails(1, /timed out/));
  const pid = Number(await readFile(pidFile, "utf8"));
  const alive = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  assert.ok(alive(), "rejects without waiting for the grace period");
  for (const end = Date.now() + 3000; alive() && Date.now() < end; ) await sleep(50);
  const survived = alive();
  if (survived) process.kill(pid, "SIGKILL");
  assert.equal(survived, false);
});

test("runCli does not hang on stdin", async () => {
  const script = "process.stdin.resume(); process.stdin.on('end', () => console.log('eof'))";
  assert.equal(await runCli(node, ["-e", script], opts), "eof\n");
});

test("runCli delivers stdin to the child", async () => {
  const script = "let s = ''; process.stdin.setEncoding('utf8').on('data', (c) => (s += c)).on('end', () => process.stdout.write(s.toUpperCase()))";
  assert.equal(await runCli(node, ["-e", script], { ...opts, stdin: "snap\nshot" }), "SNAP\nSHOT");
});

test("runCli reports the exit status of a child that exits without reading a large stdin", async () => {
  const script = "process.stderr.write('gone'); process.exit(4)";
  await assert.rejects(runCli(node, ["-e", script], { ...opts, stdin: "x".repeat(8 * 1024 * 1024) }), fails(1, /code 4[\s\S]*gone/));
});

test("onPath finds a binary in a given PATH", async () => {
  const dir = await binDir("foo");
  assert.equal(onPath("foo", { PATH: dir }), true);
  assert.equal(onPath("bar", { PATH: dir }), false);
});

test("onPath ignores non-executable files and directories", async () => {
  const dir = await binDir();
  await writeFile(join(dir, "plain"), "", { mode: 0o644 });
  await mkdir(join(dir, "sub"));
  assert.equal(onPath("plain", { PATH: dir }), false);
  assert.equal(onPath("sub", { PATH: dir }), false);
});

test("requireVendorClis names the missing binaries", async () => {
  const env = { PATH: await binDir() };
  assert.throws(() => requireVendorClis(DEFAULT_CONFIG, ["claude", "gemini"], env), fails(2, /claude.*gemini/));
});

test("requireVendorClis rejects the pi backend", async () => {
  const env = { PATH: await binDir("claude", "gemini") };
  assert.throws(() => requireVendorClis({ ...DEFAULT_CONFIG, backend: "pi" }, ["claude"], env), fails(2, /not available yet/));
});

test("requireVendorClis only checks what is needed", async () => {
  const env = { PATH: await binDir("gemini") };
  assert.doesNotThrow(() => requireVendorClis(DEFAULT_CONFIG, ["gemini"], env));
});
