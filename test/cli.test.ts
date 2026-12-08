import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { access, chmod, constants, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli/main.ts";
import { git } from "../src/core/git-snapshot.ts";
import { makeRepo } from "./helpers.ts";

const BIN = fileURLToPath(new URL("../bin/peerloop.mjs", import.meta.url));
const CRITIC_BIN = fileURLToPath(new URL("../bin/peerloop-critic.mjs", import.meta.url));

const APPROVE = "printf 'ok\\nVERDICT: APPROVED\\n'";
const REJECT = "printf 'no\\nVERDICT: CHANGES_REQUIRED\\n'";
const CLAUDE = `[ -f spec-plan.md ] || echo plan > spec-plan.md; echo "feat: x" > COMMIT_MSG`;

// Every temp directory (repos, stub dirs) is removed once the file's tests are done.
const temps: string[] = [];
after(() => Promise.all(temps.map((dir) => rm(dir, { recursive: true, force: true }))));
const track = (dir: string) => (temps.push(dir), dir);
const tempDir = async (prefix: string) => track(await mkdtemp(join(tmpdir(), prefix)));

// The first executable of that name on the real PATH (no /usr/bin or /bin on NixOS).
async function which(bin: string): Promise<string> {
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const file = join(dir, bin);
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  throw new Error(`${bin} not found on PATH`);
}

async function stubBin(dir: string, name: string, script: string): Promise<void> {
  await writeFile(join(dir, name), `#!/bin/sh\n${script}\n`);
  await chmod(join(dir, name), 0o755);
}

// A directory holding stubs for both vendor CLIs, so a real `claude` or `agy` later on PATH is never reached.
async function stubs(agy = APPROVE, claude = CLAUDE): Promise<string> {
  const dir = await tempDir("peerloop-bin-");
  await stubBin(dir, "claude", claude);
  await stubBin(dir, "agy", agy);
  return dir;
}

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function cli(
  args: string[],
  o: { cwd: string; pathDir: string; hermetic?: boolean; bin?: string; onSpawn?: (child: ChildProcess) => void },
): Promise<Result> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("PEERLOOP_")) delete env[key];
  env.PATH = o.hermetic ? o.pathDir : `${o.pathDir}${delimiter}${process.env.PATH}`;
  env.HOME = o.pathDir; // keeps a user config file out of the test
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [o.bin ?? BIN, ...args], { cwd: o.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => (stdout += c));
    child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr += c));
    child.on("error", fail);
    child.on("close", (code) => done({ code, stdout, stderr }));
    o.onSpawn?.(child);
  });
}

async function repoWithSpec(name = "spec.md"): Promise<string> {
  const repo = track(await makeRepo());
  await writeFile(join(repo, name), "# spec\n");
  await git(repo, ["add", name]);
  await git(repo, ["commit", "-m", "spec"]);
  return repo;
}

async function escalated(): Promise<{ repo: string; pathDir: string; result: Result }> {
  const repo = await repoWithSpec();
  const pathDir = await stubs(REJECT);
  const result = await cli(["run", "spec.md", "--max-rounds", "1"], { cwd: repo, pathDir });
  return { repo, pathDir, result };
}

const commitCount = async (repo: string) => (await git(repo, ["rev-list", "--count", "HEAD"])).trim();

test("run completes end to end with stub CLIs", async () => {
  const repo = await repoWithSpec();
  const pathDir = await stubs();
  // These stubs record their argv, so a mis-wired adapter fails this test.
  await stubBin(pathDir, "agy", `printf '%s\\n' "$@" > '${pathDir}/agy.argv'; ${APPROVE}`);
  await stubBin(pathDir, "claude", `printf '%s\\n' "$@" > '${pathDir}/claude.argv'; ${CLAUDE}`);
  const before = await commitCount(repo);
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(repo, "COMMIT_MSG")));
  assert.equal(await commitCount(repo), before);
  const status = await git(repo, ["status", "--porcelain"]);
  assert.doesNotMatch(status, /\.peerloop/);
  assert.doesNotMatch(status, /COMMIT_MSG/);
  const claudeArgv = await readFile(join(pathDir, "claude.argv"), "utf8");
  assert.match(claudeArgv, /^--disallowedTools$/m);
  assert.ok(claudeArgv.includes("Bash(git commit:*)"));
  const agyArgv = await readFile(join(pathDir, "agy.argv"), "utf8");
  assert.match(agyArgv, /^--mode\nplan\n-p\n/);
  assert.doesNotMatch(agyArgv, /approval-mode/);
});

