# Agy-only Critic and optional roborev code gate — design

Date: 2026-11-30. Status: awaiting approval.

## Intent

Two changes to the Critic side of peerloop:

1. **Agy is the Critic CLI.** The Gemini CLI no longer exists; Antigravity (`agy`) replaced it. peerloop still defaults to a `gemini` binary and only works today because of `critic.backend: "agy"`. Remove the `gemini` path.
2. **roborev can run the code gate.** With a config option on, the final code review is done by `roborev` instead of a direct `agy` call. It replaces the direct Critic at that gate; the two never run together.

## Goals

- peerloop works out of the box with `claude` and `agy` on `PATH`, with no `critic.backend` setting.
- `critic.withRoborev: true` makes `peerloop critic code` and the `code` phase of `peerloop run` use roborev (a general code review, not a spec/plan check), with the same exit codes, review file and guards as today. One difference in scope with `--base`, see Part 2.

## Non-goals

- roborev at the spec or plan gates (it reviews code, not documents).
- Running roborev and the direct Critic at the same gate.
- An environment variable or CLI flag for `withRoborev`.
- Installing or configuring roborev, its daemon, its git hooks or its agent hook.
- Rewriting the historical documents (`plan.md`, the 2026-11-29 spec and plan).

## Anti-goals

- The Builder's own model reviewing its own work: roborev's default agent on a machine may be `claude`, so peerloop always names the agent.
- A roborev runtime error being read as a review verdict, in either direction.
- A second fix loop: roborev's agent hook picking the gate review up as an open failed review while the Builder is already fixing from the review file.
- A review that silently misses part of the work: uncommitted fixes, or new untracked files.

## Approaches

For roborev at the code gate:

- **A. A roborev Critic adapter in the core (chosen).** Both `critic code` and `run` get it, the skill text does not change, and the option lives in peerloop's config. Chosen by the user's request for a config option.
- **B. Skill-only: the skill calls `roborev` itself.** Smaller, but `peerloop run` would not get it and the skill cannot read peerloop's config. Dropped.
- **C. roborev alongside the Critic as a second opinion.** First considered, then rejected by the user: one reviewer per gate.

For the Gemini CLI: keep it as a selectable legacy backend, or remove it. The user chose removal.

## Part 1 — agy only

- The Critic is always `agy --mode plan [--model <critic.model>] -p <prompt>`. Delete `geminiArgs` and the `gemini` branch of the vendor adapter.
- `agy -p` ignores stdin, so the stdin channel that existed for Gemini goes: the `stdin` field of `CriticInput`, the `stdin` option of `runCli` if nothing else uses it, and the orchestrator code that pipes the snapshot. The code snapshot is still written to `.peerloop/context/code-snapshot.md` and named in the prompt, as the agy path does today.
- The code prompt in `src/core/prompts.ts` stops saying the snapshot "is supplied with this message": it tells the Critic to read the snapshot file, and to end with `VERDICT: CHANGES_REQUIRED` if it cannot. The stdin comment at the top of that file goes, and `test/prompts.test.ts` follows.
- Binary check: the Critic needs `agy` on `PATH`. A missing one exits `2` naming `agy`.
- `critic.backend`: `auto` and `vendor-cli` now mean agy. `agy` stays an accepted value with the same meaning, so existing `.peerloop.json` files keep working (my call). `pi` stays rejected as today.
- Text: README (tagline, requirements, the "not yet verified against a running `gemini`" banner, the ai-sandbox note, the config table, the "It never commits" paragraph, Limits), `skills/peerloop/SKILL.md`, `package.json` (description, the `gemini-cli` keyword), `.claude-plugin/plugin.json`, `flake.nix`, the CLI help text. The read-only paragraph must only claim what is known about agy: plan mode left the working tree alone in one live run, and the working-tree guard is the actual check. Drop the Gemini-specific claims about leaving plan mode.
- Tests: the `gemini` stubs and argv assertions become `agy` ones; the stdin-pipe tests go.

