import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access, chmod, constants, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../src/core/git-snapshot.ts";
import { makeRepo } from "./helpers.ts";

const BIN = fileURLToPath(new URL("../bin/peerloop.mjs", import.meta.url));
const CRITIC_BIN = fileURLToPath(new URL("../bin/peerloop-critic.mjs", import.meta.url));

const APPROVE = "printf 'ok\\nVERDICT: APPROVED\\n'";
const REJECT = "printf 'no\\nVERDICT: CHANGES_REQUIRED\\n'";
const CLAUDE = `[ -f spec-plan.md ] || echo plan > spec-plan.md; echo "feat: x" > COMMIT_MSG`;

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

// A directory holding stubs for both vendor CLIs, so a real `claude` or `gemini` later on PATH is never reached.
async function stubs(gemini = APPROVE, claude = CLAUDE): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "peerloop-bin-"));
  await stubBin(dir, "claude", claude);
  await stubBin(dir, "gemini", gemini);
  return dir;
}

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function cli(args: string[], o: { cwd: string; pathDir: string; hermetic?: boolean; bin?: string }): Promise<Result> {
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
  });
}

async function repoWithSpec(name = "spec.md"): Promise<string> {
  const repo = await makeRepo();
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
  await stubBin(pathDir, "gemini", `printf '%s\\n' "$@" > '${pathDir}/gemini.argv'; ${APPROVE}`);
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
  const geminiArgv = await readFile(join(pathDir, "gemini.argv"), "utf8");
  assert.match(geminiArgv, /^--approval-mode=plan$/m);
  assert.match(geminiArgv, /^--skip-trust$/m);
});

test("run escalates with exit 20", async () => {
  const { result } = await escalated();
  assert.equal(result.code, 20, result.stderr);
  assert.match(result.stdout, /spec/);
  assert.match(result.stdout, /spec-round-1\.md/);
});

test("status reports the escalated gate", async () => {
  const { repo, pathDir } = await escalated();
  const r = await cli(["status"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /ESCALATED/);
  assert.match(r.stdout, /spec/);
});

test("resume continues from the recorded phase", async () => {
  const { repo, pathDir } = await escalated();
  await stubBin(pathDir, "gemini", APPROVE);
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

test("critic code pipes the snapshot with the tracked diff to gemini on stdin", async () => {
  const repo = await repoWithSpec();
  await writeFile(join(repo, "spec-plan.md"), "plan\n");
  await writeFile(join(repo, "README.md"), "hello\nTRACKED-EDIT\n");
  const pathDir = await stubs();
  await stubBin(pathDir, "gemini", `cat > '${pathDir}/gemini.stdin'; ${APPROVE}`);
  const r = await cli(["critic", "code", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const stdin = await readFile(join(pathDir, "gemini.stdin"), "utf8");
  assert.match(stdin, /^\+TRACKED-EDIT$/m);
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
  const dir = await mkdtemp(join(tmpdir(), "peerloop-nogit-"));
  await writeFile(join(dir, "spec.md"), "# spec\n");
  const r = await cli(["run", "spec.md"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("run with gemini missing exits 2 and names it", async () => {
  const repo = await repoWithSpec();
  const pathDir = await mkdtemp(join(tmpdir(), "peerloop-bin-"));
  await stubBin(pathDir, "claude", CLAUDE);
  await symlink(await which("git"), join(pathDir, "git"));
  await symlink(await which("sh"), join(pathDir, "sh"));
  const r = await cli(["run", "spec.md"], { cwd: repo, pathDir, hermetic: true });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /gemini/);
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
  const dir = await mkdtemp(join(tmpdir(), "peerloop-nogit-"));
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
  const dir = await mkdtemp(join(tmpdir(), "peerloop-nogit-"));
  const r = await cli(["clean", "--all"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 0, r.stderr);
});

test("unknown subcommand exits 2", async () => {
  const dir = await mkdtemp(join(tmpdir(), "peerloop-nogit-"));
  const r = await cli(["bogus"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /usage/i);
});

test("no subcommand exits 2", async () => {
  const dir = await mkdtemp(join(tmpdir(), "peerloop-nogit-"));
  const r = await cli([], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("unknown option exits 2", async () => {
  const dir = await mkdtemp(join(tmpdir(), "peerloop-nogit-"));
  const r = await cli(["status", "--bogus"], { cwd: dir, pathDir: await stubs() });
  assert.equal(r.code, 2);
});

test("--help exits 0", async () => {
  const dir = await mkdtemp(join(tmpdir(), "peerloop-nogit-"));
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
