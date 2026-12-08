import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { requireVendorClis } from "../core/adapters/detect.ts";
import { createRoborevReview } from "../core/adapters/roborev.ts";
import { createVendorAdapters } from "../core/adapters/vendor-cli.ts";
import { loadConfig, planPathFor } from "../core/config.ts";
import { assertGitRepo, ensureLocalExclude, git } from "../core/git-snapshot.ts";
import { criticPass, runPipeline } from "../core/orchestrator.ts";
import { readState } from "../core/state-store.ts";
import { PHASES, PeerloopError } from "../core/types.ts";
import type { Config, Gate, Phase, State } from "../core/types.ts";

const USAGE = `usage:
  peerloop run <spec> [--plan <file>] [--max-rounds <n>] [--from <phase>] [--backend <b>]
  peerloop run --resume [--max-rounds <n>] [--backend <b>]
  peerloop critic <spec|plan|code> --spec <file> [--plan <file>] [--round <n>] [--out <file>] [--base <ref>] [--backend <b>]
  peerloop status
  peerloop clean [--all]

phases: ${PHASES.join(", ")}
backends: auto, vendor-cli, pi (critic.backend also accepts agy; the Critic runs agy, or claude with critic.provider anthropic)

critic code --base <ref> reviews everything since the branch left <ref>, commits included; it refuses to run on <ref> itself.
A critic --out path outside the work dir is an untracked file: later code snapshots include it.`;

const log = (message: string) => console.error(`peerloop: ${message}`);
const usageError = (message: string) => new PeerloopError(`${message}\n${USAGE}`, 2);

const str = { type: "string" } as const;
const OPTIONS = {
  run: { plan: str, "max-rounds": str, from: str, backend: str, resume: { type: "boolean" } },
  critic: { spec: str, plan: str, round: str, out: str, base: str, backend: str },
  status: {},
  clean: { all: { type: "boolean" } },
} as const;
type Command = keyof typeof OPTIONS;
type Values = Record<string, string | boolean | undefined>;

const isFile = (cwd: string, p: string) => existsSync(resolve(cwd, p)) && statSync(resolve(cwd, p)).isFile();

function requireFile(cwd: string, label: string, p: string): void {
  if (!isFile(cwd, p)) throw new PeerloopError(`${label} file not found: ${p}`, 2);
}

// Real path of `p`, resolving symlinks through its nearest existing ancestor.
function realPathOf(p: string): string {
  const rest: string[] = [];
  let existing = p;
  while (!lstatSync(existing, { throwIfNoEntry: false }) && dirname(existing) !== existing) {
    rest.unshift(basename(existing));
    existing = dirname(existing);
  }
  return join(realpathSync(existing), ...rest);
}

// Checks the configured paths before anything reads, writes or removes them.
async function preflightPaths(cwd: string, config: Config): Promise<void> {
  const fail = (key: string, why: string) => new PeerloopError(`paths.${key} ${why}`, 2);
  const { workDir, commitMsgFile } = config.paths;
  const realCwd = realpathSync(cwd);
  for (const [key, p] of [["workDir", workDir], ["commitMsgFile", commitMsgFile]] as const) {
    let real: string;
    try {
      real = realPathOf(resolve(cwd, p));
    } catch (e) {
      throw fail(key, `cannot be resolved: ${(e as Error).message}`);
    }
    const rel = relative(realCwd, real);
    if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) throw fail(key, `resolves outside the project: ${real}`);
  }
  if (statSync(resolve(cwd, commitMsgFile), { throwIfNoEntry: false })?.isDirectory()) {
    throw fail("commitMsgFile", `is a directory: ${commitMsgFile}`);
  }
  // Outside a git repository there is nothing tracked to protect.
  const tracked = await git(cwd, ["ls-files", "-z", "--", `:(literal)${commitMsgFile}`]).catch(() => "");
  if (tracked !== "") throw fail("commitMsgFile", `is tracked by git: ${commitMsgFile}`);
}