## Part 2 — roborev at the code gate

**Config.** `critic.withRoborev`: boolean, default `false`, validated like the other keys (a non-boolean exits `2`). Named in camelCase to match the existing keys (my call; the user wrote `with_roborev`).

**When it applies.** Only the `code` phase, in both `peerloop critic code` and `peerloop run`. Spec and plan gates use agy regardless.

**Command.**

```
roborev review --local --wait --agent gemini
               --since <fork-point SHA>   # when --base was given
               --dirty                    # otherwise
```

- `--agent gemini` is roborev's own name for its Gemini agent, which drives the Antigravity CLI when no `gemini` binary exists (checked: `roborev doctor` v0.75.0 lists `gemini` as available with only `agy` on `PATH`, and the run below went through `agy`). It is passed for every accepted `critic.backend` value.
- `critic.model` is not passed: roborev refuses a model override with Antigravity. The README says the key is ignored at this gate.
- The review type is roborev's default, a general code review. It does not check the code against the spec and plan: roborev's goal review, which would, cannot be scoped and cannot run with `agy` (see "Checked in plan task 1"). The user accepted this on 2026-12-01.
- `--local` runs without roborev's daemon, in keeping with peerloop's no-daemon rule.
- With `--base`, peerloop already resolves the ref to the fork-point commit (`forkPoint` in `src/cli/main.ts`). That SHA is what roborev gets, through `--since` (commits after it, like git's `..`), never the raw ref: a ref cannot be read as an option, and the existing fork-point checks still apply.

**Scope with `--base`: committed work only.** peerloop's own snapshot with `--base` covers commits, uncommitted edits and untracked files. roborev's commit-range review covers commits only. So with roborev on and `--base` given, a working tree with uncommitted or untracked changes (outside the work directory and the commit message file) exits `2`, telling the Builder to commit first. Otherwise fixes made after a failed round would be invisible to the next one. The skill and README say that, in a committing workflow with roborev on, fixes are committed on the feature branch before the gate is re-run (my call).

**Scope without `--base`.** `--dirty` includes untracked files (checked below), so new modules and tests are reviewed in `peerloop run` and the non-committing workflow. roborev applies git's ordinary ignore rules, not peerloop's explicit excludes: with `manageGitExclude: false` and no ignore rule of the user's own, the work directory and `COMMIT_MSG` are part of the review. README, under Limits.

**Control flow.** The roborev pass does not go through the `CriticAdapter` text contract, because that contract cannot carry it safely: `parseVerdict` treats any earlier standalone `VERDICT:` line of the other kind as a conflict, a roborev review of this very repository quotes such lines, and the resulting `MALFORMED` would re-run the whole review with a reminder roborev never sees, then turn an approval into `CHANGES_REQUIRED`. Instead, `criticPass` branches when the phase is `code` and the option is on:

- no code snapshot, no `criticPrompt`, no `FORMAT_REMINDER` retry: one roborev call;
- the call returns the verdict and the review text as two values; `parseVerdict` is not involved;
- the working-tree and `HEAD` guard wraps the call exactly as it wraps the agy call.

Everything after that is shared and unchanged: the review file `.peerloop/reviews/code-round-<n>.md`, exit `0` / `10`, round counting, escalation.

**Reading the result** (from the run below). stdout is a progress line, then one line of JSON, then the same review rendered as Markdown:

```
Running gemini review (model: , reasoning: fast)...

{"schema_version":3,"summary":"...","verdict":"fail","findings":[...]}

...Markdown, including "**Agent assessment:** Fail"...
```

- The verdict is the `verdict` field of the JSON line: `pass` is `APPROVED`, `fail` is `CHANGES_REQUIRED`. `fail` was observed; `pass` is assumed and the plan confirms it.
- The exit code is not a verdict: the failed review exited `0`. Any non-zero exit is a runtime failure, reported as `runCli` already does (stderr, or the tail of stdout when stderr is empty; a child killed by a signal rejects as today). So `runCli` needs no change. If some roborev version does exit `1` for a failed review, peerloop reports a failure, never an approval.
- Exit `0` with no JSON line carrying `verdict` of `pass` or `fail`: runtime failure, exit `1`, with the tail of stdout.
- roborev logs to stderr on success too; it is ignored then.
- The review file gets the Markdown part.
- Which findings make a review fail is roborev's rule, not peerloop's "substantive issues only" prompt.

**Binaries.** Each command requires what it will start itself: `critic code` with the option on needs `roborev` (which finds `agy` on its own); `critic spec` and `critic plan` need `agy` only; `run` with the option on needs `claude`, `agy` and `roborev`. A missing one exits `2`.

**Unchanged.** The working-tree and `HEAD` guards, `timeoutSeconds`, the 10 MiB stdout cap, the "never commits" rules.

**Known side effects and limits** (README).

- roborev merges read permissions into agy's settings file in the home directory (`~/.gemini/antigravity-cli/settings.json` here). It is outside the repository, so the guard does not see it; in a sandbox with a read-only home the review may fail.
- The checked run took about four minutes at roborev's `fast` reasoning. At roborev's default it may pass the 600 s default of `timeoutSeconds`.

## Checked with one real run

`roborev review --dirty --local --wait --agent gemini --reasoning fast`, roborev v0.75.0, this repository, two untracked files and no tracked change:

1. `--local` and `--wait` combine; the command blocks and prints the review.
2. `--dirty` includes untracked files: both were reviewed.
3. The review failed and the exit code was `0`; the output format is the one above.
4. `--local` left roborev's database untouched (same job count before and after), so the agent hook has nothing to pick up and there is no job to close.
5. The working tree was unchanged afterwards.

## Checked in plan task 1 (roborev v0.75.0)

1. **`--type goal` cannot be used.** It is refused with `--since`, `--branch`, `--dirty`, `--sha` and with commit arguments ("goal review does not support ..."), and with none of them it fails with "goal review requires a tool-disabled schema agent (pi or claude-code)". So a goal review can neither be scoped nor run by `agy`. Part 2 uses the default review type instead (see the Decision Log).
2. The default review type accepts `--since=<fork-point SHA>` under `--local`: with one commit on the branch it announced "Reviewing 1 commits since <sha>", so the fork point itself is excluded.
3. A passing review prints `"verdict":"pass"` in the JSON line and `**Agent assessment:** Pass` in the Markdown, and exits `0` (default type, `--dirty`, a one-line comment change in a scratch repository).
4. A range of several commits gives one review: `--since=<fork point>` over the six commits of this branch announced "Reviewing 6 commits since <sha>" and printed a single JSON verdict line (`pass`, no findings), exit `0`. So reading the first verdict line cannot approve on one commit's pass while another fails.

## Decision Log

- 2026-12-01: `--type goal --spec --plan` is unusable (see above). The user chose the default review type over a goal review run by `claude-code` and over dropping the roborev gate. Cost: no spec/plan conformance check at the code gate when roborev runs it.

- Review of 2026-11-30 (pasted by the user), items 1 to 7: all accepted. Item 1 by taking the roborev pass out of the text-verdict path instead of sanitising its output; item 4 by relying on the exit code being non-zero only for runtime failures, which the real run supports.
- The same review asked whether `roborev` should be required for `critic spec` and `critic plan` when the option is on: no, see Binaries.

## Left to the builder

- How the roborev call is injected so tests can stub it, and how the spec, plan and fork point reach it.
- How the JSON line is located in stdout.
- Test layout: a stubbed `roborev` binary, as the existing CLI tests stub `agy`.

## Order

Part 1 first: it removes the stdin channel and the backend branch, which leaves Part 2 a smaller addition.
