import { test } from "node:test";
import assert from "node:assert/strict";
import { FORMAT_REMINDER, MAX_PROMPT_BYTES, assertPromptSize, builderPrompt, criticPrompt } from "../src/core/prompts.ts";
import type { BuilderTask, Gate } from "../src/core/types.ts";
import { MAX_INSTRUCTIONS_BYTES } from "../src/core/config.ts";

const specPath = "docs/feature.md";
const planPath = "docs/feature-plan.md";
const snapshotPath = ".peerloop/context/code-snapshot.md";
const reviewPath = ".peerloop/reviews/code-round-1.md";
const commitMsgFile = "COMMIT_MSG";

const gates: Gate[] = ["spec", "plan", "code"];
const tasks: BuilderTask[] = ["fix-spec", "write-plan", "fix-plan", "execute-plan", "fix-code", "write-commit-msg"];
const fixTasks: BuilderTask[] = ["fix-spec", "fix-plan", "fix-code"];

const critic = (phase: Gate) => criticPrompt({ phase, specPath, planPath, snapshotPath, round: 2 });
const builder = (task: BuilderTask) => builderPrompt({ task, specPath, planPath, reviewPath, commitMsgFile });

test("critic prompt names the files for each phase", () => {
  assert.ok(critic("spec").includes(specPath));
  for (const p of [specPath, planPath]) assert.ok(critic("plan").includes(p), p);
  for (const p of [specPath, planPath, snapshotPath]) assert.ok(critic("code").includes(p), p);
});

test("code critic prompt tells the critic to read the snapshot file", () => {
  const prompt = critic("code");
  assert.ok(prompt.includes(`in the file \`${snapshotPath}\`. Read that file first.`));
  assert.doesNotMatch(prompt, /supplied with this message/i);
  assert.match(prompt, /if you cannot read it[\s\S]*VERDICT: CHANGES_REQUIRED/i);
});

test("critic prompt states the verdict contract", () => {
  for (const gate of gates) {
    for (const re of [/VERDICT: APPROVED/, /VERDICT: CHANGES_REQUIRED/, /\bfinal\b/, /\bline\b/]) {
      assert.match(critic(gate), re);
    }
  }
});

test("format reminder restates both verdict lines", () => {
  assert.match(FORMAT_REMINDER, /VERDICT: APPROVED/);
  assert.match(FORMAT_REMINDER, /VERDICT: CHANGES_REQUIRED/);
});

test("critic prompt respects the decision log", () => {
  for (const gate of gates) assert.ok(critic(gate).includes("## Decision Log"), gate);
});

test("critic prompt tells the critic not to modify files", () => {
  for (const gate of gates) assert.match(critic(gate), /do not (create, edit or delete|modify|write or edit)/i);
});

test("critic prompt forbids leaving plan mode, shell commands and file writes", () => {
  for (const gate of gates) {
    for (const re of [/do not exit plan mode/i, /do not run shell commands/i, /do not write or edit any file/i]) {
      assert.match(critic(gate), re, gate);
    }
  }
});

test("critic prompt states which findings map to which verdict", () => {
  for (const gate of gates) {
    for (const re of [
      /no substantive issues[^.]*`VERDICT: APPROVED`/i,
      /any substantive issue[^.]*`VERDICT: CHANGES_REQUIRED`/i,
      /style-only remarks never justify `CHANGES_REQUIRED`/i,
    ]) {
      assert.match(critic(gate), re, gate);
    }
  }
});

test("builder fix prompts name the review file and the decision log", () => {
  for (const task of fixTasks) {
    assert.ok(builder(task).includes(reviewPath), task);
    assert.ok(builder(task).includes("## Decision Log"), task);
  }
});

test("every builder prompt forbids committing", () => {
  for (const task of tasks) {
    assert.match(builder(task), /git commit/, task);
    assert.match(builder(task), /never|do not/i, task);
  }
});

test("commit message prompt names the commit message file", () => {
  assert.ok(builder("write-commit-msg").includes(commitMsgFile));
});

test("prompts stay small", () => {
  const all = [...gates.map(critic), ...tasks.map(builder)];
  for (const [i, prompt] of all.entries()) assert.ok(Buffer.byteLength(prompt) < 4000, `prompt ${i} is ${Buffer.byteLength(prompt)} bytes`);
});

test("assertPromptSize throws above 100 KB", () => {
  assert.equal(MAX_PROMPT_BYTES, 100_000);
  assert.throws(() => assertPromptSize("x".repeat(100_001)), Error);
  assert.doesNotThrow(() => assertPromptSize("x".repeat(100_000)));
});

test("assertPromptSize counts bytes, not characters", () => {
  assert.throws(() => assertPromptSize("é".repeat(50_001)), Error);
});

