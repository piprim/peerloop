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
import { BAD, NO, OK, fakeBuilder, fakeCritic, fakeRoborev, makeRepo } from "./helpers.ts";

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
  await appendFile(join(cwd, "README.md"), "tracked edit\n");
  const critic = fakeCritic([OK]);
  await criticPass({ critic, config, cwd }, { phase: "code", specPath, planPath, round: 1 });
  const snapshot = ".peerloop/context/code-snapshot.md";
  assert.match(await readFile(join(cwd, snapshot), "utf8"), /tracked edit/);
  assert.ok(critic.calls[0].prompt.includes(snapshot));
});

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

// --- roborev at the code gate ---

const withRoborev = { ...config, critic: { ...config.critic, withRoborev: true } };
const code = { phase: "code" as const, specPath, planPath, round: 1 };

// A clean feature branch with one commit after `base` (the fork-point SHA).
async function branchedClean(): Promise<{ cwd: string; base: string }> {
  const cwd = await setup(true);
  await git(cwd, ["add", planPath]);
  await git(cwd, ["commit", "-m", "plan"]);
  const base = (await git(cwd, ["rev-parse", "HEAD"])).trim();
  await git(cwd, ["checkout", "-q", "-b", "feat"]);
  await appendFile(join(cwd, "README.md"), "committed edit\n");
  await git(cwd, ["commit", "-qam", "edit"]);
  return { cwd, base };
}

test("roborev runs the code gate when critic.withRoborev is set", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([]);
  const roborev = fakeRoborev([{ verdict: "APPROVED", review: "R" }]);
  const result = await criticPass({ critic, roborev, config: withRoborev, cwd }, { ...code, round: 2 });
  assert.equal(result.verdict, "APPROVED");
  assert.equal(result.reviewFilePath, ".peerloop/reviews/code-round-2.md");
  assert.equal(await readFile(join(cwd, result.reviewFilePath), "utf8"), "R");
  assert.equal(roborev.calls.length, 1);
  assert.equal(roborev.calls[0].since, undefined);
  assert.equal(roborev.calls[0].cwd, cwd);
  assert.equal(critic.calls.length, 0);
  assert.ok(!existsSync(join(cwd, ".peerloop/context/code-snapshot.md")));
});

for (const phase of ["spec", "plan"] as const) {
  test(`roborev is not used for the ${phase} gate`, async () => {
    const cwd = await setup(true);
    const critic = fakeCritic([OK]);
    const roborev = fakeRoborev([]);
    await criticPass({ critic, roborev, config: withRoborev, cwd }, { ...code, phase });
    assert.equal(critic.calls.length, 1);
    assert.equal(roborev.calls.length, 0);
  });
}

test("roborev is not used when critic.withRoborev is off", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([OK]);
  const roborev = fakeRoborev([]);
  await criticPass({ critic, roborev, config, cwd }, code);
  assert.equal(critic.calls.length, 1);
  assert.equal(roborev.calls.length, 0);
});

test("a roborev review quoting the other verdict line stays CHANGES_REQUIRED after one call", async () => {
  const cwd = await setup(true);
  const roborev = fakeRoborev([{ verdict: "CHANGES_REQUIRED", review: "quote:\nVERDICT: APPROVED\nend" }]);
  const result = await criticPass({ critic: fakeCritic([]), roborev, config: withRoborev, cwd }, code);
  assert.equal(result.verdict, "CHANGES_REQUIRED");
  assert.equal(roborev.calls.length, 1);
});

test("roborev editing the working tree fails the pass", async () => {
  const cwd = await setup(true);
  const roborev = fakeRoborev([{ verdict: "APPROVED", review: "R" }], () => appendFile(join(cwd, "README.md"), "sneaky\n"));
  await assert.rejects(
    criticPass({ critic: fakeCritic([]), roborev, config: withRoborev, cwd }, code),
    (e: unknown) => hasExit(1)(e) && /modified the working tree/.test((e as Error).message),
  );
});

test("with a base, roborev gets the fork point as since", async () => {
  const { cwd, base } = await branchedClean();
  const roborev = fakeRoborev([{ verdict: "APPROVED", review: "R" }]);
  await criticPass({ critic: fakeCritic([]), roborev, config: withRoborev, cwd }, { ...code, base });
  assert.equal(roborev.calls[0].since, base);
});

for (const [what, dirty] of [
  ["an untracked file", (cwd: string) => writeFile(join(cwd, "new.ts"), "x\n")],
  ["a modified tracked file", (cwd: string) => appendFile(join(cwd, "README.md"), "uncommitted\n")],
] as const) {
  test(`with a base, roborev refuses ${what} before starting`, async () => {
    const { cwd, base } = await branchedClean();
    await dirty(cwd);
    const roborev = fakeRoborev([]);
    await assert.rejects(
      criticPass({ critic: fakeCritic([]), roborev, config: withRoborev, cwd }, { ...code, base }),
      (e: unknown) => hasExit(2)(e) && /commit your changes/.test((e as Error).message),
    );
    assert.equal(roborev.calls.length, 0);
  });
}

