# peerloop core + CLI + vendor backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `peerloop run|critic|status|clean` driving headless `claude` (Builder) and `gemini` (Critic) through the spec, plan and code gates, plus the Claude Code plugin manifest and skill.

**Architecture:** A zero-dependency TypeScript core (`src/core/`) holds a pure verdict parser, config loader, prompt builders, a read-only git snapshotter, an atomic state store and an orchestrator that talks to two small adapter interfaces. `src/core/adapters/vendor-cli.ts` implements those by spawning the vendor CLIs with argument arrays. `src/cli/main.ts` parses arguments and maps outcomes to exit codes. Source runs directly under Node's type stripping and also compiles to `dist/` with `tsc`.

**Tech Stack:** Node >= 22.19, TypeScript (type-only syntax), `node:test`, `node:util.parseArgs`, `node:child_process`. No runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-11-29-peerloop-core-cli-design.md` (takes precedence) and `plan.md` at the repo root (applies where the design is silent). Read both.

## Global Constraints

- Node `>=22.19.0`. Runtime dependencies: none. Dev dependencies: `typescript`, `@types/node` only.
- Type-only TypeScript: no enums, no parameter properties, no namespaces. Relative imports use `.ts` extensions.
- Every child process: `spawn`/`execFile` with an argument array, `shell: false`, `stdin` ignored.
- All transient files under `<cwd>/.peerloop/`. No daemons, no network.
- Paths (`specPath`, `planPath`, `outPath`, `commitMsgFile`, `workDir`, review and snapshot paths) are kept relative as given, and every filesystem operation resolves them against the `cwd` argument with `path.resolve(cwd, p)`, never against `process.cwd()`. Tests run in-process with `cwd` pointing at a temp repo, so a missed resolve writes into this repository. This applies to test fakes too.
- Tests: `node:test`, one `test()` per scenario, offline. Never call a real `claude` or `gemini`.
- No automated step may run `git commit`, `git push`, `git reset`, `git clean`. Tests may commit inside their own temporary repos.
- Exit codes: `0` ok/approved, `1` runtime failure, `2` usage/missing file/missing binary/not a git repo, `10` changes required (`critic`), `20` escalated, `130` interrupted.
- Work on a branch `feat/core-cli`, not `master`.
- Out of scope: anything Pi (`pi-cli.ts`, `extensions/`), `commands/`, npm publishing.

## Decisions this plan makes beyond the design

- No `src/cli/format.ts`; logging is one function in `main.ts`.
- Adapters are thinner than `plan.md` §4.4: they take a ready prompt and return raw output. Snapshotting, guarding, verdict parsing, retry and review-file writing live once in `criticPass`, shared by `run` and `critic`.
- `peerloop clean` removes `.peerloop/reviews` and `.peerloop/context`. `--all` removes the whole work dir and `COMMIT_MSG`. It never deletes the spec or plan, despite `plan.md` §5.1's wording.
- After `plan-gen` the plan file must exist, and after `commit-msg` `COMMIT_MSG` must exist and be non-empty; otherwise the run fails with exit `1`.

## Review Focus

1. **Run from a git worktree or a subdirectory of the repo:** exclude handling and the snapshot must work, not throw `ENOTDIR`. Test in Task 3.
2. **Untracked binary or oversized files** (an image, an un-ignored `node_modules`): the snapshot lists them with a notice and does not crash or embed binary bytes. Test in Task 3.
3. **Empty, whitespace-only or CRLF critic output:** `MALFORMED` (or a correct verdict for CRLF), never an exception or approval. Test in Task 1.
4. **Corrupt or hand-edited `state.json`:** `status` and `--resume` exit `2` with a readable message, not a stack trace. Test in Task 4 and Task 7.
5. **Spec paths with spaces or without a `.md` extension:** the derived plan path is sensible and the path survives into argv intact. Test in Task 2.

---

### Task 1: Scaffold, types, verdict parser

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `.gitignore`, `src/core/types.ts`, `src/core/verdict.ts`
- Test: `test/verdict.test.ts`

**Interfaces:**
- Produces, in `src/core/types.ts`:

```ts
export type Phase = "spec" | "plan-gen" | "plan" | "exec" | "code" | "commit-msg";
export const PHASES: readonly Phase[]; // in the order above
export type Gate = "spec" | "plan" | "code";
export type Verdict = "APPROVED" | "CHANGES_REQUIRED";
export type ParsedVerdict = { status: Verdict } | { status: "MALFORMED"; rawLastLine: string };
export type Status = "RUNNING" | "ESCALATED" | "FAILED" | "INTERRUPTED" | "DONE";
export type BuilderTask = "fix-spec" | "write-plan" | "fix-plan" | "execute-plan" | "fix-code" | "write-commit-msg";

export interface Config {
  backend: "auto" | "vendor-cli" | "pi";
  maxRounds: number;
  timeoutSeconds: number;
  manageGitExclude: boolean;
  paths: { planSuffix: string; workDir: string; commitMsgFile: string };
  builder: { backend: string; provider: string; model: string; timeoutSeconds: number; extraAllowedTools: string[] };
  critic: { backend: string; provider: string; model: string; maxSnapshotFileBytes: number };
}
export interface State {
  specPath: string; planPath: string; phase: Phase; round: number; status: Status; lastReviewPath?: string;
}
export interface CriticInput { phase: Gate; prompt: string; round: number; cwd: string; signal?: AbortSignal }
export interface CriticAdapter { review(input: CriticInput): Promise<string> } // resolves to raw stdout
export interface BuilderInput { task: BuilderTask; prompt: string; cwd: string; signal?: AbortSignal }
export interface BuilderAdapter { run(input: BuilderInput): Promise<void> }
export interface CriticResult { verdict: Verdict; reviewMarkdown: string; reviewFilePath: string; durationMs: number }

