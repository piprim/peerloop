import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { git } from "../src/core/git-snapshot.ts";
import type { BuilderAdapter, BuilderInput, BuilderTask, CriticAdapter, CriticInput, RoborevInput, RoborevReview, Verdict } from "../src/core/types.ts";

export const OK = "fine\nVERDICT: APPROVED";
export const NO = "bad\nVERDICT: CHANGES_REQUIRED";
export const BAD = "no verdict here";

export async function makeRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "peerloop-repo-"));
  await git(repo, ["init"]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["config", "user.email", "test@example.invalid"]);
  await git(repo, ["config", "commit.gpgsign", "false"]);
  await writeFile(join(repo, "README.md"), "hello\n");
  await git(repo, ["add", "README.md"]);
  await git(repo, ["commit", "-m", "init"]);
  return repo;
}

export function fakeCritic(outputs: string[]): CriticAdapter & { calls: CriticInput[] } {
  const calls: CriticInput[] = [];
  return {
    calls,
    async review(input) {
      calls.push(input);
      const out = outputs[calls.length - 1];
      if (out === undefined) throw new Error(`fakeCritic exhausted after ${outputs.length} outputs`);
      return out;
    },
  };
}

export function fakeRoborev(
  results: { verdict: Verdict; review: string }[],
  extra?: (input: RoborevInput) => Promise<void>,
): RoborevReview & { calls: RoborevInput[] } {
  const calls: RoborevInput[] = [];
  const review: RoborevReview = async (input) => {
    calls.push(input);
    const result = results[calls.length - 1];
    if (result === undefined) throw new Error(`fakeRoborev exhausted after ${results.length} results`);
    await extra?.(input);
    return result;
  };
  return Object.assign(review, { calls });
}

export function fakeBuilder(
  cwd: string,
  planPath: string,
  extra?: (input: BuilderInput) => Promise<void>,
): BuilderAdapter & { tasks: BuilderTask[]; inputs: BuilderInput[] } {
  const tasks: BuilderTask[] = [];
  const inputs: BuilderInput[] = [];
  return {
    tasks,
    inputs,
    async run(input) {
      tasks.push(input.task);
      inputs.push(input);
      if (input.task === "write-plan") await writeFile(resolve(cwd, planPath), "# plan\n");
      if (input.task === "write-commit-msg") await writeFile(resolve(cwd, "COMMIT_MSG"), "feat: thing\n");
      await extra?.(input);
    },
  };
}