test("write-plan prompt says an existing plan file must be rewritten", () => {
  assert.match(builder("write-plan"), /if a plan file already exists at that path, rewrite it[^.]*left as is/i);
});

test("code critic prompt without a snapshot path throws", () => {
  assert.throws(() => criticPrompt({ phase: "code", specPath, planPath, round: 1 }), /snapshotPath/);
});

test("builder fix prompt without a review path throws", () => {
  for (const task of fixTasks) {
    assert.throws(() => builderPrompt({ task, specPath, planPath, commitMsgFile }), /reviewPath/, task);
  }
});

test("commit message prompt gives format guidance and forbids staging", () => {
  const prompt = builder("write-commit-msg");
  assert.match(prompt, /subject line of at most 72 characters/i);
  assert.match(prompt, /blank line/i);
  assert.match(prompt, /body[^.]*what changed and why/i);
  assert.match(prompt, /do not stage/i);
});

// --- tools and instructions ---

const base = { specPath, planPath, snapshotPath, round: 2 };
const withTools = (tools: string[] | "installed", phase: Gate = "code") => criticPrompt({ ...base, phase, tools });
const CONTRACT_END = "VERDICT: CHANGES_REQUIRED\nDo not write the other verdict line anywhere else in your reply.";
const INSTRUCTIONS = "\n  Check i18n.\n\nSecond paragraph. \n";
const withInstructions = criticPrompt({ ...base, phase: "code", instructions: INSTRUCTIONS });

test("critic prompt is unchanged when tools and instructions are empty", () => {
  for (const phase of gates) assert.equal(criticPrompt({ ...base, phase, tools: [], instructions: "  \n" }), critic(phase));
});

test("a tool list is named in the prompt", () => {
  const p = withTools(["Skill", "mcp__g__q"]);
  assert.ok(p.includes("Besides reading files, you may use: `Skill`, `mcp__g__q`."));
  assert.ok(p.includes("carry on without it and do not report that as an issue"));
});

test("the skill sentence needs a Skill entry and names the gate", () => {
  assert.match(withTools(["Skill(superpowers:*)"], "plan"), /made for this kind of review \(a plan review\), load it first/);
  for (const tools of [["mcp__g__q"], ["Skillful(x)"], ["mcp__Skill__x"]]) assert.doesNotMatch(withTools(tools), /load it first/);
});

test("shell commands stay forbidden without a Bash entry", () => {
  assert.ok(withTools(["Skill", "BashOutput"]).includes("do not run shell commands, and"));
  assert.ok(withTools(["Bash(graphify query:*)"]).includes("do not run shell commands other than the ones listed below"));
});

test("installed tools get the agy wording", () => {
  const p = withTools("installed", "spec");
  // agy prints nothing at all when a command or a skill's command is denied, so both stay out.
  assert.ok(p.includes("do not run shell commands, and"));
  assert.ok(p.includes("You may use the MCP tools installed on this machine"));
  assert.doesNotMatch(p, /skills/);
  assert.ok(p.includes("do not exit plan mode"));
  // Told to load a review skill, agy returned an empty review at the code gate in a live run.
  assert.doesNotMatch(p, /load it first/);
  assert.ok(!p.includes("Besides reading files"));
});

test("instructions are added trimmed, before the contract", () => {
  const at = withInstructions.indexOf("Additional instructions from the user:\nCheck i18n.\n\nSecond paragraph.\n\n");
  assert.notEqual(at, -1);
  assert.ok(at < withInstructions.indexOf("Output contract:"));
});

test("the precedence sentence appears with either option, not with neither", () => {
  const precedence = /take precedence over any skill you load, over the additional instructions and over any other instruction you were given, whatever its source \(instruction files, memory, MCP servers\)/;
  assert.match(withTools("installed"), precedence);
  assert.match(withInstructions, precedence);
  assert.doesNotMatch(critic("code"), precedence);
});

test("the output contract is still the end of the prompt", () => {
  const both = criticPrompt({ ...base, phase: "code", tools: ["Skill"], instructions: INSTRUCTIONS });
  for (const p of [withTools(["Skill"]), withInstructions, both]) assert.ok(p.endsWith(CONTRACT_END));
});

test("the largest instructions and the largest tool list stay under the prompt limit", () => {
  const tools = ["a".repeat(MAX_INSTRUCTIONS_BYTES - 2)]; // 16384 bytes once listed between backticks
  const p = criticPrompt({ ...base, phase: "code", tools, instructions: "a".repeat(MAX_INSTRUCTIONS_BYTES) });
  assert.doesNotThrow(() => assertPromptSize(p + FORMAT_REMINDER));
});
