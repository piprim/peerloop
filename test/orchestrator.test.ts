import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import { git } from "../src/core/git-snapshot.ts";
import { criticPass, runPipeline } from "../src/core/orchestrator.ts";
import { FORMAT_REMINDER } from "../src/core/prompts.ts";
import { readState } from "../src/core/state-store.ts";
import { PeerloopError } from "../src/core/types.ts";
import type { CriticAdapter, Phase } from "../src/core/types.ts";
import { BAD, NO, OK, fakeBuilder, fakeCritic, makeRepo } from "./helpers.ts";

const specPath = "spec.md";
const planPath = "spec-plan.md";
const config = DEFAULT_CONFIG;

async function setup(withPlan = false): Promise<string> {
  const cwd = await makeRepo();
  await writeFile(join(cwd, specPath), "# spec\n");
  await git(cwd, ["add", specPath]);
  await git(cwd, ["commit", "-m", "spec"]);
  if (withPlan) await writeFile(join(cwd, planPath), "# plan\n");
  return cwd;
}

const start = (from: Phase) => ({ specPath, planPath, from });
const hasExit = (code: number) => (e: unknown) => e instanceof PeerloopError && e.exitCode === code;

test("happy path", async () => {
  const cwd = await setup();
  const critic = fakeCritic([NO, OK, OK, NO, OK]);
  const builder = fakeBuilder(cwd, planPath);
  const state = await runPipeline({ builder, critic, config, cwd }, start("spec"));
  assert.equal(state.status, "DONE");
  assert.deepEqual(builder.tasks, ["fix-spec", "write-plan", "execute-plan", "fix-code", "write-commit-msg"]);
  assert.deepEqual(critic.calls.map((c) => c.phase), ["spec", "spec", "plan", "code", "code"]);
  assert.ok(existsSync(join(cwd, "COMMIT_MSG")));
  for (const f of ["spec-round-1.md", "spec-round-2.md", "plan-round-1.md", "code-round-1.md", "code-round-2.md"]) {
    assert.ok(existsSync(join(cwd, ".peerloop/reviews", f)), f);
  }
  assert.equal((await readState(cwd, config))?.status, "DONE");
  assert.equal(state.lastReviewPath, join(".peerloop", "reviews", "code-round-2.md"));
  assert.ok(builder.inputs[0].prompt.includes(".peerloop/reviews/spec-round-1.md"));
});

test("escalates after maxRounds without a final fix", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([NO, NO, NO, NO]);
  const builder = fakeBuilder(cwd, planPath);
  const state = await runPipeline({ builder, critic, config, cwd }, start("plan"));
  assert.equal(state.status, "ESCALATED");
  assert.equal(state.phase, "plan");
  assert.equal(state.round, 4);
  assert.deepEqual(builder.tasks, ["fix-plan", "fix-plan", "fix-plan"]);
  assert.equal((await readState(cwd, config))?.status, "ESCALATED");
});

test("resume from code skips earlier phases", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([OK]);
  const builder = fakeBuilder(cwd, planPath);
  await runPipeline({ builder, critic, config, cwd }, start("code"));
  assert.deepEqual(builder.tasks, ["write-commit-msg"]);
  assert.equal(critic.calls.length, 1);
});

test("HEAD mutation aborts", async () => {
  const cwd = await setup();
  const critic = fakeCritic([OK, OK]);
  const builder = fakeBuilder(cwd, planPath, async (i) => {
    if (i.task === "execute-plan") await git(cwd, ["commit", "--allow-empty", "-m", "x"]);
  });
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("spec")), hasExit(1));
  assert.equal((await readState(cwd, config))?.status, "FAILED");
  assert.equal(builder.tasks.at(-1), "execute-plan");
});

function editingCritic(edit: (cwd: string) => Promise<void>): CriticAdapter {
  return {
    async review(i) {
      await edit(i.cwd);
      return OK;
    },
  };
}

