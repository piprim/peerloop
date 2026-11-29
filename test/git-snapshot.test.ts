import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import {
  assertGitRepo,
  buildSnapshot,
  SNAPSHOT_UNTRACKED_CAP_BYTES,
  ensureLocalExclude,
  git,
  headSha,
  treeFingerprint,
  writeSnapshot,
} from "../src/core/git-snapshot.ts";
import { PeerloopError } from "../src/core/types.ts";
import { makeRepo } from "./helpers.ts";

const max = DEFAULT_CONFIG.critic.maxSnapshotFileBytes;

async function repoFor(t: TestContext): Promise<string> {
  const repo = await makeRepo();
  t.after(() => rm(repo, { recursive: true, force: true }));
  return repo;
}

async function put(repo: string, path: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), content);
}

const snapshot = (cwd: string) => buildSnapshot(cwd, DEFAULT_CONFIG);
const fingerprint = (cwd: string) => treeFingerprint(cwd, DEFAULT_CONFIG);
const count = (text: string, line: string) => text.split("\n").filter((l) => l === line).length;
const exits2 = (e: unknown) => e instanceof PeerloopError && e.exitCode === 2;

test("snapshot includes tracked diff and untracked source, excludes work dir and COMMIT_MSG", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "README.md", "hello\nworld\n");
  await put(repo, "src/new.ts", "export const x = 1;\n");
  await put(repo, ".peerloop/dummy", "secret-state\n");
  await put(repo, "COMMIT_MSG", "draft message\n");
  const out = await snapshot(repo);
  assert.match(out, /^\+\+\+ b\/README\.md$/m);
  assert.match(out, /^\+world$/m);
  assert.ok(out.includes("src/new.ts"));
  assert.ok(out.includes("export const x = 1;"));
  assert.ok(!out.includes(".peerloop/dummy"));
  assert.ok(!out.includes("COMMIT_MSG"));
});

test("snapshot includes branch and short HEAD", async (t) => {
  const repo = await repoFor(t);
  const out = await snapshot(repo);
  assert.ok(out.includes((await git(repo, ["rev-parse", "--short", "HEAD"])).trim()));
  assert.ok(out.includes((await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()));
});

test("staged changes are included", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "README.md", "staged line\n");
  await git(repo, ["add", "README.md"]);
  assert.match(await snapshot(repo), /^\+staged line$/m);
});

test("oversized untracked file is capped with a notice", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "big.txt", "a".repeat(max + 10));
  const out = await snapshot(repo);
  assert.ok(out.includes("big.txt"));
  assert.ok(out.includes("truncated"));
  assert.ok(out.length < max + 2000);
});

test("untracked binary file is listed but not embedded", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "blob.bin", Buffer.from("ab\0cd"));
  const out = await snapshot(repo);
  assert.ok(out.includes("blob.bin"));
  assert.ok(out.includes("binary"));
  assert.ok(!out.includes("\0"));
});

test("untracked file with spaces and non-ASCII in its name is included", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "my file é.ts", "const y = 2;\n");
  assert.ok((await snapshot(repo)).includes("const y = 2;"));
});

test("untracked broken symlink does not crash", async (t) => {
  const repo = await repoFor(t);
  await symlink("missing-target", join(repo, "dangling"));
  assert.match(await snapshot(repo), /dangling[\s\S]*not a regular file/);
});

test("untracked content containing a code fence stays inside a longer fence", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "notes.md", "```js\n1\n```\n");
  assert.ok((await snapshot(repo)).includes("````\n```js\n1\n```\n````"));
});

test("works from a subdirectory", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "sub/a.ts", "const a = 1;\n");
  const out = await snapshot(join(repo, "sub"));
  assert.match(out, /^## Untracked: a\.ts$/m);
  assert.ok(out.includes("const a = 1;"));
});

