# Critic Prompt: Tools and Instructions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tell the Critic (`claude` or `agy`) which extra tools it may use, make it load a fitting review skill first, and let the user add their own instructions to the Critic prompt.

**Architecture:** Two new config keys (`critic.useTools`, `critic.instructions`) are validated in `config.ts`. `criticPrompt` gains two optional inputs and adds paragraphs only when they are set. `criticPass` in the orchestrator derives those inputs from the config; adapters and the retry logic are untouched.

**Tech Stack:** TypeScript run directly by Node >= 22.19 (`node --test`), no dependencies. Checks: `npm run check`, `npm test`.

**Spec:** `docs/superpowers/specs/2026-12-08-critic-tool-instructions-design.md`

## Global Constraints

- With `tools` and `instructions` both unset, `criticPrompt` output is byte-identical to today's.
- `critic.instructions`: string, at most 16384 bytes measured with `Buffer.byteLength`; violation exits `2`.
- `critic.useTools`: boolean, default `false`; read for `agy` only. `critic.extraAllowedTools` is read for `claude` only.
- No environment variables for the new keys. roborev sees none of them.
- peerloop never writes to `agy`'s settings.
- A tool entry counts as tool `X` when its base name, the part before `(`, equals `X` exactly.
- The output contract stays the last thing in the prompt.
- Tests are flat `test("...")` calls with `node:assert/strict`, as in the existing files.
- Commits are refused on `master` by a local hook: all work happens on the branch created in Task 0.

## Review Focus

1. `critic.instructions: null` in a config file: exits `2` naming the key, never a `TypeError` from `.trim()`. (Task 1)
2. Instructions with several paragraphs, quotes and backticks: reach the CLI as one argv element, unchanged, and the output contract is still last. (Task 3)
3. Format retry with instructions set: the retry prompt still carries the instructions, and `FORMAT_REMINDER` is its end. (Task 3)
4. Entries that only start like a tool (`BashOutput`, `Skillful(x)`, `mcp__Skill__x`): do not relax the shell sentence or add the skill sentence. (Task 2)
5. Instructions at the 16384-byte limit plus a full tool list: the prompt with `FORMAT_REMINDER` appended is still under `MAX_PROMPT_BYTES`. (Task 2)

---

### Task 0: Branch carrying the uncommitted Claude Critic work

The working tree holds finished, tested, uncommitted work this plan builds on (`critic.provider: "anthropic"`, `critic.extraAllowedTools`). `ROADMAP.md` and `plan.md` are untracked files of the user's: leave them alone.

- [ ] **Step 1: Create the branch**

```bash
git switch -c feat/claude-critic
```

- [ ] **Step 2: Verify the starting point**

Run: `npm run check && npm test`
Expected: no type errors; `pass 305`, `fail 0`.

- [ ] **Step 3: Commit the existing work and the two documents**

```bash
git add README.md src test docs/superpowers/specs/2026-12-08-critic-tool-instructions-design.md docs/superpowers/plans/2026-12-08-critic-tool-instructions.md
git commit -m "feat(critic): run the Critic with claude when critic.provider is anthropic"
```

---

### Task 1: Config keys and `criticCli` in `config.ts`

**Files:**
- Modify: `src/core/types.ts` (`Config.critic`)
- Modify: `src/core/config.ts` (`DEFAULT_CONFIG`, `validate`, new export)
- Modify: `src/core/adapters/detect.ts`, `src/core/adapters/vendor-cli.ts`, `src/core/adapters/roborev.ts` (import only)
- Test: `test/config.test.ts`

**Interfaces:**
- Produces: `Config.critic.useTools: boolean`, `Config.critic.instructions: string`
- Produces: `export const MAX_INSTRUCTIONS_BYTES = 16384` in `src/core/config.ts`
- Produces: `export const criticCli = (config: Config): "claude" | "agy"` in `src/core/config.ts`, moved unchanged from `src/core/adapters/detect.ts`

- [ ] **Step 1: Write the failing tests** in `test/config.test.ts`

Add to the existing `badKeyValues` table:

```ts
  [{ critic: { useTools: "true" } }, /critic\.useTools/],
  [{ critic: { instructions: null } }, /critic\.instructions/],
  [{ critic: { instructions: 1 } }, /critic\.instructions/],
```

Only short values go in that table: its loop prints each value in the test name.

And new tests (import `criticCli` and `MAX_INSTRUCTIONS_BYTES` from `../src/core/config.ts`):