test("run escalates with exit 20", async () => {
  const { result } = await escalated();
  assert.equal(result.code, 20, result.stderr);
  assert.match(result.stdout, /^escalated: spec gate not approved after 1 round\(s\)/m);
  assert.match(result.stdout, /spec-round-1\.md/);
});

test("status reports the escalated gate", async () => {
  const { repo, pathDir } = await escalated();
  const r = await cli(["status"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^status: ESCALATED$/m);
  assert.match(r.stdout, /^phase: spec$/m);
});

test("resume continues from the recorded phase", async () => {
  const { repo, pathDir } = await escalated();
  await stubBin(pathDir, "agy", APPROVE);
  const r = await cli(["run", "--resume"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(repo, "COMMIT_MSG")));
});

test("resume with nothing to resume exits 2", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["run", "--resume"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("resume after completion exits 0 and says so", async () => {
  const repo = await repoWithSpec();
  const pathDir = await stubs();
  assert.equal((await cli(["run", "spec.md"], { cwd: repo, pathDir })).code, 0);
  const r = await cli(["run", "--resume"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /nothing to resume: run already completed/);
});

test("resume with a spec argument exits 2", async () => {
  const { repo, pathDir } = await escalated();
  const r = await cli(["run", "spec.md", "--resume"], { cwd: repo, pathDir });
  assert.equal(r.code, 2);
});

test("resume with a corrupt state file exits 2 without a stack trace", async () => {
  const repo = await repoWithSpec();
  await mkdir(join(repo, ".peerloop"));
  await writeFile(join(repo, ".peerloop", "state.json"), "{");
  const r = await cli(["run", "--resume"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
  assert.ok(!r.stderr.includes("    at "), r.stderr);
});

test("status with a corrupt state file exits 2", async () => {
  const repo = await repoWithSpec();
  await mkdir(join(repo, ".peerloop"));
  await writeFile(join(repo, ".peerloop", "state.json"), "{");
  const r = await cli(["status"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("critic approved exits 0 and writes the review", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(repo, ".peerloop/reviews/spec-round-1.md")));
  assert.match(r.stdout, /spec-round-1\.md/);
});

test("critic changes required exits 10", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir: await stubs(REJECT) });
  assert.equal(r.code, 10, r.stderr);
});

test("critic honours --round and --out", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["critic", "spec", "--spec", "spec.md", "--round", "3", "--out", "out/review.md"], {
    cwd: repo,
    pathDir: await stubs(),
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(await readFile(join(repo, "out/review.md"), "utf8"), /VERDICT: APPROVED/);
  assert.ok(!existsSync(join(repo, ".peerloop/reviews/spec-round-3.md")));
});

test("critic does not write state.json", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!existsSync(join(repo, ".peerloop/state.json")));
});

test("critic code names the snapshot file in the prompt and sends no stdin", async () => {
  const repo = await repoWithSpec();
  await writeFile(join(repo, "spec-plan.md"), "plan\n");
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ critic: { model: "m" } }));
  await writeFile(join(repo, "README.md"), "hello\nTRACKED-EDIT\n");
  const pathDir = await stubs();
  await stubBin(pathDir, "agy", `printf '%s\\n' "$@" > '${pathDir}/agy.argv'; cat > '${pathDir}/agy.stdin'; ${APPROVE}`);
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const argv = await readFile(join(pathDir, "agy.argv"), "utf8");
  assert.match(argv, /^--mode\nplan\n--model\nm\n-p\n/);
  assert.match(argv, /\.peerloop\/context\/code-snapshot\.md/);
  assert.equal(await readFile(join(pathDir, "agy.stdin"), "utf8"), "");
  assert.match(await readFile(join(repo, ".peerloop/context/code-snapshot.md"), "utf8"), /^\+TRACKED-EDIT$/m);
});

