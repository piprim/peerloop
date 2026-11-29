import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
  return state as State;
}

// Write then rename, so a reader never sees a half-written file.
export async function writeState(cwd: string, config: Config, state: State): Promise<void> {
  const path = statePath(cwd, config);
  await mkdir(resolve(cwd, config.paths.workDir), { recursive: true });
  await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2) + "\n");
  await rename(`${path}.tmp`, path);
}