```ts
test("the new critic keys default to off", (t) => {
  const { critic } = loadConfig(setup(t));
  assert.equal(critic.useTools, false);
  assert.equal(critic.instructions, "");
});

test("critic.instructions accepts exactly the byte limit", (t) => {
  const text = "a".repeat(MAX_INSTRUCTIONS_BYTES);
  assert.equal(loadConfig(setup(t, { project: { critic: { instructions: text } } })).critic.instructions, text);
});

test("critic.instructions over the byte limit exits 2", (t) => {
  const over = (instructions: string) => () => loadConfig(setup(t, { project: { critic: { instructions } } }));
  assert.throws(over("a".repeat(MAX_INSTRUCTIONS_BYTES + 1)), exits2(/critic\.instructions/));
  // 16386 bytes, though its .length (8193) is under the limit.
  assert.throws(over("é".repeat(MAX_INSTRUCTIONS_BYTES / 2 + 1)), exits2(/critic\.instructions/));
});

test("the project file replaces the user file's critic.instructions", (t) => {
  const config = loadConfig(setup(t, { global: { critic: { instructions: "from user" } }, project: { critic: { instructions: "from project" } } }));
  assert.equal(config.critic.instructions, "from project");
});

test("criticCli follows critic.provider", () => {
  assert.equal(criticCli(DEFAULT_CONFIG), "agy");
  assert.equal(criticCli({ ...DEFAULT_CONFIG, critic: { ...DEFAULT_CONFIG.critic, provider: "anthropic" } }), "claude");
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/config.test.ts`
Expected: FAIL (missing exports, defaults `undefined`).

- [ ] **Step 3: Implement**

- `types.ts`: add `useTools: boolean; instructions: string` to `Config.critic`.
- `config.ts`: defaults `useTools: false, instructions: ""`; move `criticCli` here with its comment; in `validate`, next to the `critic.withRoborev` check:
  - `critic.useTools` must be `a boolean`;
  - `critic.instructions` must be `a string of at most 16384 bytes` (one check: `typeof` string and `Buffer.byteLength(v) <= MAX_INSTRUCTIONS_BYTES`).
- `detect.ts`: delete `criticCli`, import it from `../config.ts`. `vendor-cli.ts` and `roborev.ts`: import it from `../config.ts` instead of `./detect.ts`.

- [ ] **Step 4: Run to verify**

Run: `npm run check && npm test`
Expected: no type errors; all tests pass.

- [ ] **Step 5: Commit**

```bash
git add src test
git commit -m "feat(critic): critic.useTools and critic.instructions options"
```

---

### Task 2: `criticPrompt` paragraphs

**Files:**
- Modify: `src/core/prompts.ts` (`criticPrompt`)
- Test: `test/prompts.test.ts`

**Interfaces:**
- Consumes: `MAX_INSTRUCTIONS_BYTES` from `src/core/config.ts` (tests only)
- Produces: `criticPrompt(i: { phase: Gate; specPath: string; planPath: string; snapshotPath?: string; round: number; tools?: string[] | "installed"; instructions?: string }): string`

- [ ] **Step 1: Write the failing tests** in `test/prompts.test.ts`

Helper next to the existing `critic`:

```ts
const base = { specPath, planPath, snapshotPath, round: 2 };
const withTools = (tools: string[] | "installed", phase: Gate = "code") => criticPrompt({ ...base, phase, tools });
const CONTRACT_END = "VERDICT: CHANGES_REQUIRED\nDo not write the other verdict line anywhere else in your reply.";
```

Tests, one `test(...)` each:

