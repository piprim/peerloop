import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { onPath, requireVendorClis } from "../src/core/adapters/detect.ts";
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, MAX_STDOUT_BYTES, agyArgs, claudeArgs, CRITIC_SETTINGS, claudeCriticArgs, runCli } from "../src/core/adapters/vendor-cli.ts";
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

test("agy argv without and with a model", () => {
  assert.deepEqual(agyArgs("P", ""), ["--mode", "plan", "-p", "P"]);
  assert.deepEqual(agyArgs("P", "m"), ["--mode", "plan", "--model", "m", "-p", "P"]);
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
  assert.equal(agyArgs(prompt, "").at(-1), prompt);
});

test("oversized prompt throws", () => {
  const big = "x".repeat(100_001);
  assert.throws(() => agyArgs(big, ""), /byte limit/);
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

test("runCli SIGKILLs a child that ignores SIGTERM", { timeout: 10000 }, async () => {
  const pidFile = join(await mkdtemp(join(tmpdir(), "peerloop-pid-")), "pid");
  // The pid is written after the trap is installed, so seeing it proves SIGTERM is being ignored.
  const script = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 10000)`;
  const ac = new AbortController();
  const running = runCli(node, ["-e", script], { cwd: tmpdir(), timeoutMs: 9000, signal: ac.signal });
  let pidText = "";
  for (const end = Date.now() + 5000; !pidText && Date.now() < end; ) {
    pidText = await readFile(pidFile, "utf8").catch(() => "");
    if (!pidText) await sleep(20);
  }
  assert.ok(pidText, "child wrote its pid file");
  ac.abort();
  await assert.rejects(running, fails(130, /interrupted/));
  const pid = Number(pidText);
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

test("runCli kills a child whose stdout passes the limit and rejects with exit code 1", { timeout: 5000 }, async () => {
  assert.equal(MAX_STDOUT_BYTES, 10 * 1024 * 1024);
  const script = `const chunk = 'x'.repeat(1024 * 1024); for (let i = 0; i < 11; i++) process.stdout.write(chunk); setTimeout(() => {}, 10000)`;
  await assert.rejects(runCli(node, ["-e", script], opts), fails(1, new RegExp(`${MAX_STDOUT_BYTES} bytes`)));
});

test("runCli reports a missing working directory with exit code 2", async () => {
  const cwd = join(tmpdir(), "peerloop-definitely-missing-dir");
  await assert.rejects(runCli(node, ["-e", ""], { ...opts, cwd }), fails(2, new RegExp(`working directory does not exist: ${cwd}`)));
});

test("runCli does not hang on stdin", async () => {
  const script = "process.stdin.resume(); process.stdin.on('end', () => console.log('eof'))";
  assert.equal(await runCli(node, ["-e", script], opts), "eof\n");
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
  assert.throws(() => requireVendorClis(DEFAULT_CONFIG, ["builder", "critic"], env), fails(2, /claude.*agy/));
});

test("requireVendorClis rejects the pi backend", async () => {
  const env = { PATH: await binDir("claude", "agy") };
  assert.throws(() => requireVendorClis({ ...DEFAULT_CONFIG, backend: "pi" }, ["builder"], env), fails(2, /not available yet/));
});

test("requireVendorClis only checks what is needed", async () => {
  const env = { PATH: await binDir("agy") };
  assert.doesNotThrow(() => requireVendorClis(DEFAULT_CONFIG, ["critic"], env));
});

test("requireVendorClis rejects builder.backend pi when claude is needed", async () => {
  const env = { PATH: await binDir("claude", "agy") };
  const config = { ...DEFAULT_CONFIG, builder: { ...DEFAULT_CONFIG.builder, backend: "pi" } };
  assert.throws(() => requireVendorClis(config, ["builder", "critic"], env), fails(2, /not available yet/));
  assert.doesNotThrow(() => requireVendorClis(config, ["critic"], env));
});

test("requireVendorClis rejects critic.backend pi when agy is needed", async () => {
  const env = { PATH: await binDir("claude", "agy") };
  const config = { ...DEFAULT_CONFIG, critic: { ...DEFAULT_CONFIG.critic, backend: "pi" } };
  assert.throws(() => requireVendorClis(config, ["critic"], env), fails(2, /not available yet/));
  assert.doesNotThrow(() => requireVendorClis(config, ["builder"], env));
});

for (const backend of ["auto", "vendor-cli", "agy"]) {
  test(`requireVendorClis wants agy, never gemini, with critic.backend ${backend}`, async () => {
    const config = { ...DEFAULT_CONFIG, critic: { ...DEFAULT_CONFIG.critic, backend } };
    const withAgy = { PATH: await binDir("agy") };
    const withGemini = { PATH: await binDir("gemini") };
    assert.doesNotThrow(() => requireVendorClis(config, ["critic"], withAgy));
    assert.throws(() => requireVendorClis(config, ["critic"], withGemini), fails(2, /agy/));
  });
}

test("requireVendorClis checks roborev when it is needed", async () => {
  const withRoborev = { PATH: await binDir("roborev") };
  assert.doesNotThrow(() => requireVendorClis(DEFAULT_CONFIG, ["roborev"], withRoborev));
  const empty = { PATH: await binDir() };
  assert.throws(() => requireVendorClis(DEFAULT_CONFIG, ["roborev"], empty), fails(2, /roborev/));
});

test("requireVendorClis rejects critic.backend pi when roborev is needed", async () => {
  const config = { ...DEFAULT_CONFIG, critic: { ...DEFAULT_CONFIG.critic, backend: "pi" } };
  const env = { PATH: await binDir("roborev") };
  assert.throws(() => requireVendorClis(config, ["roborev"], env), fails(2, /not available yet/));
});

test("claude critic argv is read-only, without and with a model", () => {
  assert.deepEqual(claudeCriticArgs("P", ""), ["-p", "P", "--tools", "Read,Glob,Grep", "--strict-mcp-config", "--setting-sources", "", "--settings", CRITIC_SETTINGS]);
  assert.deepEqual(claudeCriticArgs("P", "m"), ["-p", "P", "--model", "m", "--tools", "Read,Glob,Grep", "--strict-mcp-config", "--setting-sources", "", "--settings", CRITIC_SETTINGS]);
});

test("requireVendorClis wants claude, not agy, for an anthropic Critic", async () => {
  const config = { ...DEFAULT_CONFIG, critic: { ...DEFAULT_CONFIG.critic, provider: "anthropic" } };
  const withClaude = { PATH: await binDir("claude") };
  const withAgy = { PATH: await binDir("agy") };
  assert.doesNotThrow(() => requireVendorClis(config, ["builder", "critic"], withClaude));
  assert.throws(() => requireVendorClis(config, ["builder", "critic"], withAgy), fails(2, /not found on PATH: claude$/));
});

test("claude critic argv with extra tools loads settings without hooks", () => {
  const extra = ["Skill", "mcp__codegraph__codegraph_explore", "Bash(codegraph explore:*)", "Bash(graphify query:*)"];
  assert.deepEqual(claudeCriticArgs("P", "", extra), [
    "-p", "P",
    "--tools", "Read,Glob,Grep,Skill,Bash",
    "--allowedTools", extra.join(","),
    "--disallowedTools", DISALLOWED_TOOLS.join(","),
    "--settings", CRITIC_SETTINGS,
  ]);
  // An entry with no base name adds nothing to --tools.
  assert.equal(claudeCriticArgs("P", "", ["(foo)"])[3], "Read,Glob,Grep");
});

test("the claude Critic's settings keep hooks, memory and instruction files out", () => {
  const settings = JSON.parse(CRITIC_SETTINGS);
  assert.equal(settings.disableAllHooks, true);
  assert.equal(settings.autoMemoryEnabled, false);
  for (const glob of ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md", "**/.claude/rules/**"]) assert.ok(settings.claudeMdExcludes.includes(glob), glob);
});

test("runCli with requireOutput fails on empty stdout and reports stderr", async () => {
  const dir = await binDir();
  await writeFile(join(dir, "quiet"), "#!/bin/sh\necho 'no output produced: permission denied' >&2\nprintf ' \\n'\n", { mode: 0o755 });
  const run = (requireOutput: boolean) => runCli(join(dir, "quiet"), [], { cwd: dir, timeoutMs: 5000, requireOutput });
  assert.equal((await run(false)).trim(), "");
  await assert.rejects(run(true), fails(1, /quiet printed nothing: no output produced: permission denied/));
  await writeFile(join(dir, "silent"), "#!/bin/sh\n", { mode: 0o755 });
  await assert.rejects(runCli(join(dir, "silent"), [], { cwd: dir, timeoutMs: 5000, requireOutput: true }), fails(1, /silent printed nothing: no error output either/));
});