test("critic that edits a tracked file fails the run", async () => {
  const cwd = await setup();
  const critic = editingCritic((dir) => appendFile(join(dir, "README.md"), "more\n"));
  const builder = fakeBuilder(cwd, planPath);
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("spec")), hasExit(1));
  assert.equal((await readState(cwd, config))?.status, "FAILED");
  assert.deepEqual(builder.tasks, []);
});

test("critic that creates an untracked file fails the run", async () => {
  const cwd = await setup();
  const critic = editingCritic((dir) => writeFile(join(dir, "stray.md"), "x\n"));
  const builder = fakeBuilder(cwd, planPath);
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("spec")), hasExit(1));
  assert.equal((await readState(cwd, config))?.status, "FAILED");
  assert.deepEqual(builder.tasks, []);
});

test("malformed then valid is accepted after one retry", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([BAD, OK]);
  const builder = fakeBuilder(cwd, planPath);
  const state = await runPipeline({ builder, critic, config, cwd }, start("code"));
  assert.equal(state.status, "DONE");
  assert.equal(critic.calls.length, 2);
  assert.ok(critic.calls[1].prompt.endsWith(FORMAT_REMINDER));
  assert.equal(critic.calls[1].prompt, critic.calls[0].prompt + FORMAT_REMINDER);
  assert.deepEqual(critic.calls.map((c) => c.round), [1, 1]);
  assert.equal(await readFile(join(cwd, ".peerloop/reviews/code-round-1.md"), "utf8"), OK);
});

test("malformed twice counts as changes required, never approval", async () => {
  const cwd = await setup();
  const critic = fakeCritic([BAD, BAD]);
  const builder = fakeBuilder(cwd, planPath);
  const state = await runPipeline({ builder, critic, config: { ...config, maxRounds: 1 }, cwd }, start("spec"));
  assert.equal(state.status, "ESCALATED");
  assert.deepEqual(builder.tasks, []);
});

test("interrupt records INTERRUPTED", async () => {
  const cwd = await setup();
  const critic = fakeCritic([OK]);
  const builder = fakeBuilder(cwd, planPath, async (i) => {
    if (i.task === "write-plan") throw new PeerloopError("interrupted", 130);
  });
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("spec")), hasExit(130));
  const state = await readState(cwd, config);
  assert.equal(state?.status, "INTERRUPTED");
  assert.equal(state?.phase, "plan-gen");
});

test("an already aborted signal interrupts before the next step", async () => {
  const cwd = await setup();
  const critic = fakeCritic([OK]);
  const builder = fakeBuilder(cwd, planPath);
  const signal = AbortSignal.abort();
  await assert.rejects(runPipeline({ builder, critic, config, cwd, signal }, start("spec")), hasExit(130));
  assert.equal(critic.calls.length, 0);
  assert.equal((await readState(cwd, config))?.status, "INTERRUPTED");
});

test("missing plan after plan-gen fails", async () => {
  const cwd = await setup();
  const critic = fakeCritic([OK]);
  const builder = { run: async () => {} };
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("spec")), hasExit(1));
  assert.equal((await readState(cwd, config))?.status, "FAILED");
});

test("empty COMMIT_MSG fails", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([]);
  const builder = fakeBuilder(cwd, planPath, async (i) => {
    if (i.task === "write-commit-msg") await writeFile(join(cwd, "COMMIT_MSG"), "");
  });
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("commit-msg")), hasExit(1));
  assert.equal((await readState(cwd, config))?.status, "FAILED");
});

test("criticPass honours outPath", async () => {
  const cwd = await setup();
  const critic = fakeCritic([NO]);
  const outPath = "out/review.md";
  const result = await criticPass({ critic, config, cwd }, { phase: "spec", specPath, planPath, round: 1, outPath });
  assert.equal(result.verdict, "CHANGES_REQUIRED");
  assert.equal(result.reviewFilePath, outPath);
  assert.equal(await readFile(join(cwd, outPath), "utf8"), NO);
});