// A repo on a feature branch with one commit since `base`.
async function branched(): Promise<{ repo: string; pathDir: string; base: string }> {
  const repo = await repoWithSpec();
  const base = (await git(repo, ["branch", "--show-current"])).trim();
  await git(repo, ["checkout", "-q", "-b", "feat"]);
  await writeFile(join(repo, "README.md"), "hello\nCOMMITTED-EDIT\n");
  await git(repo, ["commit", "-qam", "edit"]);
  await writeFile(join(repo, "spec-plan.md"), "plan\n");
  const pathDir = await stubs();
  return { repo, pathDir, base };
}

test("critic code --base reviews the commits made since the base", async () => {
  const { repo, pathDir, base } = await branched();
  const r = await cli(["critic", "code", "--spec", "spec.md", "--base", base], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(await readFile(join(repo, ".peerloop/context/code-snapshot.md"), "utf8"), /^\+COMMITTED-EDIT$/m);
});

test("critic code --base refuses to run on the base branch itself", async () => {
  const { repo, pathDir, base } = await branched();
  await git(repo, ["checkout", "-q", base]);
  const r = await cli(["critic", "code", "--spec", "spec.md", "--base", base], { cwd: repo, pathDir });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /branch other than/);
  assert.ok(!existsSync(join(repo, ".peerloop/context/code-snapshot.md")));
});

test("critic code --base with an unknown ref exits 2", async () => {
  const { repo, pathDir } = await branched();
  const r = await cli(["critic", "code", "--spec", "spec.md", "--base", "nope"], { cwd: repo, pathDir });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /--base nope/);
});

test("critic spec --base is a usage error", async () => {
  const { repo, pathDir, base } = await branched();
  const r = await cli(["critic", "spec", "--spec", "spec.md", "--base", base], { cwd: repo, pathDir });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /only applies to critic code/);
});

test("critic code without a plan file exits 2", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("critic fails with exit 1 when the critic edits the tree", async () => {
  const repo = await repoWithSpec();
  const pathDir = await stubs(`echo x >> README.md; ${APPROVE}`);
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /critic modified the working tree/);
});

