import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { headSha, treeFingerprint, writeSnapshot } from "./git-snapshot.ts";
import { FORMAT_REMINDER, builderPrompt, criticPrompt } from "./prompts.ts";
import { writeState } from "./state-store.ts";
import { PHASES, PeerloopError } from "./types.ts";
import type { BuilderAdapter, BuilderTask, Config, CriticAdapter, CriticResult, Gate, Phase, State } from "./types.ts";
import { parseVerdict } from "./verdict.ts";

export interface Deps {
  builder: BuilderAdapter;
  critic: CriticAdapter;
  config: Config;
  cwd: string;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

const FIX_TASK: Record<Gate, BuilderTask> = { spec: "fix-spec", plan: "fix-plan", code: "fix-code" };
const isGate = (phase: Phase): phase is Gate => phase === "spec" || phase === "plan" || phase === "code";

// A Ctrl-C between steps must not start the next one.
function checkInterrupted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PeerloopError("interrupted", 130);
}

export async function criticPass(
  deps: Pick<Deps, "critic" | "config" | "cwd" | "signal">,
  i: { phase: Gate; specPath: string; planPath: string; round: number; outPath?: string; base?: string },
): Promise<CriticResult> {
  const { critic, config, cwd, signal } = deps;
  checkInterrupted(signal);
  const started = Date.now();
  const snapshotPath = i.phase === "code" ? await writeSnapshot(cwd, config, i.base) : undefined;
  const prompt = criticPrompt({ ...i, snapshotPath });
  // On stdin because Gemini's read_file refuses the git-ignored work dir.
  const stdin = snapshotPath === undefined ? undefined : await readFile(resolve(cwd, snapshotPath), "utf8");

  const guarded = async (p: string) => {
    const before = await treeFingerprint(cwd, config);
    const output = await critic.review({ phase: i.phase, prompt: p, round: i.round, cwd, signal, stdin });
    if ((await treeFingerprint(cwd, config)) !== before) throw new PeerloopError("critic modified the working tree", 1);
    return output;
  };

  let output = await guarded(prompt);
  let parsed = parseVerdict(output);
  if (parsed.status === "MALFORMED") {
    checkInterrupted(signal);
    output = await guarded(prompt + FORMAT_REMINDER);
    parsed = parseVerdict(output);
  }
  const verdict = parsed.status === "MALFORMED" ? "CHANGES_REQUIRED" : parsed.status;

  const reviewFilePath = i.outPath ?? join(config.paths.workDir, "reviews", `${i.phase}-round-${i.round}.md`);
  await mkdir(dirname(resolve(cwd, reviewFilePath)), { recursive: true });
  await writeFile(resolve(cwd, reviewFilePath), output);
  return { verdict, reviewMarkdown: output, reviewFilePath, durationMs: Date.now() - started };
}

export async function runPipeline(deps: Deps, start: { specPath: string; planPath: string; from: Phase }): Promise<State> {
  const { builder, config, cwd, signal, log = () => {} } = deps;
  const { specPath, planPath } = start;
  if (!PHASES.includes(start.from)) throw new PeerloopError(`unknown phase: ${start.from}`, 2);
  const state: State = { specPath, planPath, phase: start.from, round: 1, status: "RUNNING" };
  // The pid lets `main` tell a live run from a stale one; terminal states drop it.
  const save = (status: State["status"]) => {
    state.status = status;
    if (status === "RUNNING") state.pid = process.pid;
    else delete state.pid;
    return writeState(cwd, config, state);
  };

  const build = async (task: BuilderTask, reviewPath?: string) => {
    checkInterrupted(signal);
    log(`builder: ${task}`);
    const before = await headSha(cwd);
    const prompt = builderPrompt({ task, specPath, planPath, reviewPath, commitMsgFile: config.paths.commitMsgFile });
    await builder.run({ task, prompt, cwd, signal });
    if ((await headSha(cwd)) !== before) throw new PeerloopError(`HEAD changed during ${task}`, 1);
  };

  const requireFile = async (path: string, nonEmpty: boolean) => {
    const size = await stat(resolve(cwd, path)).then((s) => (s.isFile() ? s.size : -1), () => -1);
    if (size < 0 || (nonEmpty && size === 0)) {
      throw new PeerloopError(`${path} ${size < 0 ? "was not written" : "is empty"}`, 1);
    }
  };

  try {
    for (const phase of PHASES.slice(PHASES.indexOf(start.from))) {
      state.phase = phase;
      state.round = 1;
      await save("RUNNING");
      if (isGate(phase)) {
        for (;; state.round++) {
          const result = await criticPass(deps, { phase, specPath, planPath, round: state.round });
          state.lastReviewPath = result.reviewFilePath;
          log(`critic: ${phase} round ${state.round}: ${result.verdict}`);
          await save("RUNNING");
          if (result.verdict === "APPROVED") break;
          if (state.round >= config.maxRounds) {
            await save("ESCALATED");
            return { ...state };
          }
          await build(FIX_TASK[phase], result.reviewFilePath);
        }
      } else if (phase === "plan-gen") {
        const read = () => readFile(resolve(cwd, planPath)).catch(() => null);
        const before = await read();
        await build("write-plan");
        await requireFile(planPath, false);
        // An existing plan the builder left byte-identical would pass as this run's plan.
        const after = await read();
        if (before && after && before.equals(after)) throw new PeerloopError(`${planPath}: plan file was not updated`, 1);
      } else if (phase === "exec") {
        await build("execute-plan");
      } else {
        // A leftover from an earlier run must not pass as this run's draft.
        await rm(resolve(cwd, config.paths.commitMsgFile), { force: true });
        await build("write-commit-msg");
        await requireFile(config.paths.commitMsgFile, true);
      }
    }
    await save("DONE");
    return { ...state };
  } catch (e) {
    // A failing state write must not hide the error that ended the run.
    await save(e instanceof PeerloopError && e.exitCode === 130 ? "INTERRUPTED" : "FAILED").catch(() => {});
    throw e;
  }
}