test("from a subdirectory, a change elsewhere in the repo changes the fingerprint and appears in the snapshot", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "sub/a.ts", "const a = 1;\n");
  const sub = join(repo, "sub");
  const clean = await fingerprint(sub);
  await put(repo, "README.md", "edited outside\n");
  const tracked = await fingerprint(sub);
  assert.notEqual(tracked, clean);
  await put(repo, "other/new.ts", "const outside = 1;\n");
  assert.notEqual(await fingerprint(sub), tracked);
  const out = await snapshot(sub);
  assert.match(out, /^\+edited outside$/m);
  assert.ok(out.includes("const outside = 1;"));
});

// Brackets in the directory name check that the cwd prefix is not treated as a glob.
for (const dir of ["sub", "s[1]"]) {
  test(`from a subdirectory (${dir}), the work dir and COMMIT_MSG under cwd are still excluded`, async (t) => {
    const repo = await repoFor(t);
    await put(repo, `${dir}/tracked.txt`, "t\n");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-m", "sub"]);
    const sub = join(repo, dir);
    const before = await fingerprint(sub);
    await put(sub, ".peerloop/dummy", "secret-state\n");
    await put(sub, "COMMIT_MSG", "draft message\n");
    assert.equal(await fingerprint(sub), before);
    const out = await snapshot(sub);
    assert.ok(!out.includes("dummy"));
    assert.ok(!out.includes("COMMIT_MSG"));
  });
}

test("untracked binary is listed with its size and sha256", async (t) => {
  const repo = await repoFor(t);
  const bytes = Buffer.from("ab\0cd");
  await put(repo, "blob.bin", bytes);
  const sha = createHash("sha256").update(bytes).digest("hex");
  assert.ok((await snapshot(repo)).includes(`binary file, not embedded: 5 bytes, sha256 ${sha}`));
});

test("editing an untracked binary changes the fingerprint", async (t) => {
  const repo = await repoFor(t);
  // Same size, and the difference lies past both the probe window and the embed cap.
  const bytes = Buffer.alloc(max + 100);
  await put(repo, "blob.bin", bytes);
  const before = await fingerprint(repo);
  bytes[bytes.length - 1] = 1;
  await put(repo, "blob.bin", bytes);
  assert.notEqual(await fingerprint(repo), before);
});

test("editing an untracked text file past the cap changes the fingerprint", async (t) => {
  const repo = await repoFor(t);
  const text = "a".repeat(max + 100);
  await put(repo, "big.txt", text);
  const before = await fingerprint(repo);
  const sha = createHash("sha256").update(text).digest("hex");
  assert.ok((await snapshot(repo)).includes(`${max + 100} bytes, sha256 ${sha}`));
  // Same size, and the difference lies past the embed cap.
  await put(repo, "big.txt", `${text.slice(0, -1)}b`);
  assert.notEqual(await fingerprint(repo), before);
});

test("retargeting an untracked symlink changes the fingerprint", async (t) => {
  const repo = await repoFor(t);
  const link = join(repo, "link");
  await symlink("first-target", link);
  const before = await fingerprint(repo);
  assert.ok((await snapshot(repo)).includes("first-target"));
  await rm(link);
  await symlink("second-target", link);
  assert.notEqual(await fingerprint(repo), before);
});

test(
  "unreadable untracked file is listed with its error code",
  { skip: process.getuid?.() === 0 && "root can read mode 000 files" },
  async (t) => {
    const repo = await repoFor(t);
    await put(repo, "locked.txt", "hidden-content\n");
    await chmod(join(repo, "locked.txt"), 0o000);
    const out = await snapshot(repo);
    assert.match(out, /## Untracked: locked\.txt\n\nunreadable: EACCES/);
    assert.ok(!out.includes("hidden-content"));
  },
);

test("writeSnapshot writes the file", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "src/new.ts", "export const x = 1;\n");
  const path = await writeSnapshot(repo, DEFAULT_CONFIG);
  assert.equal(path, ".peerloop/context/code-snapshot.md");
  assert.equal(await readFile(join(repo, path), "utf8"), await snapshot(repo));
});

test("fingerprint is stable when nothing changes", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "a.txt", "a\n");
  const first = await fingerprint(repo);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(await fingerprint(repo), first);
});