test("run with a missing spec file exits 2", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["run", "nope.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("run --from code without a plan file exits 2", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["run", "spec.md", "--from", "code"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("run with an invalid --from exits 2", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["run", "spec.md", "--from", "bogus"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("run outside a git repository exits 2", async () => {
  const dir = await tempDir("peerloop-nogit-");
  await writeFile(join(dir, "spec.md"), "# spec\n");
  const r = await cli(["run", "spec.md"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("run with agy missing exits 2 and names it", async () => {
  const repo = await repoWithSpec();
  const pathDir = await tempDir("peerloop-bin-");
  await stubBin(pathDir, "claude", CLAUDE);
  await symlink(await which("git"), join(pathDir, "git"));
  await symlink(await which("sh"), join(pathDir, "sh"));
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir, hermetic: true });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /agy/);
});

test("critic with a missing spec file exits 2", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["critic", "spec", "--spec", "nope.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("critic with an unknown phase exits 2", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["critic", "bogus", "--spec", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("critic with --round 0 exits 2", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["critic", "spec", "--spec", "spec.md", "--round", "0"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("status works outside a git repository", async () => {
  const dir = await tempDir("peerloop-nogit-");
  const r = await cli(["status"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /no peerloop run found/);
});

test("spec path with spaces works", async () => {
  const repo = await repoWithSpec("my spec.md");
  const pathDir = await stubs(APPROVE, `[ -f "my spec-plan.md" ] || echo plan > "my spec-plan.md"; echo "feat: x" > COMMIT_MSG`);
  const r = await cli(["run", "my spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
});

test("clean removes reviews but keeps state", async () => {
  const repo = await repoWithSpec();
  for (const d of ["reviews", "context"]) {
    await mkdir(join(repo, ".peerloop", d), { recursive: true });
    await writeFile(join(repo, ".peerloop", d, "x.md"), "x");
  }
  await writeFile(join(repo, ".peerloop", "state.json"), "{}");
  const r = await cli(["clean"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!existsSync(join(repo, ".peerloop/reviews")));
  assert.ok(!existsSync(join(repo, ".peerloop/context")));
  assert.ok(existsSync(join(repo, ".peerloop/state.json")));
});

test("clean --all removes the work dir and COMMIT_MSG and keeps spec and plan", async () => {
  const repo = await repoWithSpec();
  await mkdir(join(repo, ".peerloop", "reviews"), { recursive: true });
  await writeFile(join(repo, ".peerloop", "state.json"), "{}");
  await writeFile(join(repo, "COMMIT_MSG"), "feat: x\n");
  await writeFile(join(repo, "spec-plan.md"), "plan\n");
  const r = await cli(["clean", "--all"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!existsSync(join(repo, ".peerloop")));
  assert.ok(!existsSync(join(repo, "COMMIT_MSG")));
  assert.ok(existsSync(join(repo, "spec.md")));
  assert.ok(existsSync(join(repo, "spec-plan.md")));
});

test("clean with nothing to remove exits 0", async () => {
  const dir = await tempDir("peerloop-nogit-");
  const r = await cli(["clean", "--all"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
});

test("unknown subcommand exits 2", async () => {
  const dir = await tempDir("peerloop-nogit-");
  const r = await cli(["bogus"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /usage/i);
});

test("no subcommand exits 2", async () => {
  const dir = await tempDir("peerloop-nogit-");
  const r = await cli([], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("unknown option exits 2", async () => {
  const dir = await tempDir("peerloop-nogit-");
  const r = await cli(["status", "--bogus"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("--help exits 0", async () => {
  const dir = await tempDir("peerloop-nogit-");
  const r = await cli(["--help"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /usage/i);
});

test("peerloop-critic entrypoint behaves as critic", async () => {
  const repo = await repoWithSpec();
  const r = await cli(["spec", "--spec", "spec.md"], { cwd: repo, pathDir: await stubs(), bin: CRITIC_BIN });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(repo, ".peerloop/reviews/spec-round-1.md")));
});

test('clean --all with paths.workDir "." in the project config exits 2 and leaves spec.md in place', async () => {
  const repo = await repoWithSpec();
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ paths: { workDir: "." } }));
  const r = await cli(["clean", "--all"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.ok(existsSync(join(repo, "spec.md")));
});

test("clean --all refuses a commit message file that is a directory", async () => {
  const repo = await repoWithSpec();
  await mkdir(join(repo, "COMMIT_MSG"));
  const r = await cli(["clean", "--all"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.ok(existsSync(join(repo, "COMMIT_MSG")));
});

test("a thrown value that is not an Error is printed as a string", async (t) => {
  const errors: unknown[] = [];
  t.mock.method(console, "log", () => {
    throw "plain string failure";
  });
  t.mock.method(console, "error", (m: unknown) => errors.push(m));
  assert.equal(await main(["--help"]), 1);
  assert.deepEqual(errors, ["peerloop: plain string failure"]);
});

const excludeFile = (repo: string) => readFile(join(repo, ".git/info/exclude"), "utf8").catch(() => "");

test("a run usage error leaves .git/info/exclude untouched", async () => {
  const repo = await repoWithSpec();
  const before = await excludeFile(repo);
  const r = await cli(["run", "nope.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(await excludeFile(repo), before);
});

test("a critic usage error leaves .git/info/exclude untouched", async () => {
  const repo = await repoWithSpec();
  const before = await excludeFile(repo);
  const r = await cli(["critic", "spec", "--spec", "spec.md", "--round", "0"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(await excludeFile(repo), before);
});

test("run refuses a commit message file that is a directory", async () => {
  const repo = await repoWithSpec();
  await mkdir(join(repo, "COMMIT_MSG"));
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /paths\.commitMsgFile.*directory/);
});

test("critic refuses a commit message file that is tracked by git", async () => {
  const repo = await repoWithSpec();
  await writeFile(join(repo, "COMMIT_MSG"), "tracked\n");
  await git(repo, ["add", "COMMIT_MSG"]);
  await git(repo, ["commit", "-m", "track it"]);
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /paths\.commitMsgFile.*tracked/);
});

test("run refuses a work dir that resolves outside the project through a symlink", async () => {
  const repo = await repoWithSpec();
  const outside = await tempDir("peerloop-outside-");
  await symlink(outside, join(repo, ".peerloop"));
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /paths\.workDir.*outside/);
});

test("clean --all refuses a work dir symlinked outside the project and leaves it in place", async () => {
  const repo = await repoWithSpec();
  const outside = await tempDir("peerloop-outside-");
  await writeFile(join(outside, "keep.txt"), "keep\n");
  await symlink(outside, join(repo, ".peerloop"));
  const r = await cli(["clean", "--all"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /paths\.workDir/);
  assert.ok(existsSync(join(outside, "keep.txt")));
});

test("run refuses a commit message file under a directory symlinked outside the project", async () => {
  const repo = await repoWithSpec();
  const outside = await tempDir("peerloop-outside-");
  await symlink(outside, join(repo, "out"));
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ paths: { commitMsgFile: "out/msg/COMMIT_MSG" } }));
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /paths\.commitMsgFile.*outside/);
});

const DEAD_PID = 2_000_000_000; // above any pid_max, so never a live process

async function writeRunningState(repo: string, pid?: number): Promise<void> {
  await mkdir(join(repo, ".peerloop"), { recursive: true });
  const state = { specPath: "spec.md", planPath: "spec-plan.md", phase: "spec", round: 1, status: "RUNNING", pid };
  await writeFile(join(repo, ".peerloop", "state.json"), JSON.stringify(state));
}

test("status reports a RUNNING state whose process is gone as stale", async () => {
  const repo = await repoWithSpec();
  await writeRunningState(repo, DEAD_PID);
  const r = await cli(["status"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^stale: process ${DEAD_PID} is not running.*killed or crashed.*run --resume`, "m"));
});

test("status reports a RUNNING state whose process is alive", async () => {
  const repo = await repoWithSpec();
  await writeRunningState(repo, process.pid);
  const r = await cli(["status"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^process: ${process.pid} is still running$`, "m"));
});

test("run exits 2 while another live run holds the state", async () => {
  const repo = await repoWithSpec();
  await writeRunningState(repo, process.pid);
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, new RegExp(`already running.*${process.pid}`));
});

test("run --resume exits 2 while another live run holds the state", async () => {
  const repo = await repoWithSpec();
  await writeRunningState(repo, process.pid);
  const r = await cli(["run", "--resume"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, new RegExp(`${process.pid}`));
});

test("run --resume continues a stale RUNNING state", async () => {
  const repo = await repoWithSpec();
  await writeRunningState(repo, DEAD_PID);
  const r = await cli(["run", "--resume"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(repo, "COMMIT_MSG")));
});

test("run is not blocked by a RUNNING state without a pid", async () => {
  const repo = await repoWithSpec();
  await writeRunningState(repo);
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
});

test("SIGINT during a vendor call exits 130 and records INTERRUPTED", { timeout: 10000 }, async () => {
  const repo = await repoWithSpec();
  const pathDir = await stubs();
  const started = join(pathDir, "started");
  // exec: the sleep itself receives SIGTERM from peerloop and exits at once.
  await stubBin(pathDir, "agy", `touch '${started}'; exec sleep 30`);
  const r = await cli(["run", "spec.md"], {
    cwd: repo,
    pathDir,
    onSpawn: async (child) => {
      for (const end = Date.now() + 5000; !existsSync(started) && Date.now() < end; ) await new Promise((ok) => setTimeout(ok, 20));
      child.kill("SIGINT");
    },
  });
  assert.equal(r.code, 130, r.stderr);
  const state = JSON.parse(await readFile(join(repo, ".peerloop", "state.json"), "utf8"));
  assert.equal(state.status, "INTERRUPTED");
});

// --- claude as the Critic ---

// `critic.provider` is `anthropic`; agy fails if it is ever reached.
async function claudeCriticRepo(extra: object = {}): Promise<{ repo: string; pathDir: string }> {
  const repo = await repoWithSpec();
  await writeFile(join(repo, "spec-plan.md"), "plan\n");
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ critic: { provider: "anthropic", model: "m", ...extra } }));
  const pathDir = await stubs("exit 9", `printf '%s\\n' "$@" > "$0.argv"; ${APPROVE}`);
  return { repo, pathDir };
}

test("critic with critic.provider anthropic runs claude read-only, not agy", async () => {
  const { repo, pathDir } = await claudeCriticRepo();
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const argv = await readFile(join(pathDir, "claude.argv"), "utf8");
  assert.match(argv, /^-p\n/);
  assert.match(argv, /\n--model\nm\n--tools\nRead,Glob,Grep\n--strict-mcp-config\n--setting-sources\n\n--settings\n\{.*\}\n$/);
  assert.doesNotMatch(argv, /allowedTools/);
});

test("critic.extraAllowedTools reaches the claude Critic", async () => {
  const { repo, pathDir } = await claudeCriticRepo({ extraAllowedTools: ["Skill", "mcp__gitnexus__query"] });
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const argv = await readFile(join(pathDir, "claude.argv"), "utf8");
  assert.match(argv, /\n--tools\nRead,Glob,Grep,Skill\n--allowedTools\nSkill,mcp__gitnexus__query\n--disallowedTools\nBash\(git commit:\*\).*\n--settings\n\{"disableAllHooks":true,.*\}\n$/);
});

test("critic.instructions reaches the claude Critic as written", async () => {
  const instructions = 'Check "quotes" and `ticks`.\n\nSecond paragraph.';
  const { repo, pathDir } = await claudeCriticRepo({ extraAllowedTools: ["Skill"], instructions });
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const argv = await readFile(join(pathDir, "claude.argv"), "utf8");
  assert.ok(argv.includes(`Additional instructions from the user:\n${instructions}\n\n`));
  assert.match(argv, /you may use: `Skill`/);
  // `claudeCriticRepo` sets model "m": the prompt is one argv element, directly followed by the flags.
  assert.match(argv, /Do not write the other verdict line anywhere else in your reply\.\n--model\nm\n--tools\n/);
});

test("critic.useTools reaches the agy Critic", async () => {
  const repo = await repoWithSpec();
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ critic: { useTools: true } }));
  const pathDir = await stubs(`printf '%s\\n' "$@" > "$0.argv"; ${APPROVE}`);
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(await readFile(join(pathDir, "agy.argv"), "utf8"), /installed on this machine/);
});

test("critic.instructions reaches the agy Critic without critic.useTools", async () => {
  const repo = await repoWithSpec();
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ critic: { instructions: "Check i18n." } }));
  const pathDir = await stubs(`printf '%s\\n' "$@" > "$0.argv"; ${APPROVE}`);
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const argv = await readFile(join(pathDir, "agy.argv"), "utf8");
  assert.ok(argv.includes("Additional instructions from the user:\nCheck i18n."));
  assert.doesNotMatch(argv, /installed on this machine/);
});

test("critic with critic.provider anthropic does not need agy", async () => {
  const { repo } = await claudeCriticRepo();
  const pathDir = await tempDir("peerloop-bin-");
  await stubBin(pathDir, "claude", APPROVE);
  await symlink(await which("git"), join(pathDir, "git"));
  await symlink(await which("sh"), join(pathDir, "sh"));
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir, hermetic: true });
  assert.equal(r.code, 0, r.stderr);
});

test("critic code with withRoborev and critic.provider anthropic asks roborev for claude-code", async () => {
  const { repo, pathDir } = await claudeCriticRepo({ withRoborev: true });
  await stubBin(pathDir, "roborev", roborevStub(pathDir, "pass"));
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(await readFile(join(pathDir, "roborev.argv"), "utf8"), "review\n--local\n--wait\n--agent\nclaude-code\n--dirty\n");
});

test("a Critic that prints nothing fails with exit 1 and its stderr, without a retry", async () => {
  const repo = await repoWithSpec();
  const pathDir = await stubs(`echo x >> "$0.calls"; echo 'no output produced: permission denied' >&2`);
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /agy printed nothing: no output produced: permission denied/);
  assert.equal(await readFile(join(pathDir, "agy.calls"), "utf8"), "x\n");
  assert.ok(!existsSync(join(repo, ".peerloop/reviews/spec-round-1.md")));
});

// --- roborev at the code gate ---

const ROBOREV_JSON = (verdict: string) => `{"schema_version":3,"summary":"s","verdict":"${verdict}","findings":[]}`;
const roborevStub = (pathDir: string, verdict: string) =>
  `printf '%s\\n' "$@" > '${pathDir}/roborev.argv'; printf '%s\\n' 'Running gemini review...' '' '${ROBOREV_JSON(verdict)}' '' '## Review' '' 'body'`;

// A repo with a plan, an uncommitted tracked edit and `critic.withRoborev` set; agy fails if it is ever reached.
async function roborevRepo(): Promise<{ repo: string; pathDir: string }> {
  const repo = await repoWithSpec();
  await writeFile(join(repo, "spec-plan.md"), "plan\n");
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ critic: { withRoborev: true } }));
  await writeFile(join(repo, "README.md"), "hello\nTRACKED-EDIT\n");
  return { repo, pathDir: await stubs("exit 9") };
}