export class PeerloopError extends Error { exitCode: number; constructor(message: string, exitCode: number) }
```

- Produces, in `src/core/verdict.ts`: `parseVerdict(output: string): ParsedVerdict`

- [ ] **Step 1: Scaffold**

`package.json`: as `plan.md` §7 with these changes: no `pi`, `peerDependencies`, `peerDependenciesMeta`; `files` is `["bin/", "dist/", "skills/", ".claude-plugin/"]`; drop the `pi-package` keyword; `devDependencies` only `typescript` `^5.8.0` and `@types/node` `^22.19.0`; scripts:

```json
{
  "build": "tsc -p tsconfig.build.json",
  "check": "tsc --noEmit",
  "test": "node --test",
  "prepack": "npm run build"
}
```

`tsconfig.json`: `target` `es2023`, `module` and `moduleResolution` `nodenext`, `strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `rewriteRelativeImportExtensions`, `noEmit`, `skipLibCheck`, `types: ["node"]`, `include: ["src", "test"]`.

`tsconfig.build.json`: extends `./tsconfig.json`; `noEmit: false`, `rootDir: "src"`, `outDir: "dist"`, `include: ["src"]`.

`.gitignore`: `node_modules/`, `dist/`, `.peerloop/`, `COMMIT_MSG`, `result`.

Run `npm install` and commit `package-lock.json`.

- [ ] **Step 2: Write `src/core/types.ts`** exactly as the Interfaces block. `PeerloopError` declares `exitCode` as a plain field (no parameter property).

- [ ] **Step 3: Write the failing tests** in `test/verdict.test.ts`

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVerdict } from "../src/core/verdict.ts";

const cases: [string, string, string][] = [
  ["approves an exact trailing verdict", "Looks fine.\nVERDICT: APPROVED", "APPROVED"],
  ["approves with trailing newlines", "ok\nVERDICT: APPROVED\n\n\n", "APPROVED"],
  ["approves through ANSI colour codes", "ok\n\x1b[32mVERDICT: APPROVED\x1b[0m\n", "APPROVED"],
  ["approves with CRLF line endings", "ok\r\nVERDICT: APPROVED\r\n", "APPROVED"],
  ["reports changes required", "bug\nVERDICT: CHANGES_REQUIRED\n", "CHANGES_REQUIRED"],
  ["rejects a missing verdict", "all good, ship it", "MALFORMED"],
  ["rejects a verdict followed by caveats", "VERDICT: APPROVED\nbut fix the tests first", "MALFORMED"],
  ["rejects a mid-sentence verdict", "I would say VERDICT: APPROVED", "MALFORMED"],
  ["rejects conflicting verdict lines", "VERDICT: CHANGES_REQUIRED\nmore\nVERDICT: APPROVED", "MALFORMED"],
  ["rejects empty output", "", "MALFORMED"],
  ["rejects whitespace-only output", " \n\t\n", "MALFORMED"],
  ["rejects an unknown token", "VERDICT: MAYBE", "MALFORMED"],
];
for (const [name, input, status] of cases) {
  test(name, () => assert.equal(parseVerdict(input).status, status));
}
test("accepts a repeated identical verdict", () =>
  assert.equal(parseVerdict("VERDICT: APPROVED\nagain\nVERDICT: APPROVED").status, "APPROVED"));
test("returns the raw last line when malformed", () =>
  assert.deepEqual(parseVerdict("a\nnot a verdict\n"), { status: "MALFORMED", rawLastLine: "not a verdict" }));