test("fingerprint changes when a tracked file changes", async (t) => {
  const repo = await repoFor(t);
  const before = await fingerprint(repo);
  await put(repo, "README.md", "changed\n");
  assert.notEqual(await fingerprint(repo), before);
});

test("fingerprint changes when an untracked file appears", async (t) => {
  const repo = await repoFor(t);
  const before = await fingerprint(repo);
  await put(repo, "new.txt", "new\n");
  assert.notEqual(await fingerprint(repo), before);
});

test("fingerprint changes when HEAD moves", async (t) => {
  const repo = await repoFor(t);
  const before = await fingerprint(repo);
  const sha = await headSha(repo);
  await git(repo, ["commit", "--allow-empty", "-m", "empty"]);
  assert.match(sha, /^[0-9a-f]{40}$/);
  assert.notEqual(await headSha(repo), sha);
  assert.notEqual(await fingerprint(repo), before);
});

test("fingerprint ignores the work dir and COMMIT_MSG", async (t) => {
  const repo = await repoFor(t);
  const before = await fingerprint(repo);
  await put(repo, ".peerloop/x", "x\n");
  await put(repo, "COMMIT_MSG", "msg\n");
  assert.equal(await fingerprint(repo), before);
});

test("ensureLocalExclude appends both entries once", async (t) => {
  const repo = await repoFor(t);
  const file = join(repo, ".git/info/exclude");
  await put(repo, ".git/info/exclude", "keep-me"); // no trailing newline
  await ensureLocalExclude(repo, DEFAULT_CONFIG);
  await ensureLocalExclude(repo, DEFAULT_CONFIG);
  const text = await readFile(file, "utf8");
  assert.equal(count(text, "keep-me"), 1);
  assert.equal(count(text, ".peerloop/"), 1);
  assert.equal(count(text, "COMMIT_MSG"), 1);
});

test("ensureLocalExclude creates a missing info directory", async (t) => {
  const repo = await repoFor(t);
  await rm(join(repo, ".git/info"), { recursive: true, force: true });
  await ensureLocalExclude(repo, DEFAULT_CONFIG);
  assert.equal(count(await readFile(join(repo, ".git/info/exclude"), "utf8"), ".peerloop/"), 1);
});

test("ensureLocalExclude works in a worktree", async (t) => {
  const repo = await repoFor(t);
  const wt = `${repo}-wt`;
  t.after(() => rm(wt, { recursive: true, force: true }));
  await git(repo, ["worktree", "add", wt]);
  await ensureLocalExclude(wt, DEFAULT_CONFIG);
  await put(wt, ".peerloop/x", "x\n");
  assert.equal(await git(wt, ["status", "--porcelain"]), "");
});

test("ensureLocalExclude does nothing when manageGitExclude is false", async (t) => {
  const repo = await repoFor(t);
  const file = join(repo, ".git/info/exclude");
  await put(repo, ".git/info/exclude", "keep-me\n");
  await ensureLocalExclude(repo, { ...DEFAULT_CONFIG, manageGitExclude: false });
  assert.equal(await readFile(file, "utf8"), "keep-me\n");
});

async function plainDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "peerloop-plain-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("assertGitRepo resolves in a repo with a commit", async (t) => {
  await assertGitRepo(await repoFor(t));
});

test("assertGitRepo rejects with exit 2 outside a repo", async (t) => {
  await assert.rejects(assertGitRepo(await plainDir(t)), exits2);
});

test("assertGitRepo rejects with exit 2 in a repo with no commits", async (t) => {
  const dir = await plainDir(t);
  await git(dir, ["init"]);
  await assert.rejects(assertGitRepo(dir), exits2);
});

