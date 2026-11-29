import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PHASES, PeerloopError } from "./types.ts";
import type { Config, State, Status } from "./types.ts";

const STATUSES: readonly Status[] = ["RUNNING", "ESCALATED", "FAILED", "INTERRUPTED", "DONE"];

const statePath = (cwd: string, config: Config) => resolve(cwd, config.paths.workDir, "state.json");

export async function readState(cwd: string, config: Config): Promise<State | null> {
  const path = statePath(cwd, config);
  const invalid = (reason: string) => new PeerloopError(`cannot load state ${path}: ${reason}`, 2);
  let state: Partial<State> | null;
  try {
    state = JSON.parse(await readFile(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw invalid((e as Error).message);
  }
  if (typeof state?.specPath !== "string" || typeof state.planPath !== "string") throw invalid("specPath and planPath must be strings");
  if (!PHASES.includes(state.phase!)) throw invalid("unknown phase");
  if (!STATUSES.includes(state.status!)) throw invalid("unknown status");
  if (!Number.isInteger(state.round)) throw invalid("round must be an integer");
  if (state.lastReviewPath !== undefined && typeof state.lastReviewPath !== "string") throw invalid("lastReviewPath must be a string");
  if (state.pid !== undefined && !(Number.isInteger(state.pid) && state.pid > 0)) throw invalid("pid must be a positive integer");
  return state as State;
}

// Write then rename, so a reader never sees a half-written file.
export async function writeState(cwd: string, config: Config, state: State): Promise<void> {
  const path = statePath(cwd, config);
  await mkdir(resolve(cwd, config.paths.workDir), { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2) + "\n");
  try {
    await rename(`${path}.tmp`, path);
  } catch (e) {
    await rm(`${path}.tmp`, { force: true });
    throw e;
  }
}
