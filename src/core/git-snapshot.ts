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

// Total untracked content embedded in one snapshot, so a tree full of new files cannot make it
// unbounded. Files past it are listed with size and sha256 only. The tracked diff is never capped.
export const SNAPSHOT_UNTRACKED_CAP_BYTES = 1024 * 1024;

interface Budget {
  left: number; // untracked bytes that may still be embedded
  noticed: boolean; // the cap notice has been emitted
}

async function describeUntracked(cwd: string, path: string, config: Config, budget: Budget): Promise<string> {
  const absolute = resolve(cwd, path);
  // lstat: never follow a symlink, and never block on a FIFO or socket.
  const stats = await lstat(absolute);
  const title = `Untracked: ${path}${stats.isFile() && stats.mode & 0o111 ? " (executable)" : ""}`;
  // JSON.stringify: a link target may contain newlines.
  if (stats.isSymbolicLink()) {
    return `## ${title}\n\nnot a regular file: symlink to ${JSON.stringify(await readlink(absolute))}\n`;
  }
  // git lists an untracked nested repository as `dir/`; its own fingerprint stands in for its content.
  if (stats.isDirectory() && (await lstat(join(absolute, ".git")).then(() => true, () => false))) {
    try {
      return `## ${title}\n\nnested git repository, fingerprint ${await treeFingerprint(absolute, config)}\n`;
    } catch (e) {
      return `## ${title}\n\nunreadable: ${JSON.stringify((e as Error).message.trim())}\n`;
    }
  }
  if (!stats.isFile()) return `## ${title}\n\nnot a regular file\n`;
  if (budget.left === 0) {
    const notice = budget.noticed
      ? ""
      : `## Snapshot cap reached\n\nUntracked content is capped at ${SNAPSHOT_UNTRACKED_CAP_BYTES} bytes per snapshot; the remaining untracked files are listed with size and sha256 only.\n\n`;
    budget.noticed = true;
    return `${notice}## ${title}\n\n[not embedded, snapshot cap reached: ${stats.size} bytes, sha256 ${await fileSha256(absolute)}: read ${path} directly]\n`;
  }
  const maxBytes = Math.min(config.critic.maxSnapshotFileBytes, budget.left);
  // `end` is inclusive, so this reads one byte past the cap to detect truncation.
  const stream = createReadStream(absolute, { end: Math.max(maxBytes, BINARY_PROBE_BYTES) });
  const data = Buffer.concat(await stream.toArray());
  if (data.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
    return `## ${title}\n\nbinary file, not embedded: ${stats.size} bytes, sha256 ${await fileSha256(absolute)}\n`;
  }
  const embedded = data.subarray(0, maxBytes);
  budget.left -= embedded.length;
  const note =
    data.length > maxBytes
      ? `\n[truncated at ${maxBytes} of ${stats.size} bytes, sha256 ${await fileSha256(absolute)}: read ${path} directly for the rest]\n`
      : "";
  return block(title, embedded.toString("utf8"), note);
}

// One bad entry (no permission, vanished since listing) must not fail the whole snapshot.
async function untrackedSection(cwd: string, path: string, config: Config, budget: Budget): Promise<string> {
  try {
    return await describeUntracked(cwd, path, config, budget);
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (!code) throw e;
    return `## Untracked: ${path}\n\nunreadable: ${code}\n`;
  }
}

// ":/" covers the whole repository; the excludes stay relative to cwd.
const reviewedPaths = (config: Config) => [":/", `:(exclude)${config.paths.workDir}`, `:(exclude)${config.paths.commitMsgFile}`];

// No uncommitted or untracked change outside the work directory and the commit message file.
export async function isTreeClean(cwd: string, config: Config): Promise<boolean> {
  // `--untracked-files=all`: a `status.showUntrackedFiles=no` in the user's git config must not hide new files.
  return (await git(cwd, ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all", "--", ...reviewedPaths(config)])) === "";
}

// `base` is the commit the diff starts from: HEAD for uncommitted work only, or an older commit to
// also cover what a feature branch has committed since.
export async function buildSnapshot(cwd: string, config: Config, base = "HEAD"): Promise<string> {
  const paths = reviewedPaths(config);
  const branch = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  const head = (await git(cwd, ["rev-parse", "--short", "HEAD"])).trim();
  // --no-optional-locks: status must not rewrite the index.
  const status = await git(cwd, ["--no-optional-locks", "status", "--porcelain=v1", "--", ...paths]);
  // The flags keep user git config from adding colour codes or running external diff programs.
  const diff = await git(cwd, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", base, "--", ...paths]);
  const untracked = await git(cwd, ["ls-files", "-z", "--others", "--exclude-standard", "--", ...paths]);

  const sections = [
    `# Code snapshot\n\nBranch: ${branch}\nHEAD: ${head}\n`,
    block("Status", status),
    block(`Diff against ${base}`, diff),
  ];
  const budget: Budget = { left: SNAPSHOT_UNTRACKED_CAP_BYTES, noticed: false };
  for (const path of untracked.split("\0").filter(Boolean)) {
    sections.push(await untrackedSection(cwd, path, config, budget));
  }
  return sections.join("\n");
}

export async function writeSnapshot(cwd: string, config: Config, base?: string): Promise<string> {
  const path = join(config.paths.workDir, "context", "code-snapshot.md");
  const content = await buildSnapshot(cwd, config, base);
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