```

- [ ] **Step 4: Run** `npm test`. Expected: FAIL, cannot find `verdict.ts`.

- [ ] **Step 5: Implement `parseVerdict`** in `src/core/verdict.ts`. Strip ANSI escape sequences, split on `\r?\n`, trim each line's trailing whitespace. The last non-empty line must match `/^VERDICT:\s*(APPROVED|CHANGES_REQUIRED)\s*$/`. Any earlier line matching the same pattern with the other verdict makes it `MALFORMED`. `rawLastLine` is the last non-empty line, or `""`.

- [ ] **Step 6: Run** `npm test && npm run check && npm run build`. Expected: all pass, and the test summary counts the 14 verdict tests (this confirms `node --test` discovers `test/*.test.ts` on its own; if it reports 0 tests, set the script to `node --test "test/*.test.ts"`); `dist/core/verdict.js` exists and contains `./types.js`-style imports where it imports anything.

- [ ] **Step 7: Commit** `chore: scaffold package; feat: verdict parser`.

---

### Task 2: Config loader

**Files:**
- Create: `src/core/config.ts`
- Test: `test/config.test.ts`

**Interfaces:**
- Consumes: `Config`, `PeerloopError` from `types.ts`.
- Produces:

```ts
export const DEFAULT_CONFIG: Config;
export interface ConfigSources {
  cwd: string;
  home: string;                                   // user home directory
  env: Record<string, string | undefined>;
  flags: { backend?: string; maxRounds?: string }; // raw CLI strings
}
export function loadConfig(src: ConfigSources): Config;
export function planPathFor(specPath: string, config: Config): string;
```

- [ ] **Step 1: Write the failing tests.** Each scenario its own `test()`, using a temp dir for `cwd` and `home`:

  - `defaults when nothing is set`: equals `DEFAULT_CONFIG`; `maxRounds === 4`, `timeoutSeconds === 600`, `builder.timeoutSeconds === 3600`, `builder.extraAllowedTools` is `[]`, `critic.maxSnapshotFileBytes === 65536`, `paths` is `{ planSuffix: "-plan.md", workDir: ".peerloop", commitMsgFile: "COMMIT_MSG" }`, `backend === "auto"`, `manageGitExclude === true`.
  - `global config overrides defaults`: `<home>/.config/peerloop/config.json` `{"maxRounds":6}` gives `6`.
  - `project config overrides global`: `<cwd>/.peerloop.json` `{"maxRounds":2}` gives `2`.
  - `nested keys merge instead of replacing`: project `{"critic":{"model":"pro"}}` keeps `critic.maxSnapshotFileBytes === 65536`.
  - `env overrides files`: `PEERLOOP_MAX_ROUNDS=7` gives `7`; also assert `PEERLOOP_BACKEND`, `PEERLOOP_TIMEOUT_SECONDS`, `PEERLOOP_BUILDER_TIMEOUT_SECONDS`, `PEERLOOP_BUILDER_MODEL`, `PEERLOOP_CRITIC_MODEL` each land on their key.
  - `flags override env`: flag `maxRounds: "3"` with env `7` gives `3`.
  - `invalid JSON exits 2`: `assert.throws(..., (e) => e.exitCode === 2)` and the message names the file.
  - `non-positive or non-integer maxRounds exits 2`: for `"0"`, `"-1"`, `"abc"`, `"1.5"`.
  - `unknown backend exits 2`: flag `backend: "foo"`.
  - `invalid values in a config file exit 2`: project file `{"maxRounds":0}`, `{"backend":"foo"}`, and `{"builder":{"extraAllowedTools":"x"}}` each throw `exitCode === 2`.
  - `planPathFor replaces the .md extension`: `"docs/x.md"` gives `"docs/x-plan.md"`.
  - `planPathFor keeps spaces`: `"my docs/a spec.md"` gives `"my docs/a spec-plan.md"`.
  - `planPathFor appends when there is no .md extension`: `"SPEC"` gives `"SPEC-plan.md"`.

- [ ] **Step 2: Run** `npm test`. Expected: FAIL, cannot find `config.ts`.

- [ ] **Step 3: Implement.** Layer order, lowest first: `DEFAULT_CONFIG`, `<home>/.config/peerloop/config.json`, `<cwd>/.peerloop.json`, env, flags. Missing files are skipped. Plain objects merge recursively; arrays and scalars replace. Validate the final merged object, whatever layer a value came from: `maxRounds`, `timeoutSeconds`, `builder.timeoutSeconds` and `critic.maxSnapshotFileBytes` are positive integers; `backend` is one of the three values; `builder.extraAllowedTools` is an array of strings; the three `paths` values are non-empty strings. Return a fresh object, never `DEFAULT_CONFIG` itself.

- [ ] **Step 4: Run** `npm test && npm run check`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: layered config loader`.

---

### Task 3: Git snapshot, fingerprint, local exclude

**Files:**
- Create: `src/core/git-snapshot.ts`, `test/helpers.ts`
- Test: `test/git-snapshot.test.ts`

**Interfaces:**
- Consumes: `Config`, `PeerloopError`, `DEFAULT_CONFIG`.
- Produces, in `src/core/git-snapshot.ts`:

```ts
export function git(cwd: string, args: string[]): Promise<string>;   // stdout; rejects on non-zero exit
export function assertGitRepo(cwd: string): Promise<void>;           // PeerloopError(…, 2) if not a repo or no commit
export function headSha(cwd: string): Promise<string>;               // full SHA
export function buildSnapshot(cwd: string, config: Config): Promise<string>;   // markdown, nothing written
export function writeSnapshot(cwd: string, config: Config): Promise<string>;   // writes <workDir>/context/code-snapshot.md, returns its path relative to cwd
export function treeFingerprint(cwd: string, config: Config): Promise<string>; // sha256 hex of headSha + buildSnapshot
export function ensureLocalExclude(cwd: string, config: Config): Promise<void>;
```

- Produces, in `test/helpers.ts`: `makeRepo(): Promise<string>` creating a temp dir under `os.tmpdir()`, running `git init`, setting local `user.name`/`user.email`, writing `README.md` and committing it; returns the path.

- [ ] **Step 1: Write the failing tests** (each its own `test()`, each in a fresh `makeRepo()`):

  - `snapshot includes tracked diff and untracked source, excludes work dir and COMMIT_MSG`: modify `README.md`, create `src/new.ts` containing `export const x = 1;`, create `.peerloop/dummy` and `COMMIT_MSG`. Assert the snapshot contains the `README.md` diff hunk, `src/new.ts`, and `export const x = 1;`; and contains neither `.peerloop/dummy` nor `COMMIT_MSG`.
  - `snapshot includes branch and short HEAD`: contains the output of `git rev-parse --short HEAD`.
  - `staged changes are included`: `git add` a modified file; its diff is present.
  - `oversized untracked file is capped with a notice`: file of `maxSnapshotFileBytes + 10` bytes; snapshot contains its path and the word `truncated`, and its length is under `maxSnapshotFileBytes + 2000`.
  - `untracked binary file is listed but not embedded`: write a file containing a NUL byte; snapshot contains its path and `binary`, and no NUL character.
  - `untracked file with spaces and non-ASCII in its name is included`: create `my file é.ts` containing `const y = 2;`; snapshot contains `const y = 2;`.
  - `untracked broken symlink does not crash`: `symlink("missing-target", "dangling")`; `buildSnapshot` resolves and mentions `dangling`.
  - `works from a subdirectory`: `buildSnapshot(join(repo, "sub"), …)` after creating `sub/a.ts` resolves and mentions `a.ts`.
  - `writeSnapshot writes the file`: returned path is `.peerloop/context/code-snapshot.md` and the file's content equals `buildSnapshot`'s.
  - `fingerprint is stable when nothing changes`: two calls are equal.
  - `fingerprint changes when a tracked file changes`, `…when an untracked file appears`, `…when HEAD moves` (empty commit).
  - `fingerprint ignores the work dir and COMMIT_MSG`: writing `.peerloop/x` and `COMMIT_MSG` leaves it equal.
  - `ensureLocalExclude appends both entries once`: after two calls `.git/info/exclude` contains `.peerloop/` exactly once and `COMMIT_MSG` exactly once.
  - `ensureLocalExclude works in a worktree`: `git worktree add ../wt`; calling it with the worktree as `cwd` resolves, and `git -C <wt> status --porcelain` is empty after creating `.peerloop/x` there.
  - `ensureLocalExclude does nothing when manageGitExclude is false`.
  - `assertGitRepo rejects with exit 2 outside a repo` (plain temp dir) and `…in a repo with no commits` (`git init` only).

- [ ] **Step 2: Run** `npm test`. Expected: FAIL, cannot find `git-snapshot.ts`.

- [ ] **Step 3: Implement.** All git calls go through `git()` (`execFile`, generous `maxBuffer`). Snapshot sections, in order: branch and short HEAD; `git status --porcelain=v1 -- . ':(exclude)<workDir>' ':(exclude)<commitMsgFile>'`; `git diff HEAD -- .` with the same excludes; then each path from `git ls-files -z --others --exclude-standard -- .` with the same excludes, split on `\0` (without `-z` git C-quotes unusual names and the read fails). `lstat` each path first: anything that is not a regular file is listed as `not a regular file` and not read. A file is binary if its first 8000 bytes contain a NUL. A text file longer than `critic.maxSnapshotFileBytes` is cut there and followed by a `truncated` notice telling the critic to read the file directly. The exclude file path comes from `git rev-parse --git-path info/exclude` resolved against `cwd`; create its directory if missing.

- [ ] **Step 4: Run** `npm test && npm run check`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: read-only git snapshot, fingerprint and local exclude`.

---

### Task 4: Prompts and state store

**Files:**
- Create: `src/core/prompts.ts`, `src/core/state-store.ts`
- Test: `test/prompts.test.ts`, `test/state-store.test.ts`

**Interfaces:**
- Consumes: types from Task 1.
- Produces, in `prompts.ts`:

```ts
export const MAX_PROMPT_BYTES = 100_000;
export const FORMAT_REMINDER: string; // appended to a critic prompt on the malformed-verdict retry
export function assertPromptSize(prompt: string): void; // throws Error when byte length > MAX_PROMPT_BYTES
export function criticPrompt(i: { phase: Gate; specPath: string; planPath: string; snapshotPath?: string; round: number }): string;
export function builderPrompt(i: { task: BuilderTask; specPath: string; planPath: string; reviewPath?: string; commitMsgFile: string }): string;
```

- Produces, in `state-store.ts`:

```ts
export function readState(cwd: string, config: Config): Promise<State | null>; // null when the file is absent; PeerloopError(…, 2) when unreadable or invalid
export function writeState(cwd: string, config: Config, state: State): Promise<void>; // atomic
```

- [ ] **Step 1: Write the failing tests.**

  `test/prompts.test.ts`:
  - `critic prompt names the files for each phase`: `spec` contains `specPath`; `plan` contains `specPath` and `planPath`; `code` contains all three paths.
  - `critic prompt states the verdict contract`: contains both `VERDICT: APPROVED` and `VERDICT: CHANGES_REQUIRED` and the words `final` and `line`.
  - `critic prompt respects the decision log`: contains `## Decision Log`.
  - `critic prompt tells the critic not to modify files`.
  - `builder fix prompts name the review file and the decision log`: for `fix-spec`, `fix-plan`, `fix-code`, contains `reviewPath` and `## Decision Log`.
  - `every builder prompt forbids committing`: for all six tasks, matches `/git commit/` and `/never|do not/i`.
  - `commit message prompt names the commit message file`: contains `commitMsgFile`.
  - `prompts stay small`: every prompt above is under 4000 bytes (they name files; they never inline them).
  - `assertPromptSize throws above 100 KB`: `"x".repeat(100_001)` throws; `"x".repeat(100_000)` does not.

  `test/state-store.test.ts` (temp dir as `cwd`):
  - `returns null when there is no state file`.
  - `round-trips a state`: `writeState` then `readState` is `deepEqual`.
  - `leaves no temp file behind`: after `writeState`, the work dir contains only `state.json`.
  - `rejects invalid JSON with exit 2`: write `{oops` to `.peerloop/state.json`.
  - `rejects a state with an unknown phase with exit 2`: `{"phase":"nope",…}`.

- [ ] **Step 2: Run** `npm test`. Expected: FAIL, modules missing.

- [ ] **Step 3: Implement.** Prompt wording is yours; it must satisfy the tests and `plan.md` §4.1 item 1 (substantive issues only, style never blocks) and §4.2. `writeState` creates the work dir, writes `state.json.tmp`, then renames. `readState` validates `phase` against `PHASES` and that `specPath`, `planPath` are strings.

- [ ] **Step 4: Run** `npm test && npm run check`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: prompt builders and atomic state store`.

---

### Task 5: Orchestrator

**Files:**
- Create: `src/core/orchestrator.ts`
- Modify: `test/helpers.ts` (add fakes)
- Test: `test/orchestrator.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1 to 4.
- Produces:

```ts
export interface Deps {
  builder: BuilderAdapter; critic: CriticAdapter; config: Config; cwd: string;
  signal?: AbortSignal; log?: (message: string) => void;
}
export function criticPass(
  deps: Pick<Deps, "critic" | "config" | "cwd" | "signal">,
  i: { phase: Gate; specPath: string; planPath: string; round: number; outPath?: string },
): Promise<CriticResult>;
export function runPipeline(deps: Deps, start: { specPath: string; planPath: string; from: Phase }): Promise<State>;
```

- Produces, in `test/helpers.ts`:
  - `fakeCritic(outputs: string[])`: a `CriticAdapter` returning `outputs` in order (throws if exhausted) with a `calls: CriticInput[]` array.
  - `fakeBuilder(cwd, planPath, extra?: (input: BuilderInput) => Promise<void>)`: a `BuilderAdapter` with `tasks: BuilderTask[]`; on `write-plan` it writes the plan file, on `write-commit-msg` it writes `COMMIT_MSG`, then calls `extra`.
  - Constants `OK = "fine\nVERDICT: APPROVED"`, `NO = "bad\nVERDICT: CHANGES_REQUIRED"`, `BAD = "no verdict here"`.

**Behaviour:**

`criticPass`: for `code`, call `writeSnapshot` first and pass its path into the prompt. Then: take `treeFingerprint`, call `critic.review`, take it again; a difference throws `PeerloopError("critic modified the working tree", 1)`. Parse the output. If `MALFORMED`, repeat that guarded call once with `FORMAT_REMINDER` appended; if still malformed the verdict is `CHANGES_REQUIRED`. Write the (last) output to `outPath`, default `<workDir>/reviews/<phase>-round-<round>.md`, overwriting.

`runPipeline`: walk `PHASES` from `start.from`. Write state (`RUNNING`) at each phase start and after each round.
- Gate phases: rounds from 1. `APPROVED` moves on. `CHANGES_REQUIRED` with `round < maxRounds` runs the fix task (`fix-spec` / `fix-plan` / `fix-code`) with `reviewPath`, then the next round. `CHANGES_REQUIRED` at `round === maxRounds` writes `ESCALATED` and returns that state.
- `plan-gen` runs `write-plan` and then requires the plan file to exist. `exec` runs `execute-plan`. `commit-msg` runs `write-commit-msg` and then requires a non-empty `COMMIT_MSG`.
- Every builder step is wrapped: `headSha` before and after; a difference throws `PeerloopError("HEAD changed during <task>", 1)`.
- Any thrown error: write state with `INTERRUPTED` if it is a `PeerloopError` with `exitCode === 130`, otherwise `FAILED`; rethrow.
- On completion write `DONE` and return it.

- [ ] **Step 1: Write the failing tests** (each in a fresh `makeRepo()` with `spec.md` committed, `config = DEFAULT_CONFIG`, plan path `spec-plan.md`):

  - `happy path`: critic `[NO, OK, OK, NO, OK]`, `from: "spec"`. Result `status === "DONE"`; `builder.tasks` deepEquals `["fix-spec","write-plan","execute-plan","fix-code","write-commit-msg"]`; `critic.calls.map(c => c.phase)` deepEquals `["spec","spec","plan","code","code"]`; `COMMIT_MSG` exists; `.peerloop/reviews/spec-round-1.md`, `spec-round-2.md`, `plan-round-1.md`, `code-round-1.md`, `code-round-2.md` exist; `readState` returns `DONE`.
  - `escalates after maxRounds without a final fix`: plan file present, critic `[NO, NO, NO, NO]`, `from: "plan"`. `status === "ESCALATED"`, `phase === "plan"`, `round === 4`; `builder.tasks` deepEquals `["fix-plan","fix-plan","fix-plan"]`.
  - `resume from code skips earlier phases`: plan file present, critic `[OK]`, `from: "code"`. `builder.tasks` deepEquals `["write-commit-msg"]`; `critic.calls.length === 1`.
  - `HEAD mutation aborts`: builder `extra` runs `git commit --allow-empty -m x` on `execute-plan`; critic `[OK, OK]`. Rejects with `exitCode === 1`; `readState().status === "FAILED"`; `builder.tasks` ends with `"execute-plan"`.
  - `critic that edits a tracked file fails the run`: a critic whose `review` appends to `README.md` then returns `OK`. Rejects with `exitCode === 1`; state `FAILED`; `builder.tasks` is empty.
  - `critic that creates an untracked file fails the run`: same with a new file `stray.md`.
  - `malformed then valid is accepted after one retry`: critic `[BAD, OK]`, `from: "code"` to keep it short. `critic.calls.length === 2`; the second call's prompt ends with `FORMAT_REMINDER`; both calls have `round === 1`; review file content is `OK`.
  - `malformed twice counts as changes required, never approval`: `maxRounds: 1`, critic `[BAD, BAD]`, `from: "spec"`. `status === "ESCALATED"`; `builder.tasks` is empty.
  - `interrupt records INTERRUPTED`: builder `extra` throws `new PeerloopError("interrupted", 130)` on `write-plan`; critic `[OK]`. Rejects with `exitCode === 130`; state `INTERRUPTED`, `phase === "plan-gen"`.
  - `missing plan after plan-gen fails`: a builder that does nothing; critic `[OK]`. Rejects with `exitCode === 1`.
  - `empty COMMIT_MSG fails`: builder writes an empty `COMMIT_MSG`; `from: "commit-msg"`. Rejects with `exitCode === 1`.
  - `criticPass honours outPath`: review written to the given path.
  - `criticPass writes a snapshot for the code phase`: `.peerloop/context/code-snapshot.md` exists and the prompt contains that path.

- [ ] **Step 2: Run** `npm test`. Expected: FAIL, cannot find `orchestrator.ts`.

- [ ] **Step 3: Implement** per the Behaviour block.

- [ ] **Step 4: Run** `npm test && npm run check`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: orchestrator with gate loops and guards`.

---

### Task 6: Vendor adapters and detection

**Files:**
- Create: `src/core/adapters/vendor-cli.ts`, `src/core/adapters/detect.ts`
- Test: `test/adapters.test.ts`

**Interfaces:**
- Consumes: types, `assertPromptSize`.
- Produces, in `vendor-cli.ts`:

```ts
export const ALLOWED_TOOLS: readonly string[];
export const DISALLOWED_TOOLS: readonly string[];
export function geminiArgs(prompt: string, model: string): string[];
export function claudeArgs(prompt: string, model: string, extraAllowedTools: string[]): string[];
export function runCli(cmd: string, args: string[], o: { cwd: string; timeoutMs: number; signal?: AbortSignal }): Promise<string>;
export function createVendorAdapters(config: Config): { builder: BuilderAdapter; critic: CriticAdapter };
```

- Produces, in `detect.ts`:

```ts
export function onPath(bin: string, env?: Record<string, string | undefined>): boolean;
export function requireVendorClis(config: Config, need: ("claude" | "gemini")[], env?: Record<string, string | undefined>): void; // PeerloopError(…, 2)
```

**Exact values:**
- `ALLOWED_TOOLS`: `Read`, `Edit`, `Write`, `Glob`, `Grep`, `Bash(npm test:*)`, `Bash(pnpm test:*)`, `Bash(cargo test:*)`, `Bash(go test:*)`, `Bash(pytest:*)`, `Bash(node --test:*)`, `Bash(git status:*)`, `Bash(git diff:*)`.
- `DISALLOWED_TOOLS`: `Bash(git commit:*)`, `Bash(git push:*)`, `Bash(git reset:*)`, `Bash(git clean:*)`.

- [ ] **Step 1: Write the failing tests:**

  - `gemini argv without a model`: `geminiArgs("P", "")` deepEquals `["--approval-mode=plan", "--skip-trust", "-p", "P"]`.
  - `gemini argv with a model`: `geminiArgs("P", "pro")` deepEquals `["--approval-mode=plan", "--skip-trust", "-m", "pro", "-p", "P"]`.
  - `claude argv`: `claudeArgs("P", "", [])` deepEquals `["-p", "P", "--allowedTools", ALLOWED_TOOLS.join(","), "--disallowedTools", DISALLOWED_TOOLS.join(",")]`.
  - `claude argv with model and extra tools`: `claudeArgs("P", "opus", ["Bash(make test:*)"])` deepEquals `["-p", "P", "--model", "opus", "--allowedTools", [...ALLOWED_TOOLS, "Bash(make test:*)"].join(","), "--disallowedTools", DISALLOWED_TOOLS.join(",")]`.
  - `prompt with quotes, backticks and newlines stays one argv element`: `geminiArgs('a "b" \`c\`\n$(d)', "").at(-1)` equals the input.
  - `oversized prompt throws`: both arg builders throw for a 100 001-byte prompt.
  - `runCli resolves stdout`: `runCli(process.execPath, ["-e", "console.log('hi')"], …)` resolves `"hi\n"`.
  - `runCli rejects a non-zero exit with exit code 1 and stderr in the message`: `["-e", "console.error('boom'); process.exit(3)"]`.
  - `runCli rejects a missing binary with exit code 2`: `runCli("definitely-not-a-binary", …)`.
  - `runCli timeout rejects with exit code 1`: `["-e", "setTimeout(() => {}, 5000)"]`, `timeoutMs: 50`; message contains `timed out`; the test finishes in under 2 s.
  - `runCli interrupt rejects with exit code 130`: same child, `timeoutMs: 5000`, abort the passed `signal` after 50 ms.
  - `runCli does not hang on stdin`: `["-e", "process.stdin.resume(); process.stdin.on('end', () => console.log('eof'))"]` resolves `"eof\n"`.
  - `onPath finds a binary in a given PATH`: a temp dir with an executable file `foo`; `onPath("foo", { PATH: dir })` is true and `onPath("bar", { PATH: dir })` is false.
  - `requireVendorClis names the missing binaries`: with an empty `PATH` dir and `need: ["claude", "gemini"]`, throws `exitCode === 2` and the message contains both names.
  - `requireVendorClis rejects the pi backend`: `backend: "pi"` throws `exitCode === 2` with a message saying it is not available yet.
  - `requireVendorClis only checks what is needed`: a `PATH` with only `gemini`, `need: ["gemini"]`, does not throw.

- [ ] **Step 2: Run** `npm test`. Expected: FAIL, modules missing.

- [ ] **Step 3: Implement.** `runCli` uses `spawn` with `shell: false`, `stdio: ["ignore", "pipe", "pipe"]`, and `signal: AbortSignal.any([o.signal, AbortSignal.timeout(o.timeoutMs)])` (omit `o.signal` when undefined). On an abort error: if `o.signal?.aborted`, reject `PeerloopError("interrupted", 130)`, otherwise `PeerloopError("<cmd> timed out after <n>s", 1)`. `ENOENT` rejects with exit `2`. The critic adapter runs `gemini` with `config.critic.model` and `config.timeoutSeconds`; the builder adapter runs `claude` with `config.builder.model`, `config.builder.extraAllowedTools` and `config.builder.timeoutSeconds`, and discards stdout. Both call `assertPromptSize` through the arg builders.

  `// ponytail: only the direct child is signalled; kill the process group if vendor CLIs are seen leaving orphans.`

- [ ] **Step 4: Run** `npm test && npm run check`. Expected: PASS.

- [ ] **Step 5: Commit** `feat: vendor CLI adapters and detection`.

---

### Task 7: CLI and entrypoints

**Files:**
- Create: `src/cli/main.ts`, `bin/peerloop.mjs`, `bin/peerloop-critic.mjs`
- Test: `test/cli.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `export function main(argv: string[]): Promise<number>` (the exit code; it never calls `process.exit`).

**Behaviour:**

`bin/peerloop.mjs` (executable, `#!/usr/bin/env node`): import `src/cli/main.ts` when its own URL does not contain `/node_modules/` and that file exists, otherwise `dist/cli/main.js`; then `process.exitCode = await main(process.argv.slice(2))`. `bin/peerloop-critic.mjs` is identical but passes `["critic", ...process.argv.slice(2)]`.

`main` uses `node:util.parseArgs` (strict; a parse error is exit `2`). It installs `SIGINT`/`SIGTERM` handlers that abort one `AbortController` passed down as `signal`, and removes them before returning. `PeerloopError` maps to its `exitCode` with the message on stderr; any other error prints its message and returns `1`. No stack traces unless `PEERLOOP_DEBUG` is set.

- `run <spec> [--plan <file>] [--max-rounds <n>] [--from <phase>] [--backend <b>]` and `run --resume`:
  1. `assertGitRepo`, `loadConfig`, `requireVendorClis(config, ["claude", "gemini"])`, `ensureLocalExclude`.
  2. Without `--resume`: `<spec>` is required (exit `2` if missing); `--from` defaults to `spec` and must be in `PHASES`; plan path is `--plan` or `planPathFor`.
  3. With `--resume`: exit `2` if `<spec>`, `--from` or `--plan` is also given, or if `readState` is null. If the state is `DONE`, print `nothing to resume: run already completed` and return `0`. Otherwise use the state's paths and phase.
  4. The spec file must exist; for a start phase of `plan`, `exec`, `code` or `commit-msg` the plan file must exist. Otherwise exit `2`.
  5. `runPipeline`. `DONE` returns `0`; `ESCALATED` returns `20` and prints the gate, the round count and the last review path.
- `critic <spec|plan|code> --spec <file> [--plan <file>] [--round <n>] [--out <file>] [--backend <b>]`: `assertGitRepo`, `loadConfig`, `requireVendorClis(config, ["gemini"])`, `ensureLocalExclude`. Each of these exits `2` when violated: the phase is one of `spec`, `plan`, `code`; `--spec` is given and the file exists; `--round` (default `1`) is a positive integer; for `plan` and `code` the plan file (`--plan`, default `planPathFor`) exists. Calls `criticPass`, prints the review file path, returns `0` for `APPROVED` and `10` otherwise. Does not read or write `state.json`.
- `status` and `clean` call `loadConfig` (they need `paths.workDir`) but not `assertGitRepo`: neither touches git, so both work in any directory.
- `status`: prints phase, round, status, spec path, plan path and last review path from `readState`; `no peerloop run found` and `0` when null.
- `clean [--all]`: per "Decisions this plan makes". Returns `0` when there is nothing to remove.
- No subcommand, an unknown one, or `--help`: print usage; `--help` returns `0`, the others `2`.

- [ ] **Step 1: Write the failing tests** in `test/cli.test.ts`. A helper `stubBin(dir, name, script)` writes an executable `#!/bin/sh` file. A helper `cli(args, { cwd, pathDir, hermetic? })` spawns `process.execPath bin/peerloop.mjs …args` and resolves `{ code, stdout, stderr }`. `PATH` is `pathDir` followed by the real `PATH`, or `pathDir` alone when `hermetic` is true. Because the real `PATH` may hold a real `claude` or `gemini`, every non-hermetic test must put stubs for both in `pathDir`. Stubs:
  - `gemini` approving: `printf 'ok\nVERDICT: APPROVED\n'`.
  - `gemini` rejecting: `printf 'no\nVERDICT: CHANGES_REQUIRED\n'`.
  - `claude`: `[ -f spec-plan.md ] || echo plan > spec-plan.md; echo "feat: x" > COMMIT_MSG`.

  Scenarios (each a fresh `makeRepo()` with `spec.md` committed):
  - `run completes end to end with stub CLIs`: approving gemini. `code === 0`; `COMMIT_MSG` exists; `git rev-list --count HEAD` is unchanged; `git status --porcelain` lists neither `.peerloop/` nor `COMMIT_MSG`.
  - `run escalates with exit 20`: rejecting gemini, `--max-rounds 1`. `code === 20`.
  - `status reports the escalated gate`: after the previous setup, stdout contains `ESCALATED` and `spec`.
  - `resume continues from the recorded phase`: after an escalation, swap in the approving gemini; `run --resume` gives `code === 0`.
  - `resume with nothing to resume exits 2`.
  - `resume after completion exits 0 and says so`.
  - `resume with a spec argument exits 2`.
  - `resume with a corrupt state file exits 2 without a stack trace`: stderr does not contain `    at `.
  - `status with a corrupt state file exits 2`.
  - `critic approved exits 0 and writes the review`: `critic spec --spec spec.md`; `.peerloop/reviews/spec-round-1.md` exists.
  - `critic changes required exits 10`.
  - `critic honours --round and --out`.
  - `critic does not write state.json`.
  - `critic code without a plan file exits 2`.
  - `critic fails with exit 1 when the critic edits the tree`: a gemini stub that runs `echo x >> README.md` before printing an approval.
  - `run with a missing spec file exits 2`.
  - `run --from code without a plan file exits 2`.
  - `run with an invalid --from exits 2`.
  - `run outside a git repository exits 2`.
  - `run with gemini missing exits 2 and names it`: `hermetic: true` with a `pathDir` holding the `claude` stub and symlinks to the real `git` and `sh`.
  - `critic with a missing spec file exits 2`; `critic with an unknown phase exits 2`; `critic with --round 0 exits 2`.
  - `status works outside a git repository`: plain temp dir; `code === 0`, stdout `no peerloop run found`.
  - `spec path with spaces works`: commit `my spec.md`; `run "my spec.md"` gives `code === 0` with a claude stub that writes `my spec-plan.md`.
  - `clean removes reviews but keeps state`; `clean --all removes the work dir and COMMIT_MSG and keeps spec and plan`.
  - `unknown subcommand exits 2`; `--help exits 0`.
  - `peerloop-critic entrypoint behaves as critic`: run `bin/peerloop-critic.mjs spec --spec spec.md`; `code === 0`.

- [ ] **Step 2: Run** `npm test`. Expected: FAIL, `bin/peerloop.mjs` missing.

- [ ] **Step 3: Implement** `main.ts` and both bins per the Behaviour block. `chmod +x bin/*.mjs`.

- [ ] **Step 4: Run** `npm test && npm run check && npm run build`. Expected: PASS.

- [ ] **Step 5: Verify the packed install.**

```bash
npm pack --pack-destination "$TMPDIR"
mkdir "$TMPDIR/pl-install" && cd "$TMPDIR/pl-install" && npm init -y >/dev/null
npm install "$TMPDIR"/peerloop-0.1.0.tgz
npx --no-install peerloop status
```

Expected: `no peerloop run found`, exit `0`. This proves the `dist/` branch of the loader and the `files` list.

- [ ] **Step 6: Commit** `feat: peerloop CLI and entrypoints`.

---

### Task 8: Plugin manifest, skill, flake, README

**Files:**
- Create: `.claude-plugin/plugin.json`, `skills/peerloop/SKILL.md`, `flake.nix`
- Modify: `README.md`

**Interfaces:**
- Consumes: the CLI from Task 7.

- [ ] **Step 1: Write `.claude-plugin/plugin.json`** as `plan.md` §7 without the `commands` key. Run `claude plugin validate .`. Expected: valid. If it rejects `displayName` or the `skills` array form, remove or adjust exactly what it names and re-run.

- [ ] **Step 2: Write `skills/peerloop/SKILL.md`.** Frontmatter `name: peerloop` and a `description` saying when to use it (after a spec exists, to run spec, plan and code review gates with an independent Gemini critic, ending at `COMMIT_MSG`). Body, in this order:
  1. How to find the CLI: `peerloop` on `PATH`, otherwise `node <plugin root>/bin/peerloop.mjs`. Check how Claude Code exposes the plugin root to skill text (`${CLAUDE_PLUGIN_ROOT}` or the skill's base directory) and use what actually resolves. No `npx peerloop`.
  2. The loop for each gate in order `spec`, `plan`, `code`: run `peerloop critic <phase> --spec <spec> [--plan <plan>] --round <n>`; exit `0` moves on; exit `10` means read `.peerloop/reviews/<phase>-round-<n>.md`, fix the substantive issues, record any rejected suggestion with its reason under `## Decision Log` in the spec or plan, then re-run with `--round <n+1>`; any other exit code means stop and show the error.
  3. Between gates: after `spec` is approved write the plan to `<spec>-plan.md`; after `plan` is approved implement it with tests. Use the `superpowers` planning and execution skills when they are available.
  4. Stop and ask the human after 4 rounds on one gate.
  5. Finish by writing `COMMIT_MSG`. Never run `git commit`, `git push`, `git reset` or `git clean`.

- [ ] **Step 3: Write `flake.nix`** with a `devShell` (Node >= 22.19, `typescript`) and a default package built with `buildNpmPackage` that runs the build and installs the bins. Run `git add flake.nix` then `nix build` and `./result/bin/peerloop --help`. Expected: usage text, exit `0`. This exercises the loader with no `src/` present.

- [ ] **Step 4: Update `README.md`:** what it does, requirements (`claude` and `gemini` installed and authenticated, Node >= 22.19, a git repo with a commit), install as a Claude Code plugin and as a CLI, the four subcommands, exit codes, the config keys including `builder.timeoutSeconds` and `builder.extraAllowedTools`, the guarantee that it never commits, and that the Pi backend is not available yet.

- [ ] **Step 5: Run** `npm test && npm run check && npm run build`. Expected: PASS.

- [ ] **Step 6: Commit** `feat: Claude Code plugin manifest, skill, flake and README`.

---

## After the last task

A real run needs `gemini` installed and authenticated, which the design machine lacks. Report that the offline suite passes and that one manual run of `peerloop critic spec --spec <file>` against the real `gemini` is still owed before calling the Gemini flags proven.