test("an untracked nested git repository is listed with its fingerprint, and edits inside it change the outer fingerprint", async (t) => {
  const repo = await repoFor(t);
  const inner = join(repo, "inner");
  await mkdir(inner);
  await git(inner, ["init"]);
  await git(inner, ["config", "user.name", "Test"]);
  await git(inner, ["config", "user.email", "test@example.invalid"]);
  await git(inner, ["config", "commit.gpgsign", "false"]);
  await put(inner, "a.txt", "a\n");
  await git(inner, ["add", "a.txt"]);
  await git(inner, ["commit", "-m", "inner"]);
  const innerFingerprint = await fingerprint(inner);
  assert.match(await snapshot(repo), new RegExp(`## Untracked: inner/\\n\\nnested git repository, fingerprint ${innerFingerprint}\\n`));
  const before = await fingerprint(repo);
  await put(inner, "a.txt", "edited\n");
  assert.notEqual(await fingerprint(repo), before);
});

test("an untracked nested git repository without commits is listed as unreadable", async (t) => {
  const repo = await repoFor(t);
  const inner = join(repo, "inner");
  await mkdir(inner);
  await git(inner, ["init"]);
  await put(inner, "a.txt", "a\n");
  assert.match(await snapshot(repo), /## Untracked: inner\/\n\nunreadable: /);
});

test("making an untracked file executable changes the snapshot", async (t) => {
  const repo = await repoFor(t);
  await put(repo, "run.sh", "echo hi\n");
  const before = await snapshot(repo);
  assert.match(before, /^## Untracked: run\.sh$/m);
  await chmod(join(repo, "run.sh"), 0o755);
  const after = await snapshot(repo);
  assert.match(after, /^## Untracked: run\.sh \(executable\)$/m);
  assert.notEqual(after, before);
});

test("untracked content embedded in one snapshot is capped at 1 MiB, with one notice", async (t) => {
  const repo = await repoFor(t);
  // 20 files of 64 KiB: the first 16 fill the cap exactly, the last 4 are listed only.
  for (let i = 0; i < 20; i++) await put(repo, `f${String(i).padStart(2, "0")}.txt`, String(i % 10).repeat(max));
  const out = await snapshot(repo);
  assert.equal(SNAPSHOT_UNTRACKED_CAP_BYTES, 1024 * 1024);
  assert.ok(out.length < SNAPSHOT_UNTRACKED_CAP_BYTES + 20_000, String(out.length));
  assert.equal(out.match(/^## Snapshot cap reached$/gm)?.length, 1);
  const sha = createHash("sha256").update("9".repeat(max)).digest("hex");
  assert.match(out, new RegExp(`## Untracked: f19\\.txt\\n\\n.*${max} bytes, sha256 ${sha}`));
  assert.ok(out.includes("5".repeat(max)), "files before the cap are embedded whole");
});

test("editing an untracked file listed past the snapshot cap changes the fingerprint", async (t) => {
  const repo = await repoFor(t);
  for (let i = 0; i < 17; i++) await put(repo, `f${String(i).padStart(2, "0")}.txt`, "a".repeat(max));
  const before = await fingerprint(repo);
  await put(repo, "f16.txt", `${"a".repeat(max - 1)}b`);
  assert.notEqual(await fingerprint(repo), before);
});

test("the tracked diff is never capped", async (t) => {
  const repo = await repoFor(t);
  const big = "x".repeat(SNAPSHOT_UNTRACKED_CAP_BYTES + 10) + "END-OF-TRACKED\n";
  await put(repo, "README.md", big);
  await put(repo, "u.txt", "untracked\n");
  const out = await snapshot(repo);
  assert.ok(out.includes("END-OF-TRACKED"));
  assert.ok(out.includes("untracked\n"));
});

test("snapshot against a base includes commits made since it", async (t) => {
  const repo = await repoFor(t);
  const base = await headSha(repo);
  await put(repo, "README.md", "hello\nCOMMITTED-EDIT\n");
  await git(repo, ["commit", "-am", "edit"]);
  assert.doesNotMatch(await buildSnapshot(repo, DEFAULT_CONFIG), /COMMITTED-EDIT/);
  assert.match(await buildSnapshot(repo, DEFAULT_CONFIG, base), /^\+COMMITTED-EDIT$/m);
});