// ponytail: pid reuse can make a dead run look alive; a real lock file is the upgrade if that bites.
function isAlive(pid: number): boolean {
  if (pid <= 0) return false; // kill(0) and kill(-1) signal groups and always succeed
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
}

function assertNotRunning(state: State | null): void {
  if (state?.status === "RUNNING" && state.pid !== undefined && state.pid !== process.pid && isAlive(state.pid)) {
    throw new PeerloopError(`a peerloop run is already running in this project (pid ${state.pid})`, 2);
  }
}

function configFor(cwd: string, flags: { backend?: string; maxRounds?: string }): Config {
  return loadConfig({ cwd, home: homedir(), env: process.env, flags });
}

async function run(cwd: string, positionals: string[], v: Values, signal: AbortSignal) {
  const flags = v as { plan?: string; "max-rounds"?: string; from?: string; backend?: string; resume?: boolean };
  if (positionals.length > 1) throw usageError("run takes one spec file");
  await assertGitRepo(cwd);
  const config = configFor(cwd, { backend: flags.backend, maxRounds: flags["max-rounds"] });
  requireVendorClis(config, ["builder", "critic", ...(config.critic.withRoborev ? (["roborev"] as const) : [])]);
  await preflightPaths(cwd, config);

  let start: { specPath: string; planPath: string; from: Phase };
  if (flags.resume) {
    if (positionals.length || flags.from !== undefined || flags.plan !== undefined) {
      throw usageError("run --resume takes no spec, --from or --plan");
    }
    const state = await readState(cwd, config);
    if (!state) throw new PeerloopError("nothing to resume: no peerloop run found", 2);
    assertNotRunning(state);
    if (state.status === "DONE") {
      console.log("nothing to resume: run already completed");
      return 0;
    }
    start = { specPath: state.specPath, planPath: state.planPath, from: state.phase };
  } else {
    // A corrupt state file does not block a fresh run, which overwrites it.
    assertNotRunning(await readState(cwd, config).catch(() => null));
    const specPath = positionals[0];
    if (specPath === undefined) throw usageError("run needs a spec file");
    const from = (flags.from ?? "spec") as Phase;
    if (!PHASES.includes(from)) throw usageError(`--from must be one of ${PHASES.join(", ")}`);
    start = { specPath, planPath: flags.plan ?? planPathFor(specPath, config), from };
  }

  requireFile(cwd, "spec", start.specPath);
  if (PHASES.indexOf(start.from) >= PHASES.indexOf("plan")) requireFile(cwd, "plan", start.planPath);
  await ensureLocalExclude(cwd, config);

  const state = await runPipeline({ ...createVendorAdapters(config), roborev: createRoborevReview(config), config, cwd, signal, log }, start);
  if (state.status === "ESCALATED") {
    console.log(`escalated: ${state.phase} gate not approved after ${state.round} round(s); last review: ${state.lastReviewPath}`);
    return 20;
  }
  console.log(`done: commit message drafted in ${config.paths.commitMsgFile}`);
  return 0;
}

// The commit where the current branch left `ref`. Committed work is only reviewable against a base,
// so it must live on a branch of its own: running on `ref` itself is refused.
async function forkPoint(cwd: string, ref: string): Promise<string> {
  const branch = (await git(cwd, ["branch", "--show-current"])).trim();
  if (branch === ref || ref.endsWith(`/${branch}`)) {
    throw new PeerloopError(`--base ${ref}: the work must be on a branch other than ${branch}; create one before committing`, 2);
  }
  try {
    // `--end-of-options`: a ref starting with `-` is never read as an option.
    return (await git(cwd, ["merge-base", "--end-of-options", ref, "HEAD"])).trim();
  } catch {
    throw new PeerloopError(`--base ${ref}: not a commit sharing history with HEAD`, 2);
  }
}

