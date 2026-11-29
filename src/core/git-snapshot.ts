import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, lstat, mkdir, readFile, readlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { PeerloopError } from "./types.ts";
import type { Config } from "./types.ts";

const BINARY_PROBE_BYTES = 8000;

export function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    const child = execFile("git", args, { cwd, maxBuffer: 256 * 1024 * 1024, shell: false }, (error, stdout) =>
      error ? fail(error) : done(stdout),
    );
    child.stdin?.end();
  });
}

export async function assertGitRepo(cwd: string): Promise<void> {
  try {
    if ((await git(cwd, ["rev-parse", "--is-inside-work-tree"])).trim() !== "true") throw new Error("not in a work tree");
    await headSha(cwd);
  } catch (e) {
    throw new PeerloopError(`${cwd} must be a git repository with at least one commit: ${(e as Error).message}`, 2);
  }
}

export async function headSha(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "--verify", "HEAD"])).trim();
}

// A fence longer than any backtick run inside, so file content cannot close it early.
function block(title: string, body: string, note = ""): string {
  const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const newline = body === "" || body.endsWith("\n") ? "" : "\n";
  return `## ${title}\n\n${fence}\n${body}${newline}${fence}\n${note}`;
}

// Covers what the snapshot does not embed, so that any edit still changes treeFingerprint.
async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function describeUntracked(cwd: string, path: string, maxBytes: number): Promise<string> {
  const title = `Untracked: ${path}`;
  const absolute = resolve(cwd, path);
  // lstat: never follow a symlink, and never block on a FIFO or socket.
  const stats = await lstat(absolute);
  // JSON.stringify: a link target may contain newlines.
  if (stats.isSymbolicLink()) {
    return `## ${title}\n\nnot a regular file: symlink to ${JSON.stringify(await readlink(absolute))}\n`;
  }
  if (!stats.isFile()) return `## ${title}\n\nnot a regular file\n`;
  // `end` is inclusive, so this reads one byte past the cap to detect truncation.
  const stream = createReadStream(absolute, { end: Math.max(maxBytes, BINARY_PROBE_BYTES) });
  const data = Buffer.concat(await stream.toArray());
  if (data.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
    return `## ${title}\n\nbinary file, not embedded: ${stats.size} bytes, sha256 ${await fileSha256(absolute)}\n`;
  }
  const note =
    data.length > maxBytes
      ? `\n[truncated at ${maxBytes} of ${stats.size} bytes, sha256 ${await fileSha256(absolute)}: read ${path} directly for the rest]\n`
      : "";
  return block(title, data.subarray(0, maxBytes).toString("utf8"), note);
}

// One bad entry (no permission, vanished since listing) must not fail the whole snapshot.
async function untrackedSection(cwd: string, path: string, maxBytes: number): Promise<string> {
  try {
    return await describeUntracked(cwd, path, maxBytes);
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (!code) throw e;
    return `## Untracked: ${path}\n\nunreadable: ${code}\n`;
  }
}

export async function buildSnapshot(cwd: string, config: Config): Promise<string> {
  // ":/" covers the whole repository; the excludes stay relative to cwd.
  const paths = [":/", `:(exclude)${config.paths.workDir}`, `:(exclude)${config.paths.commitMsgFile}`];
  const branch = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  const head = (await git(cwd, ["rev-parse", "--short", "HEAD"])).trim();
  // --no-optional-locks: status must not rewrite the index.
  const status = await git(cwd, ["--no-optional-locks", "status", "--porcelain=v1", "--", ...paths]);
  // The flags keep user git config from adding colour codes or running external diff programs.
  const diff = await git(cwd, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD", "--", ...paths]);
  const untracked = await git(cwd, ["ls-files", "-z", "--others", "--exclude-standard", "--", ...paths]);

  const sections = [
    `# Code snapshot\n\nBranch: ${branch}\nHEAD: ${head}\n`,
    block("Status", status),
    block("Diff against HEAD", diff),
  ];
  for (const path of untracked.split("\0").filter(Boolean)) {
    sections.push(await untrackedSection(cwd, path, config.critic.maxSnapshotFileBytes));
  }
  return sections.join("\n");
}

export async function writeSnapshot(cwd: string, config: Config): Promise<string> {
  const path = join(config.paths.workDir, "context", "code-snapshot.md");
  const content = await buildSnapshot(cwd, config);
  await mkdir(dirname(resolve(cwd, path)), { recursive: true });
  await writeFile(resolve(cwd, path), content);
  return path;
}

export async function treeFingerprint(cwd: string, config: Config): Promise<string> {
  const content = (await headSha(cwd)) + (await buildSnapshot(cwd, config));
  return createHash("sha256").update(content).digest("hex");
}

export async function ensureLocalExclude(cwd: string, config: Config): Promise<void> {
  if (!config.manageGitExclude) return;
  const file = resolve(cwd, (await git(cwd, ["rev-parse", "--git-path", "info/exclude"])).trim());
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const present = new Set(text.split(/\r?\n/));
  const missing = [`${config.paths.workDir}/`, config.paths.commitMsgFile].filter((entry) => !present.has(entry));
  if (missing.length === 0) return;
  await mkdir(dirname(file), { recursive: true });
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  await appendFile(file, `${separator}${missing.join("\n")}\n`);
}