test("critic code with withRoborev runs roborev, not agy", async () => {
  const { repo, pathDir } = await roborevRepo();
  await stubBin(pathDir, "roborev", roborevStub(pathDir, "pass"));
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(await readFile(join(pathDir, "roborev.argv"), "utf8"), "review\n--local\n--wait\n--agent\ngemini\n--dirty\n");
  const review = await readFile(join(repo, r.stdout.trim()), "utf8");
  assert.equal(review, "## Review\n\nbody");
});

test("a roborev that prints nothing fails with exit 1 and its stderr", async () => {
  const { repo, pathDir } = await roborevRepo();
  await stubBin(pathDir, "roborev", "echo 'daemon not running' >&2");
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /roborev printed nothing: daemon not running/);
});

test("critic code with withRoborev exits 10 on a failed review that exits 0", async () => {
  const { repo, pathDir } = await roborevRepo();
  await stubBin(pathDir, "roborev", roborevStub(pathDir, "fail"));
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 10, r.stderr);
});

test("critic code with withRoborev reports a roborev runtime error as exit 1", async () => {
  const { repo, pathDir } = await roborevRepo();
  await stubBin(pathDir, "roborev", "echo boom >&2; exit 1");
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /boom/);
});

test("critic spec with withRoborev needs agy only", async () => {
  const { repo } = await roborevRepo();
  const pathDir = await tempDir("peerloop-bin-");
  await stubBin(pathDir, "agy", APPROVE);
  await symlink(await which("git"), join(pathDir, "git"));
  await symlink(await which("sh"), join(pathDir, "sh"));
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir, hermetic: true });
  assert.equal(r.code, 0, r.stderr);
});