async function critic(cwd: string, positionals: string[], v: Values, signal: AbortSignal) {
  const flags = v as { spec?: string; plan?: string; round?: string; out?: string; base?: string; backend?: string };
  await assertGitRepo(cwd);
  const config = configFor(cwd, { backend: flags.backend });
  await preflightPaths(cwd, config);

  const [phase, ...rest] = positionals as [Gate | undefined, ...string[]];
  if (rest.length || (phase !== "spec" && phase !== "plan" && phase !== "code")) {
    throw usageError("critic takes one phase: spec, plan or code");
  }
  // Only what this pass starts: roborev starts the Critic's CLI itself.
  requireVendorClis(config, [phase === "code" && config.critic.withRoborev ? "roborev" : "critic"]);
  if (flags.spec === undefined) throw usageError("critic needs --spec <file>");
  requireFile(cwd, "spec", flags.spec);
  const round = flags.round ?? "1";
  if (!/^[1-9]\d*$/.test(round)) throw usageError("--round must be a positive integer");
  const planPath = flags.plan ?? planPathFor(flags.spec, config);
  if (phase !== "spec") requireFile(cwd, "plan", planPath);
  if (flags.base !== undefined && phase !== "code") throw usageError("--base only applies to critic code");
  const base = flags.base === undefined ? undefined : await forkPoint(cwd, flags.base);
  await ensureLocalExclude(cwd, config);

  const { critic: adapter } = createVendorAdapters(config);
  const result = await criticPass(
    { critic: adapter, roborev: createRoborevReview(config), config, cwd, signal },
    { phase, specPath: flags.spec, planPath, round: Number(round), outPath: flags.out, base },
  );
  console.log(result.reviewFilePath);
  return result.verdict === "APPROVED" ? 0 : 10;
}

async function status(cwd: string) {
  const state = await readState(cwd, configFor(cwd, {}));
  if (!state) {
    console.log("no peerloop run found");
    return 0;
  }
  console.log(`phase: ${state.phase}
round: ${state.round}
status: ${state.status}
spec: ${state.specPath}
plan: ${state.planPath}
last review: ${state.lastReviewPath ?? "none"}`);
  if (state.status === "RUNNING") {
    if (state.pid !== undefined && isAlive(state.pid)) console.log(`process: ${state.pid} is still running`);
    else {
      const who = state.pid === undefined ? "no process recorded" : `process ${state.pid} is not running`;
      console.log(`stale: ${who}; the run was killed or crashed. Continue it with: peerloop run --resume`);
    }
  }
  return 0;
}

async function clean(cwd: string, all: boolean) {
  const config = configFor(cwd, {});
  await preflightPaths(cwd, config);
  const { paths } = config;
  const targets = all ? [paths.workDir, paths.commitMsgFile] : [join(paths.workDir, "reviews"), join(paths.workDir, "context")];
  for (const p of targets) await rm(resolve(cwd, p), { recursive: true, force: true });
  return 0;
}

async function dispatch(cwd: string, argv: string[], signal: AbortSignal): Promise<number> {
  const [command, ...args] = argv;
  if (command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  if (command === undefined || !Object.hasOwn(OPTIONS, command)) throw usageError(command ? `unknown command: ${command}` : "missing command");
  let parsed;
  try {
    parsed = parseArgs({ args, options: { ...OPTIONS[command as Command], help: { type: "boolean" } }, allowPositionals: true, strict: true });
  } catch (e) {
    throw usageError((e as Error).message);
  }
  const { positionals } = parsed;
  const values = parsed.values as Values;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  switch (command as Command) {
    case "run":
      return run(cwd, positionals, values, signal);
    case "critic":
      return critic(cwd, positionals, values, signal);
    case "status":
      if (positionals.length) throw usageError("status takes no arguments");
      return status(cwd);
    case "clean":
      if (positionals.length) throw usageError("clean takes no arguments");
      return clean(cwd, values.all === true);
  }
}

export async function main(argv: string[]): Promise<number> {
  const cwd = process.cwd();
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  try {
    return await dispatch(cwd, argv, controller.signal);
  } catch (e) {
    console.error(process.env.PEERLOOP_DEBUG ? e : `peerloop: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof PeerloopError ? e.exitCode : 1;
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