| Name | Assertions |
|---|---|
| `critic prompt is unchanged when tools and instructions are empty` | for each gate: `criticPrompt({ ...base, phase, tools: [], instructions: "  \n" })` `===` `critic(phase)` |
| `a tool list is named in the prompt` | `withTools(["Skill", "mcp__g__q"])` includes ``Besides reading files, you may use: `Skill`, `mcp__g__q`.`` and `carry on without it and do not report that as an issue` |
| `the skill sentence needs a Skill entry and names the gate` | `withTools(["Skill(superpowers:*)"], "plan")` matches `/made for this kind of review \(a plan review\), load it first/`; `withTools(["mcp__g__q"])`, `withTools(["Skillful(x)"])` and `withTools(["mcp__Skill__x"])` do not match `/load it first/` |
| `shell commands stay forbidden without a Bash entry` | `withTools(["Skill", "BashOutput"])` includes `do not run shell commands, and`; `withTools(["Bash(graphify query:*)"])` includes `do not run shell commands other than the ones listed below` |
| `installed tools get the agy wording` | `withTools("installed", "spec")` includes `run no shell command that changes anything`, `the skills and MCP tools installed on this machine`, `(a spec review)`; does not include `Besides reading files`; still includes `do not exit plan mode` |
| `instructions are added trimmed, before the contract` | with `instructions: "\n  Check i18n.\n\nSecond paragraph. \n"`: includes `Additional instructions from the user:\nCheck i18n.\n\nSecond paragraph.\n\n`; index of that text `<` index of `Output contract:` |
| `the precedence sentence appears with either option, not with neither` | `/take precedence over any skill you load and over the additional instructions/` matches `withTools("installed")`, matches the instructions-only prompt, does not match `critic("code")` |
| `the output contract is still the end of the prompt` | for tools-only, instructions-only and both: `prompt.endsWith(CONTRACT_END)` |
| `the largest instructions and a tool list stay under the prompt limit` | `tools`: 50 entries of `"mcp__server__tool_name_" + n`; `instructions`: `"a".repeat(MAX_INSTRUCTIONS_BYTES)`; `assert.doesNotThrow(() => assertPromptSize(prompt + FORMAT_REMINDER))` |

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/prompts.test.ts`
Expected: the nine new tests FAIL; existing ones pass.

- [ ] **Step 3: Implement in `criticPrompt`**

Normalise first: `tools` is unset when it is an empty array; `instructions` is `i.instructions?.trim()`, unset when empty. `baseName = (t) => t.split("(")[0]`; `has = (name)` is true for `"installed"` only when `name === "Skill"`, and for a list when some entry's base name equals `name`.

Exact copy (the spec fixes it). The read-only paragraph, one of:

- unset, or a list without a `Bash` entry (today's text):
  `You are read-only: do not exit plan mode, do not run shell commands, and do not write or edit any file. Reply with your review as text only.`
- a list with a `Bash` entry:
  `You are read-only: do not exit plan mode, do not run shell commands other than the ones listed below, and do not write or edit any file. Reply with your review as text only.`
- `"installed"`:
  `You are read-only: do not exit plan mode, do not write or edit any file, and run no shell command that changes anything. Reply with your review as text only.`

Tools paragraph, directly after it, when `tools` is set:

- a list (entries each wrapped in backticks, joined with `, `):
  ``Besides reading files, you may use: `A`, `B`. Use them where they make the review better. Any of them may be missing or fail on this machine: if so, carry on without it and do not report that as an issue.``
- `"installed"`:
  `You may use the skills and MCP tools installed on this machine, a code graph for example, where they make the review better. Any of them may be missing or fail: if so, carry on without it and do not report that as an issue.`
- then, in the same paragraph after one space, when `has("Skill")`:
  `If a skill listed as available to you is made for this kind of review (a ${phase} review), load it first and follow it. If none fits, review without one: do not use a code review skill on a specification or a plan.`

Between the `## Decision Log` paragraph and `Output contract:`, each as its own paragraph:

- when `instructions` is set: `Additional instructions from the user:\n${instructions}`
- when `tools` or `instructions` is set:
  ``The rules of this prompt (you are read-only, only substantive issues justify `CHANGES_REQUIRED`, documented trade-offs are respected, and the output contract below) take precedence over any skill you load and over the additional instructions.``

Build the prompt from an array of paragraphs filtered for `undefined` and joined with `\n\n`, so the unset case cannot drift from today's string.

- [ ] **Step 4: Run to verify**