test("criticPass writes a snapshot for the code phase", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([OK]);
  await criticPass({ critic, config, cwd }, { phase: "code", specPath, planPath, round: 1 });
  const snapshot = ".peerloop/context/code-snapshot.md";
  assert.ok(existsSync(join(cwd, snapshot)));
  assert.ok(critic.calls[0].prompt.includes(snapshot));
});

test("criticPass sends the code snapshot as stdin on the first call and the retry", async () => {
  const cwd = await setup(true);
  await appendFile(join(cwd, "README.md"), "tracked edit\n");
  const critic = fakeCritic([BAD, OK]);
  await criticPass({ critic, config, cwd }, { phase: "code", specPath, planPath, round: 1 });
  const snapshot = await readFile(join(cwd, ".peerloop/context/code-snapshot.md"), "utf8");
  assert.match(snapshot, /tracked edit/);
  assert.deepEqual(critic.calls.map((c) => c.stdin), [snapshot, snapshot]);
});

for (const phase of ["spec", "plan"] as const) {
  test(`criticPass sends no stdin for the ${phase} phase`, async () => {
    const cwd = await setup(true);
    const critic = fakeCritic([OK]);
    await criticPass({ critic, config, cwd }, { phase, specPath, planPath, round: 1 });
    assert.equal(critic.calls[0].stdin, undefined);
  });
}

test("a stale COMMIT_MSG left by an earlier run does not pass as a fresh draft", async () => {
  const cwd = await setup(true);
  await writeFile(join(cwd, "COMMIT_MSG"), "feat: stale\n");
  const critic = fakeCritic([]);
  const builder = { run: async () => {} };
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("commit-msg")), hasExit(1));
  assert.equal((await readState(cwd, config))?.status, "FAILED");
  assert.ok(!existsSync(join(cwd, "COMMIT_MSG")));
});

test("RUNNING states record the process pid and terminal states omit it", async () => {
  const cwd = await setup();
  const critic = fakeCritic([OK, OK, OK]);
  const seen: (number | undefined)[] = [];
  const builder = fakeBuilder(cwd, planPath, async () => {
    const s = await readState(cwd, config);
    assert.equal(s?.status, "RUNNING");
    seen.push(s?.pid);
  });
  const state = await runPipeline({ builder, critic, config, cwd }, start("spec"));
  assert.deepEqual(seen, [process.pid, process.pid, process.pid]);
  assert.equal(state.pid, undefined);
  const saved = await readState(cwd, config);
  assert.equal(saved?.status, "DONE");
  assert.ok(saved && !("pid" in saved));
});

test("a failed run's state omits the pid", async () => {
  const cwd = await setup();
  const critic = fakeCritic([OK]);
  const builder = { run: async () => {} };
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("spec")), hasExit(1));
  const saved = await readState(cwd, config);
  assert.equal(saved?.status, "FAILED");
  assert.ok(saved && !("pid" in saved));
});

test("an unknown start phase throws with exit 2 and runs nothing", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([]);
  const builder = fakeBuilder(cwd, planPath);
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("bogus" as Phase)), hasExit(2));
  assert.deepEqual(builder.tasks, []);
  assert.equal(await readState(cwd, config), null);
});

test("an existing plan left unchanged by write-plan fails the run", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([]);
  const builder = { run: async () => {} };
  await assert.rejects(runPipeline({ builder, critic, config, cwd }, start("plan-gen")), (e: unknown) => {
    assert.ok(hasExit(1)(e));
    assert.match((e as Error).message, /plan file was not updated/);
    return true;
  });
  assert.equal((await readState(cwd, config))?.status, "FAILED");
});

test("an existing plan rewritten by write-plan passes", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([OK, OK]);
  const builder = fakeBuilder(cwd, planPath, async (i) => {
    if (i.task === "write-plan") await writeFile(join(cwd, planPath), "# plan v2\n");
  });
  const state = await runPipeline({ builder, critic, config, cwd }, start("plan-gen"));
  assert.equal(state.status, "DONE");
});
