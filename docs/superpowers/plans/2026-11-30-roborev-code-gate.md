# Agy-only Critic and Optional roborev Code Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `agy` the only direct Critic CLI, and let `critic.withRoborev: true` hand the code gate to `roborev`.

**Architecture:** Part 1 deletes the `gemini` path and the stdin channel that only it used. Part 2 adds one module, `src/core/adapters/roborev.ts`, and one branch in `criticPass`: when the phase is `code` and the option is on, a single roborev call returns a verdict and a review text as values, bypassing the snapshot, the Critic prompt, `parseVerdict` and the format retry. Review file, exit codes, rounds and guards stay shared.

**Tech Stack:** TypeScript (strict ESM, Node >= 22.19), `node:test`, no runtime dependencies. External CLIs: `claude`, `agy`, `roborev` (v0.75.0 checked).

**Spec:** `docs/superpowers/specs/2026-11-30-roborev-code-gate-design.md`

**Amended 2026-12-01 after Task 1:** roborev's goal review is unusable, so Tasks 3 and 4 use the default review type. `roborevArgs` takes only the fork point, `RoborevInput` carries no spec or plan path, and no `--type`, `--spec` or `--plan` is ever passed. Task 1's text below is kept as executed.

## Global Constraints

- `src/core/` and `src/cli/` keep zero runtime npm dependencies.
- No peerloop step runs `git commit`, `git push`, `git reset` or `git clean`. (The implementer commits this plan's own work; the product code never does.)
- No daemon: roborev is always called with `--local`.
- roborev is always called with `--agent gemini` (roborev's name for the agent that drives `agy`), never with `--model`.
- `critic.backend` keeps accepting `auto`, `vendor-cli`, `pi` and `agy`; `auto`, `vendor-cli` and `agy` all mean `agy`; `pi` stays rejected with exit `2`.
- Exit codes are unchanged: `0` approved, `10` changes required, `1` runtime failure, `2` usage/config/missing binary, `20` escalated, `130` interrupted.
- roborev's exit code is never a verdict. Non-zero is a runtime failure.
- Historical documents are not edited: `plan.md`, `docs/superpowers/specs/2026-11-29-*`, `docs/superpowers/plans/2026-11-29-*`.
- Tests are flat `test("...", ...)` cases with `node:test`, as in the existing files. Vendor CLIs are always stubbed; no test may reach a real `agy`, `claude` or `roborev`.
- Full check before every commit: `npm test && npm run check`.

## Review Focus

1. roborev's review text quotes a standalone `VERDICT: APPROVED` line while its verdict is `fail`: the gate must return changes required after exactly one roborev call. (Task 4)
2. roborev exits `0` but prints no JSON verdict line (progress line only, or an agent error as plain text): exit `1`, never approved. (Task 3)
3. The JSON line carries a `verdict` other than `pass` or `fail`, or none: exit `1`, naming the value. (Task 3)
4. `--base` with roborev on and an untracked or modified file in the tree: exit `2` before roborev starts, so a fix is never silently skipped. (Task 4)
5. The fork point reaches roborev as one `--since=<sha>` argument, and `--dirty` and `--since` are never sent together. (Task 3)

---

### Task 1: Confirm roborev's remaining behaviours

No product code. The spec lists three things still unconfirmed; this task settles them and writes the answers into the spec. Each roborev run takes several minutes: use a 15 minute timeout.

**Files:**
- Modify: `docs/superpowers/specs/2026-11-30-roborev-code-gate-design.md` (sections "Checked with one real run" and "Still to confirm")

**Interfaces:**
- Produces: the confirmed stdout format and verdict values that Task 3's parser and tests are written against.

- [ ] **Step 1: Branch and commit the documents**

```bash
git checkout -b feat/roborev-code-gate
git add docs/superpowers/specs/2026-11-30-roborev-code-gate-design.md docs/superpowers/plans/2026-11-30-roborev-code-gate.md
git commit -m "docs: design and plan for agy-only critic and roborev code gate"
```

- [ ] **Step 2: Goal review of a commit range**

Run, saving stdout, stderr and the exit code:

```bash
roborev review --local --wait --type goal \
  --spec=docs/superpowers/specs/2026-11-30-roborev-code-gate-design.md \
  --plan=docs/superpowers/plans/2026-11-30-roborev-code-gate.md \
  --agent gemini --reasoning fast --since="$(git merge-base master HEAD)"
```

Expected: exit `0`; stdout has one line that parses as JSON with a `verdict` field; the review covers the two committed documents and nothing from before the fork point. Also confirm `git status --short` is unchanged afterwards.

- [ ] **Step 3: Goal review of uncommitted work**

Create an untracked file `scratch-roborev-check.txt` containing one line, run the same command with `--dirty` in place of `--since=...`, then delete the file.

Expected: exit `0`, a JSON verdict line, and the review mentions `scratch-roborev-check.txt`.

- [ ] **Step 4: Observe a passing verdict**

In a fresh temporary git repository (one commit with a small correct source file, then an uncommitted one-word comment fix), run `roborev review --dirty --local --wait --agent gemini --reasoning fast`. Record the exact `verdict` value of the JSON line. If the review still fails, record that and what it objected to; do not loop more than twice.

- [ ] **Step 5: Record the results in the spec**

Move each confirmed item from "Still to confirm" to "Checked with one real run", with the command and what was seen. Leave unconfirmed items where they are, saying what was tried.

**Stop conditions.** Stop and ask the human before going on if: `--type goal` is refused with `--dirty` or `--since`; `--since` does not cover exactly the commits after the fork point; the JSON line is absent; a passing review was seen and its value is not `pass`. If no passing review could be produced, continue: Task 3's parser rejects any value other than `pass` and `fail`, so a wrong guess fails loudly and never approves.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/specs/2026-11-30-roborev-code-gate-design.md
git commit -m "docs: record roborev goal-review checks"
```

---

### Task 2: Agy is the only Critic CLI

**Files:**
- Modify: `src/core/adapters/vendor-cli.ts`, `src/core/adapters/detect.ts`, `src/core/types.ts`, `src/core/orchestrator.ts`, `src/core/prompts.ts`, `src/core/config.ts` (comment only), `src/cli/main.ts`
- Modify: `README.md`, `skills/peerloop/SKILL.md`, `package.json`, `.claude-plugin/plugin.json`, `flake.nix`
- Test: `test/adapters.test.ts`, `test/cli.test.ts`, `test/prompts.test.ts`, `test/orchestrator.test.ts`

**Interfaces:**
- Produces:
  - `agyArgs(prompt: string, model: string): string[]` — unchanged.
  - `runCli(cmd, args, o: { cwd: string; timeoutMs: number; signal?: AbortSignal }): Promise<string>` — the `stdin` option is gone; the child's stdin is always `"ignore"`.
  - `CriticInput` without the `stdin` field.
  - `requireVendorClis(config: Config, need: ("claude" | "agy")[], env?): void` — `pi` is rejected for the Critic when `need` includes `"agy"`.
  - `geminiArgs` no longer exists.

- [ ] **Step 1: Update the tests first**

`test/adapters.test.ts`:
- Delete the two `gemini argv` tests. Point the prompt-is-last-argument and byte-limit tests at `agyArgs`.
- Delete any `runCli` test that only exercises the `stdin` option.
- `requireVendorClis` tests use `"agy"` where they used `"gemini"`: missing both names `claude` and `agy` in the message (`/claude.*agy/`); `["agy"]` alone passes with only `agy` on `PATH`; `critic.backend: "pi"` with `["agy"]` fails with `/not available yet/`.
- Replace the "wants agy instead of gemini" test with: for each of `auto`, `vendor-cli` and `agy` as `critic.backend`, `requireVendorClis(config, ["agy"], { PATH: <dir with only agy> })` does not throw, and with a `PATH` holding only a `gemini` stub it fails with exit `2` matching `/agy/`.

`test/cli.test.ts`:
- `stubs()` creates `claude` and `agy` stubs (parameter renamed `agy`). Every `stubBin(..., "gemini", ...)` becomes `"agy"`.
- The argv test asserts `--mode` and `plan` on consecutive lines of the recorded argv, and no `--approval-mode=plan`.
- Delete "critic code pipes the snapshot ... on stdin". Keep the agy test, renamed "critic code names the snapshot file in the prompt and sends no stdin". Its `.peerloop.json` becomes `{ "critic": { "model": "m" } }` (no `backend`), so the existing argv assertion `/^--mode\nplan\n--model\nm\n-p\n/` still holds and proves the model is passed with the default backend.
- The `--base` tests cannot read the snapshot from the stub's stdin any more: assert on `.peerloop/context/code-snapshot.md` in the repo (`/^\+COMMITTED-EDIT$/m`), and that the file is absent where the old test asserted no stdin file.
- "run with gemini missing exits 2 and names it" becomes agy.

`test/prompts.test.ts`: the code-prompt test asserts the prompt contains "Read that file first" and the snapshot path, and does not contain "supplied with this message".

`test/orchestrator.test.ts`: delete the two stdin-only tests, "criticPass sends the code snapshot as stdin on the first call and the retry" and the `spec`/`plan` loop "criticPass sends no stdin for the ${phase} phase". Fold their one surviving check into "criticPass writes a snapshot for the code phase": append `tracked edit\n` to `README.md` before the pass and assert the snapshot file matches `/tracked edit/`.

- [ ] **Step 2: Run the tests to see them fail**

Run: `npm test`
Expected: failures in the four edited files (missing `agy` stub handling, old prompt wording, `geminiArgs` import).

- [ ] **Step 3: Implement**

- `vendor-cli.ts`: delete `geminiArgs`; the critic adapter always runs `runCli("agy", agyArgs(prompt, config.critic.model), { cwd, signal, timeoutMs })`; remove the `stdin` option and the stdin write from `runCli`.
- `types.ts`: remove `stdin` from `CriticInput`.
- `orchestrator.ts`: remove the `stdin` read and the comment about Gemini; drop the now unused `readFile` use in `criticPass` (it is still used in `runPipeline`).
- `detect.ts`: signature above; no `gemini` to `agy` mapping left.
- `main.ts`: `run` requires `["claude", "agy"]`, `critic` requires `["agy"]`. Help line becomes: `backends: auto, vendor-cli, pi (critic.backend also accepts agy; the Critic always runs agy)`.
- `prompts.ts`: delete the header comment line about stdin. The code subject's second sentence becomes exactly:

```
The changes are in a code snapshot (branch, status, diff and untracked files) in the file `${i.snapshotPath}`. Read that file first. If you cannot read it, say so and end with `VERDICT: CHANGES_REQUIRED`. Read any repository file you need for context.
```

- `config.ts`: the comment on the `agy` backend value says it is kept for existing config files and means the same as `auto`.

- [ ] **Step 4: Run the tests**

Run: `npm test && npm run check`
Expected: all pass, no type errors.

- [ ] **Step 5: Update the text**

- `package.json` description: "Adversarial Spec -> Plan -> Code generator-critic loops between Claude and Antigravity, stopping before git commit." Keyword `gemini-cli` becomes `antigravity`.
- `.claude-plugin/plugin.json` description: "Automated spec, plan and code review loops with the Antigravity CLI, stopping cleanly at COMMIT_MSG."
- `flake.nix` description: "Generator-critic loops between Claude and Antigravity, stopping before git commit".
- `skills/peerloop/SKILL.md`: the description says "(Antigravity)"; the requirements sentence says the Critic's CLI is `agy`, with no mention of `gemini` or of setting `critic.backend`.
- `README.md`:
  - Tagline and intro: Antigravity (`agy`) is the Critic.
  - Delete the "Not yet verified against a running `gemini`" banner.
  - Requirements: `claude` and `agy` on `PATH` (`critic` alone needs only `agy`).
  - ai-sandbox note: the jail must provide `node`, `claude` and `agy`; drop the `critic.backend` advice.
  - `run` description: headless `claude` and `agy`.
  - Config table: `critic.model` is passed to `agy --model`; `critic.backend` row says `auto`, `vendor-cli` and `agy` all run `agy --mode plan [--model <m>] -p <prompt>`, and `agy` is kept for existing config files.
  - The paragraph after the table about accepted backend values: same facts, no "instead of gemini".
  - "It never commits": the Critic runs in agy's plan mode and is told not to leave it, run shell commands or edit files; plan mode is not a hard sandbox; it left the tree alone in one live run; the working-tree and `HEAD` guard is the actual check. Remove the Gemini-specific sentences about approving its own exit from plan mode and YOLO mode. Keep the rest of the paragraph (what the guard sees and does not see).
  - Limits: the agy bullet keeps the one-live-run and snapshot-file facts, without contrasting with Gemini.

Check: `grep -rni gemini README.md skills src package.json .claude-plugin flake.nix` prints nothing.

- [ ] **Step 6: Commit**

```bash
git add -A src test README.md skills package.json .claude-plugin flake.nix
git commit -m "feat(critic)!: agy is the only Critic CLI, drop gemini and the stdin channel"
```

---

### Task 3: `critic.withRoborev` and the roborev module

**Files:**
- Create: `src/core/adapters/roborev.ts`
- Modify: `src/core/types.ts`, `src/core/config.ts`
- Test: `test/roborev.test.ts` (create), `test/config.test.ts`

**Interfaces:**
- Consumes: `runCli` and `PeerloopError` from Task 2's state of the code.
- Produces, in `types.ts`:

```ts
// in Config.critic
withRoborev: boolean;

export interface RoborevInput {
  since?: string; // fork-point commit SHA; absent means review uncommitted work
  cwd: string;
  signal?: AbortSignal;
}
export type RoborevReview = (input: RoborevInput) => Promise<{ verdict: Verdict; review: string }>;
```

- Produces, in `roborev.ts`:

```ts
export function roborevArgs(since?: string): string[];
export function parseRoborev(stdout: string): { verdict: Verdict; review: string };
export function createRoborevReview(config: Config): RoborevReview;
```

- [ ] **Step 1: Write the failing tests**

`test/config.test.ts`:
- default: `loadConfig(setup(t)).critic.withRoborev === false`.
- `{ critic: { withRoborev: true } }` in the project file gives `true`.
- `{ critic: { withRoborev: "yes" } }` throws exit `2` matching `/critic\.withRoborev/`.

`test/roborev.test.ts`:

```ts
const JSON_PASS = '{"schema_version":3,"summary":"s","verdict":"pass","findings":[]}';
const JSON_FAIL = '{"schema_version":3,"summary":"s","verdict":"fail","findings":[]}';
const out = (json: string, md = "## Review\n\nbody\n") => `Running gemini review (model: , reasoning: fast)...\n\n${json}\n\n${md}`;
const fails1 = (re: RegExp) => (e: unknown) => e instanceof PeerloopError && e.exitCode === 1 && re.test(e.message);
```

- `roborevArgs` uncommitted: `deepEqual(roborevArgs(), ["review", "--local", "--wait", "--agent", "gemini", "--dirty"])`.
- Review Focus 5: `roborevArgs("abc123")` is the same list ending in `"--since=abc123"` with no `"--dirty"`.
- Neither form contains `"--model"`, `"--type"`, or anything starting with `--spec` or `--plan`.
- `parseRoborev(out(JSON_PASS))` gives `{ verdict: "APPROVED", review: "## Review\n\nbody" }` (the Markdown after the JSON line, trimmed).
- `parseRoborev(out(JSON_FAIL)).verdict === "CHANGES_REQUIRED"`.
- A Markdown part that itself contains a line `{"verdict":"pass"}` after a real `fail` line: verdict is `CHANGES_REQUIRED` (the first JSON verdict line wins).
- Empty Markdown part: `review` is the whole stdout, trimmed.
- Review Focus 2: `parseRoborev("Running gemini review...\n\nagent error: quota\n")` throws `fails1(/no verdict/)`, and the message contains `quota`.
- Review Focus 3: `out('{"schema_version":3,"verdict":"error","findings":[]}')` throws `fails1(/error/)`; `out('{"schema_version":3,"findings":[]}')` throws `fails1(/no verdict/)`.

- [ ] **Step 2: Run to see them fail**

Run: `node --test test/roborev.test.ts test/config.test.ts`
Expected: FAIL, module `roborev.ts` not found and `withRoborev` undefined.

- [ ] **Step 3: Implement**

- `config.ts`: `withRoborev: false` in `DEFAULT_CONFIG.critic`; `check(typeof c.critic?.withRoborev === "boolean", "critic.withRoborev", "a boolean")`. No environment variable, no flag.
- `roborevArgs`: the exact list from the tests. `=` joins option and value so a path can never be read as an option.
- `parseRoborev`: scan lines in order; the first line that starts with `{`, parses as a JSON object and has an own `verdict` key decides. `"pass"` is `APPROVED`, `"fail"` is `CHANGES_REQUIRED`; any other value throws `PeerloopError("roborev returned an unknown verdict: <value>", 1)`. No such line throws `PeerloopError("roborev printed no verdict: <last 4096 characters of stdout, trimmed>", 1)`. `review` is the text after that line, trimmed, or the whole stdout trimmed when that is empty.
- `createRoborevReview(config)`: returns `async (i) => parseRoborev(await runCli("roborev", roborevArgs(i.since), { cwd: i.cwd, signal: i.signal, timeoutMs: config.timeoutSeconds * 1000 }))`. `runCli` already turns a non-zero exit into exit `1` with stderr, and a missing binary into exit `2`.

- [ ] **Step 4: Run the tests**

Run: `npm test && npm run check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/adapters/roborev.ts src/core/types.ts src/core/config.ts test/roborev.test.ts test/config.test.ts
git commit -m "feat(critic): critic.withRoborev option and roborev review module"
```

---

### Task 4: Route the code gate through roborev

**Files:**
- Modify: `src/core/orchestrator.ts`, `src/core/git-snapshot.ts`, `src/core/adapters/detect.ts`, `src/cli/main.ts`
- Modify: `README.md`, `skills/peerloop/SKILL.md`
- Test: `test/orchestrator.test.ts`, `test/adapters.test.ts`, `test/cli.test.ts`, `test/helpers.ts`

**Interfaces:**
- Consumes: `RoborevReview`, `RoborevInput`, `createRoborevReview(config)` from Task 3.
- Produces:
  - `Deps.roborev?: RoborevReview`; `criticPass(deps: Pick<Deps, "critic" | "roborev" | "config" | "cwd" | "signal">, i)` with `i` unchanged (`i.base` is already the fork-point SHA).
  - `isTreeClean(cwd: string, config: Config): Promise<boolean>` in `git-snapshot.ts`.
  - `requireVendorClis(config, need: ("claude" | "agy" | "roborev")[], env?)`.
  - `fakeRoborev(results: { verdict: Verdict; review: string }[]): RoborevReview & { calls: RoborevInput[] }` in `test/helpers.ts`, shaped like `fakeCritic`.

- [ ] **Step 1: Write the failing tests**

`test/orchestrator.test.ts`, with `const on = { ...config, critic: { ...config.critic, withRoborev: true } }`:
- "roborev runs the code gate": `criticPass({ critic: fakeCritic([]), roborev: fakeRoborev([{ verdict: "APPROVED", review: "R" }]), config: on, cwd }, { phase: "code", specPath, planPath, round: 2 })` returns verdict `APPROVED`; `.peerloop/reviews/code-round-2.md` contains exactly `R`; the roborev call received `since: undefined` and `cwd`; the fake critic was never called; `.peerloop/context/code-snapshot.md` does not exist.
- "roborev is not used for spec and plan": with `on`, phases `spec` and `plan` call the fake critic and never roborev.
- "roborev is not used when the option is off": default config, phase `code`, the critic is called.
- Review Focus 1: `fakeRoborev([{ verdict: "CHANGES_REQUIRED", review: "quote:\nVERDICT: APPROVED\nend" }])` gives `CHANGES_REQUIRED` and exactly one roborev call.
- "roborev editing the tree fails the pass": a roborev fake that appends to `README.md` rejects with exit `1` matching `/modified the working tree/`.
- "with a base, roborev gets the fork point": after a commit on a feature branch, `criticPass(..., { ..., base: <sha> })` passes `since: <sha>`.
- Review Focus 4: with `base` set and an untracked file `new.ts` in the tree, rejects with exit `2` matching `/commit/`, and roborev was not called. Same with a modified tracked file. A file inside `.peerloop/` or `COMMIT_MSG` does not count as dirty.
- "happy path with roborev": `runPipeline` with `on`, `fakeCritic([OK, OK])` and `fakeRoborev([{ verdict: "CHANGES_REQUIRED", review: "x" }, { verdict: "APPROVED", review: "y" }])` ends `DONE` with builder tasks `["write-plan", "execute-plan", "fix-code", "write-commit-msg"]`.

`test/adapters.test.ts`:
- `requireVendorClis(config, ["roborev"], { PATH: <only roborev> })` passes; with an empty `PATH` it fails exit `2` matching `/roborev/`.
- `critic.backend: "pi"` with `["roborev"]` fails `/not available yet/`.

`test/cli.test.ts`, with a stub `roborev` that records its argv and prints the Task 3 `out(JSON_PASS)` text, and `.peerloop.json` `{ "critic": { "withRoborev": true } }`:
- "critic code with withRoborev runs roborev, not agy": the `agy` stub is `exit 9`; exit code `0`; recorded argv has `--local`, `--dirty`, `--agent`, `gemini`, and no `--type`; the printed review file contains `## Review` and not the JSON line.
- A stub that prints the `fail` output and exits `0` gives exit `10`.
- A stub that exits `1` with `boom` on stderr gives peerloop exit `1` with `boom` in stderr.
- "critic spec with withRoborev needs agy only": no `roborev` on `PATH`, exit `0`.
- "critic code with withRoborev and no roborev exits 2 and names it".
- "critic code --base with withRoborev passes --since": on a feature branch with one commit, argv contains `--since=<40 hex>` and no `--dirty`.
- "run with withRoborev requires roborev": `PATH` with `claude` and `agy` only, exit `2` matching `/roborev/`.

- [ ] **Step 2: Run to see them fail**

Run: `npm test`
Expected: the new tests fail (`roborev` not in `Deps`, `isTreeClean` missing).

- [ ] **Step 3: Implement**

- `git-snapshot.ts`: `isTreeClean` runs `git --no-optional-locks status --porcelain=v1 -- :/ :(exclude)<workDir> :(exclude)<commitMsgFile>` (the same path list as `buildSnapshot`; share it) and returns whether the output is empty.
- `orchestrator.ts`, in `criticPass`, before the snapshot is written: if `i.phase === "code" && config.critic.withRoborev`:
  1. `deps.roborev` undefined is a programming error: throw a plain `Error`.
  2. If `i.base !== undefined` and the tree is not clean: `PeerloopError("critic.withRoborev with --base reviews committed work only: commit your changes on the feature branch, then re-run", 2)`.
  3. Take the tree fingerprint, call `roborev({ since: i.base, cwd, signal })`, compare the fingerprint, and throw the existing "critic modified the working tree" error on a difference. Share the guard with the agy path rather than copying it.
  4. Write `review` to the review file and return `{ verdict, reviewMarkdown: review, reviewFilePath, durationMs }`, through the same code that writes the agy review.
  No snapshot, no `criticPrompt`, no `parseVerdict`, no `FORMAT_REMINDER` retry on this path.
- `detect.ts`: widen `need`; the Critic `pi` rejection applies when `need` includes `"agy"` or `"roborev"`.
- `main.ts`:
  - `run`: `requireVendorClis(config, ["claude", "agy", ...(config.critic.withRoborev ? ["roborev" as const] : [])])`; pass `roborev: createRoborevReview(config)` in the deps.
  - `critic`: move the `requireVendorClis` call after the phase has been validated; `need` is `["roborev"]` when the phase is `code` and the option is on, otherwise `["agy"]`. Pass `roborev: createRoborevReview(config)`.

- [ ] **Step 4: Run the tests**

Run: `npm test && npm run check && npm run build`
Expected: all pass.

- [ ] **Step 5: Document**

`README.md`:
- Config table row: `critic.withRoborev` | `false` | (no variable) | Boolean. The code gate is run by `roborev review --local --wait --agent gemini` instead of `agy`. Needs `roborev` on `PATH`.
- A section "Code gate with roborev" stating: what it replaces (the code gate only; spec and plan gates still use `agy`); that it is roborev's general code review and does not check the code against the spec and plan; the command for both scopes; `critic.model` is ignored at this gate; with `--base` only committed work is reviewed, a dirty tree exits `2`, so fixes must be committed before re-running; without `--base`, uncommitted and untracked files are reviewed under git's ordinary ignore rules, so with `manageGitExclude: false` the work directory and `COMMIT_MSG` are included unless ignored otherwise; which findings fail a review is roborev's rule; nothing is stored in roborev's database, so its agent hook is not involved.
- Requirements and exit-code table: `roborev` among the binaries whose absence exits `2`.
- Limits: roborev merges read permissions into agy's settings file in the home directory (`~/.gemini/antigravity-cli/settings.json`), outside the guard, and may fail with a read-only home; a review took about four minutes at roborev's `fast` reasoning in one run, so raise `timeoutSeconds` (default 600) if reviews time out.

`skills/peerloop/SKILL.md`, in the gate loop: one sentence. "If the project sets `critic.withRoborev`, the `code` gate with `--base` reviews commits only: commit your fixes on the feature branch before re-running it (exit `2` tells you when you forgot)."

- [ ] **Step 6: Real run, before committing**

The uncommitted Task 4 changes are the material. Create an untracked `.peerloop.json` containing `{ "critic": { "withRoborev": true } }`, then:

```bash
SPEC=docs/superpowers/specs/2026-11-30-roborev-code-gate-design.md
PLAN=docs/superpowers/plans/2026-11-30-roborev-code-gate.md
node bin/peerloop.mjs critic code --spec $SPEC --plan $PLAN --base master; echo "exit=$?"
node bin/peerloop.mjs critic code --spec $SPEC --plan $PLAN; echo "exit=$?"
```

Expected: the first exits `2` with the "commit your changes" message and starts no review. The second takes several minutes and exits `0` or `10`, printing a review path under `.peerloop/reviews/` whose file holds Markdown and no JSON line. Delete `.peerloop.json`. Report both exit codes and the review path; acting on the findings is the code gate's job, not this step's.

- [ ] **Step 7: Commit**

```bash
git add -A src test README.md skills
git commit -m "feat(critic): run the code gate with roborev when critic.withRoborev is set"
```