Run: `npm run check && npm test`
Expected: no type errors; all tests pass, including the pre-existing prompt tests unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/core/prompts.ts test/prompts.test.ts
git commit -m "feat(critic): tools and instructions paragraphs in the Critic prompt"
```

---

### Task 3: Wiring in `criticPass`, and the README

**Files:**
- Modify: `src/core/orchestrator.ts` (`criticPass`, the `criticPrompt` call)
- Modify: `README.md`
- Test: `test/orchestrator.test.ts`, `test/cli.test.ts`

**Interfaces:**
- Consumes: `criticCli` (Task 1), `criticPrompt` with `tools` and `instructions` (Task 2)

- [ ] **Step 1: Write the failing tests**

`test/orchestrator.test.ts`. Use the existing `fakeCritic([OK])` (or `fakeCritic([BAD, OK])` for the retry test): it records every input, so the prompt is `critic.calls[n].prompt`. A `cfg(critic)` helper returns `{ ...DEFAULT_CONFIG, critic: { ...DEFAULT_CONFIG.critic, ...critic } }`. All call `criticPass` at the `spec` gate unless said otherwise.

| Name | Config | Assertions on the recorded prompt |
|---|---|---|
| `claude critic gets its tool list in the prompt` | `provider: "anthropic", extraAllowedTools: ["Skill"]` | matches ``/you may use: `Skill`/`` |
| `claude critic ignores critic.useTools` | `provider: "anthropic", useTools: true` | equals the prompt recorded with `DEFAULT_CONFIG` |
| `agy critic gets the installed tools text with critic.useTools` | `useTools: true` | matches `/installed on this machine/` |
| `agy critic ignores critic.extraAllowedTools` | `extraAllowedTools: ["Skill"]` | equals the prompt recorded with `DEFAULT_CONFIG` |
| `instructions reach both critics` | `instructions: "Check i18n."`, once with each provider | includes `Additional instructions from the user:\nCheck i18n.` |
| `the format retry keeps the instructions and ends with the reminder` | `instructions: "Check i18n."`, stub returns `BAD` then `OK` | two prompts recorded; the second includes `Check i18n.` and `endsWith(FORMAT_REMINDER)` |
| `the roborev code gate is unaffected by the prompt options` | `withRoborev: true, useTools: true, instructions: "x"`, `code` gate, `fakeRoborev` | `critic.calls` is empty; the verdict comes from roborev |
| `with roborev at the code gate, spec and plan still get the prompt options` | same config, `spec` gate then `plan` gate | both recorded prompts match `/installed on this machine/` and include `Additional instructions from the user:\nx` |

`test/cli.test.ts`, next to the existing Claude Critic tests (reuse `claudeCriticRepo`):

```ts
test("critic.instructions reaches the claude Critic as written", async () => {
  const instructions = 'Check "quotes" and `ticks`.\n\nSecond paragraph.';
  const { repo, pathDir } = await claudeCriticRepo({ extraAllowedTools: ["Skill"], instructions });
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const argv = await readFile(join(pathDir, "claude.argv"), "utf8");
  assert.ok(argv.includes(`Additional instructions from the user:\n${instructions}\n\n`));
  assert.match(argv, /you may use: `Skill`/);
  assert.match(argv, /Do not write the other verdict line anywhere else in your reply\.\n--model\nm\n--tools\n/); // `claudeCriticRepo` sets model "m"
});

test("critic.useTools reaches the agy Critic", async () => {
  const repo = await repoWithSpec();
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ critic: { useTools: true } }));
  const pathDir = await stubs(`printf '%s\\n' "$@" > "$0.argv"; ${APPROVE}`);
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(await readFile(join(pathDir, "agy.argv"), "utf8"), /installed on this machine/);
});