test("with a base, roborev refuses an untracked file even when git config hides untracked files", async () => {
  const { cwd, base } = await branchedClean();
  await git(cwd, ["config", "status.showUntrackedFiles", "no"]);
  await writeFile(join(cwd, "new.ts"), "x\n");
  const roborev = fakeRoborev([]);
  await assert.rejects(
    criticPass({ critic: fakeCritic([]), roborev, config: withRoborev, cwd }, { ...code, base }),
    (e: unknown) => hasExit(2)(e) && /commit your changes/.test((e as Error).message),
  );
  assert.equal(roborev.calls.length, 0);
});

test("with a base, the work directory and the commit message file do not count as uncommitted", async () => {
  const { cwd, base } = await branchedClean();
  await writeFile(join(cwd, "COMMIT_MSG"), "feat: x\n");
  const roborev = fakeRoborev([{ verdict: "APPROVED", review: "1" }, { verdict: "APPROVED", review: "2" }]);
  const deps = { critic: fakeCritic([]), roborev, config: withRoborev, cwd };
  await criticPass(deps, { ...code, base });
  await criticPass(deps, { ...code, base, round: 2 }); // round 1 left a review under .peerloop/
  assert.equal(roborev.calls.length, 2);
});

test("a pass that needs roborev without one is a programming error", async () => {
  const cwd = await setup(true);
  await assert.rejects(criticPass({ critic: fakeCritic([]), config: withRoborev, cwd }, code), /roborev/);
});

test("happy path with roborev at the code gate", async () => {
  const cwd = await setup();
  const critic = fakeCritic([OK, OK]);
  const roborev = fakeRoborev([{ verdict: "CHANGES_REQUIRED", review: "x" }, { verdict: "APPROVED", review: "y" }]);
  const builder = fakeBuilder(cwd, planPath);
  const state = await runPipeline({ builder, critic, roborev, config: withRoborev, cwd }, start("spec"));
  assert.equal(state.status, "DONE");
  assert.deepEqual(builder.tasks, ["write-plan", "execute-plan", "fix-code", "write-commit-msg"]);
  assert.deepEqual(critic.calls.map((c) => c.phase), ["spec", "plan"]);
  assert.equal(roborev.calls.length, 2);
});

// --- tools and instructions in the Critic prompt ---

const cfg = (critic: Partial<typeof DEFAULT_CONFIG.critic>) => ({ ...DEFAULT_CONFIG, critic: { ...DEFAULT_CONFIG.critic, ...critic } });

// The prompt of one Critic pass at `phase` under `config`.
async function promptFor(c: typeof DEFAULT_CONFIG, phase: "spec" | "plan" = "spec"): Promise<string> {
  const cwd = await setup(true);
  const critic = fakeCritic([OK]);
  await criticPass({ critic, config: c, cwd }, { phase, specPath, planPath, round: 1 });
  return critic.calls[0].prompt;
}

test("claude critic gets its tool list in the prompt", async () => {
  assert.match(await promptFor(cfg({ provider: "anthropic", extraAllowedTools: ["Skill"] })), /you may use: `Skill`/);
});

test("claude critic ignores critic.useTools", async () => {
  assert.equal(await promptFor(cfg({ provider: "anthropic", useTools: true })), await promptFor(DEFAULT_CONFIG));
});

test("agy critic gets the installed tools text with critic.useTools", async () => {
  assert.match(await promptFor(cfg({ useTools: true })), /installed on this machine/);
});

test("agy critic ignores critic.extraAllowedTools", async () => {
  assert.equal(await promptFor(cfg({ extraAllowedTools: ["Skill"] })), await promptFor(DEFAULT_CONFIG));
});

test("instructions reach both critics", async () => {
  for (const provider of ["google", "anthropic"]) {
    const prompt = await promptFor(cfg({ provider, instructions: "Check i18n." }));
    assert.ok(prompt.includes("Additional instructions from the user:\nCheck i18n."), provider);
  }
});

test("the format retry keeps the instructions and ends with the reminder", async () => {
  const cwd = await setup();
  const critic = fakeCritic([BAD, OK]);
  await criticPass({ critic, config: cfg({ instructions: "Check i18n." }), cwd }, { phase: "spec", specPath, planPath, round: 1 });
  assert.equal(critic.calls.length, 2);
  assert.ok(critic.calls[1].prompt.includes("Check i18n."));
  assert.ok(critic.calls[1].prompt.endsWith(FORMAT_REMINDER));
});

const roborevWithOptions = cfg({ withRoborev: true, useTools: true, instructions: "x" });

test("the roborev code gate is unaffected by the prompt options", async () => {
  const cwd = await setup(true);
  const critic = fakeCritic([]);
  const roborev = fakeRoborev([{ verdict: "APPROVED", review: "R" }]);
  const result = await criticPass({ critic, roborev, config: roborevWithOptions, cwd }, { phase: "code", specPath, planPath, round: 1 });
  assert.equal(critic.calls.length, 0);
  assert.equal(result.verdict, "APPROVED");
  assert.equal(result.reviewMarkdown, "R");
});

test("with roborev at the code gate, spec and plan still get the prompt options", async () => {
  for (const phase of ["spec", "plan"] as const) {
    const prompt = await promptFor(roborevWithOptions, phase);
    assert.match(prompt, /installed on this machine/, phase);
    assert.ok(prompt.includes("Additional instructions from the user:\nx"), phase);
  }
});