test("critic code with withRoborev and no roborev exits 2 and names it", async () => {
  const { repo } = await roborevRepo();
  const pathDir = await tempDir("peerloop-bin-");
  await stubBin(pathDir, "agy", APPROVE);
  await symlink(await which("git"), join(pathDir, "git"));
  await symlink(await which("sh"), join(pathDir, "sh"));
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir, hermetic: true });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /roborev/);
});

test("run with withRoborev requires roborev", async () => {
  const { repo } = await roborevRepo();
  const pathDir = await tempDir("peerloop-bin-");
  await stubBin(pathDir, "agy", APPROVE);
  await stubBin(pathDir, "claude", CLAUDE);
  await symlink(await which("git"), join(pathDir, "git"));
  await symlink(await which("sh"), join(pathDir, "sh"));
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir, hermetic: true });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /roborev/);
});

test("critic code --base with withRoborev passes the fork point as --since", async () => {
  const { repo, pathDir, base } = await branched();
  await git(repo, ["add", "spec-plan.md"]);
  await git(repo, ["commit", "-qm", "plan"]);
  // The option comes from the user config, so the tree stays clean. `cli` sets HOME to pathDir.
  await mkdir(join(pathDir, ".config/peerloop"), { recursive: true });
  await writeFile(join(pathDir, ".config/peerloop/config.json"), JSON.stringify({ critic: { withRoborev: true } }));
  await stubBin(pathDir, "agy", "exit 9");
  await stubBin(pathDir, "roborev", roborevStub(pathDir, "pass"));
  const r = await cli(["critic", "code", "--spec", "spec.md", "--base", base], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const argv = await readFile(join(pathDir, "roborev.argv"), "utf8");
  assert.match(argv, /^--since=[0-9a-f]{40}$/m);
  assert.doesNotMatch(argv, /--dirty/);
});

test("critic code --base with withRoborev and uncommitted work exits 2 without starting roborev", async () => {
  const { repo, pathDir, base } = await branched(); // spec-plan.md is untracked
  await mkdir(join(pathDir, ".config/peerloop"), { recursive: true });
  await writeFile(join(pathDir, ".config/peerloop/config.json"), JSON.stringify({ critic: { withRoborev: true } }));
  await stubBin(pathDir, "roborev", roborevStub(pathDir, "pass"));
  const r = await cli(["critic", "code", "--spec", "spec.md", "--base", base], { cwd: repo, pathDir });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /commit your changes/);
  assert.ok(!existsSync(join(pathDir, "roborev.argv")));
});