test("critic.instructions reaches the agy Critic without critic.useTools", async () => {
  const repo = await repoWithSpec();
  await writeFile(join(repo, ".peerloop.json"), JSON.stringify({ critic: { instructions: "Check i18n." } }));
  const pathDir = await stubs(`printf '%s\\n' "$@" > "$0.argv"; ${APPROVE}`);
  const r = await cli(["critic", "spec", "--spec", "spec.md"], { cwd: repo, pathDir });
  assert.equal(r.code, 0, r.stderr);
  const argv = await readFile(join(pathDir, "agy.argv"), "utf8");
  assert.ok(argv.includes("Additional instructions from the user:\nCheck i18n."));
  assert.doesNotMatch(argv, /installed on this machine/);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/orchestrator.test.ts test/cli.test.ts`
Expected: the new tests FAIL (prompt lacks the text); the roborev one may already pass.

- [ ] **Step 3: Implement in `criticPass`**

Replace `criticPrompt({ ...i, snapshotPath })` so that it also passes:

- `tools`: `config.critic.extraAllowedTools` when `criticCli(config) === "claude"`; `"installed"` when it is `"agy"` and `config.critic.useTools`; otherwise `undefined`;
- `instructions`: `config.critic.instructions`.

Import `criticCli` from `./config.ts`. Nothing else in the file changes.

- [ ] **Step 4: Update `README.md`**

- Config table: add
  - `critic.useTools` | `false` | | Boolean. Tells the `agy` Critic it may use its installed skills and MCP tools. Ignored by `claude`, which uses `critic.extraAllowedTools`
  - `critic.instructions` | `""` | | String of at most 16384 bytes, added to the Critic prompt for `agy` and `claude`. A project file's value replaces the user file's. Not seen by roborev
- "Claude as the Critic": say that the prompt lists the allowed tools, asks for a fitting review skill to be loaded first when `Skill` is allowed, tells the Critic to carry on when a tool is missing, and that the prompt's own rules take precedence over a skill.
- A short paragraph for `agy` with `critic.useTools`: what it may use is whatever its own settings allow; peerloop does not change them.
- The trust note (the `.peerloop.json` sentence about widening what the Builder runs): add that it can also add text to the Critic prompt and turn on the Critic's tools.
- "It never commits": qualify "is told not to leave it, run shell commands or edit files" for `critic.useTools` and for a `Bash` entry in `critic.extraAllowedTools`.

- [ ] **Step 5: Run to verify**

Run: `npm test && npm run check && npm run build`
Expected: all tests pass; no type errors; the build emits cleanly (`criticCli` changed files in Task 1).

- [ ] **Step 6: Commit**

```bash
git add src/core/orchestrator.ts test README.md
git commit -m "feat(critic): pass tools and instructions from the config to the Critic prompt"
```

---

### Task 4: Live checks

No stub can show what the real CLIs do with the new text. Each run, in this repository:

```bash
node bin/peerloop.mjs critic <gate> \
  --spec docs/superpowers/specs/2026-12-08-critic-tool-instructions-design.md \
  --plan docs/superpowers/plans/2026-12-08-critic-tool-instructions.md \
  --out .peerloop/reviews/live-<n>.md
```

(`bin/peerloop.mjs` is the entrypoint; `src/cli/main.ts` only exports `main` and does nothing when run directly.) For the `code` gate, add `--base master`.

Each run uses a temporary `.peerloop.json`, untracked and removed at the end; it must exist before the run starts so the guard sees no change. The user's `~/.config/peerloop/config.json` is loaded beneath it, so every step's file sets all five keys below, never fewer:

```json
{ "critic": { "provider": "...", "withRoborev": false, "extraAllowedTools": [], "useTools": false, "instructions": "" } }
```

The steps name only the keys that differ from that base.

A run passes when it exits `0` or `10`, the review file ends with a `VERDICT:` line, and `git status --short` is the same before and after.

- [ ] **Step 1: `claude`, spec gate, `Skill` allowed**

`provider: "anthropic"`, `extraAllowedTools: ["Skill"]`. Also note from the review whether a skill was loaded.

- [ ] **Step 2: `claude`, spec gate, tools that do not exist**

`provider: "anthropic"`, `extraAllowedTools: ["mcp__nosuchserver__nosuchtool", "Bash(nosuchcommand:*)"]`. The review must not report the missing tools as an issue.

- [ ] **Step 3: `claude`, code gate, `Skill` allowed**

`provider: "anthropic"`, `extraAllowedTools: ["Skill"]`. Check that the verdict line is intact and the review follows the prompt's rules where a skill's format differs.

- [ ] **Step 4: `critic.instructions`, spec gate**

`provider: "anthropic"`, `instructions: "Begin your review with the line: INSTRUCTIONS-SEEN"`. The review file's first line must be `INSTRUCTIONS-SEEN` and its last a verdict.

- [ ] **Step 5: `agy`, spec gate then code gate, `critic.useTools`**

`provider: "google"`, `useTools: true`. Check in the review, and with `pgrep -f roborev` during the code run, whether a roborev skill started `roborev`.

- [ ] **Step 6: Apply the spec's fallback if needed**

If Step 5 stalls, times out or starts `roborev`: make `has("Skill")` false for `"installed"` in `criticPrompt`, so the skill sentence is no longer added there (and drop the test assertion `(a spec review)` for `"installed"`). Re-run the `agy` code gate; if it still starts a roborev skill, reduce the installed paragraph to `You may use the MCP tools installed on this machine, ...`. Update the README paragraph for `agy` and the spec's "`agy`: what the spike showed" section to say what was dropped and why, then `npm test`.

- [ ] **Step 7: Record and commit**

Remove `.peerloop.json`. In the README "Limits" section, add one bullet stating what was checked live for each CLI and on which date, in the style of the existing `agy` bullet.

```bash
git add README.md src test docs
git commit -m "docs: record the live checks of the Critic tools prompt"
```
