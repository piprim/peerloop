# peerloop slice 1: core, CLI, vendor backend, skill — design

Date: 2026-11-29. Source spec: `plan.md` at the repo root (the v0.1.0 specification). This
document narrows it to the first slice and records where it deviates. Where this document is
silent, `plan.md` applies.

## Intent

Automate the manual Builder/Critic loop (Claude builds, Gemini critiques read-only) across three
gates: spec, plan, code. Each gate is capped at `maxRounds` critic passes. The run ends with a
drafted `COMMIT_MSG` and never commits. The human keeps the two ends: brainstorming the spec, and
reviewing and committing the result.

## Goals

- `peerloop run <spec>` drives the full pipeline with headless `claude` (Builder) and `gemini`
  (Critic).
- `peerloop critic <phase>` runs one read-only critic pass, so an interactive Claude Code session
  can be the Builder and loop itself through the skill.
- `peerloop status` and `peerloop clean`.
- A Claude Code plugin manifest and one shared skill, `skills/peerloop/SKILL.md`.
- Works from a plain git clone with no build step, and from an npm install.
- Zero runtime npm dependencies.

## Non-goals (this slice)

- The `pi` backend (`pi-cli.ts`), the Pi extension (`extensions/`), and the `pi` and
  `peerDependencies` keys in `package.json`. These get their own design once `pi` is installed to
  test against.
- `commands/autopilot.md`. The skill already provides `/peerloop`.
- Everything listed as a non-goal in `plan.md` §1.

## Anti-goals

- Any automated step that commits, pushes, or resets. A run that produces a commit is a failure
  even if everything else worked.
- A critic that approves by default. Every uncertain outcome (malformed verdict, critic crash,
  timeout) must not count as approval.
- A critic that silently changes the working tree.

## Constraints

- Node >= 22.19. No runtime dependencies. Dev dependencies: `typescript`, `@types/node` only.
- All child processes are spawned with argument arrays and `shell: false`.
- All transient files live under `$PWD/.peerloop/`. No daemons, no network servers.
- Tests are deterministic and offline: no live `claude` or `gemini` calls.
- Must be run inside a git repository that has at least one commit; otherwise exit `2`.

## Approaches considered

How the CLI is executed, given that a Claude Code plugin installed from git is a plain clone with
no build step:

1. **`tsc` to `dist/`, `bin` loads `dist/`, vitest** (as `plan.md` has it). Works from npm. A
   git-installed plugin has no `dist/` and breaks unless the package is also published.
2. **No build, `bin` loads `src/*.ts`** through Node's native type stripping. Works from a clone.
   Breaks under `node_modules`, where Node refuses to strip types, so `npx peerloop` fails.
3. **Both** (chosen by the user). Source is runnable directly by Node and also compilable by
   `tsc`. Tests use built-in `node:test`.

Chosen: 3, because it is the only one where both the plugin-from-git path and the npm path work,
and it removes vitest.

## How approach 3 is built

- Relative imports in `src/` use `.ts` extensions.
- `tsconfig.json` (used by `check`): `module`/`moduleResolution` `nodenext`, `strict`,
  `erasableSyntaxOnly`, `verbatimModuleSyntax`, `rewriteRelativeImportExtensions`, `noEmit`,
  `include: ["src", "test"]`. This means type-only syntax: no enums, no parameter properties,
  no namespaces.
- `tsconfig.build.json` (used by `build`): extends the above with `noEmit: false`,
  `rootDir: src`, `outDir: dist`, `include: ["src"]`. Two files, so tests are typechecked
  without being emitted.
- `bin/peerloop.mjs` loads `src/cli/main.ts` when its own path does not contain
  `/node_modules/` and that file exists, and `dist/cli/main.js` otherwise. *My call, differing
  slightly from "dist if it exists": a stale `dist/` in a dev checkout would otherwise shadow
  edited source. A Nix store output or unpacked tarball has no `src/`, so it gets `dist/`.*
- `bin/peerloop-critic.mjs` does the same and prepends `critic` to the arguments.
- `package.json` scripts: `build` (`tsc -p tsconfig.build.json`), `check` (`tsc --noEmit`), `test`
  (`node --test`), `prepack` (`npm run build`). `files` as in `plan.md` minus `extensions/` and
  `commands/`.
- `flake.nix` provides a devShell (Node, typescript) and a package that builds `dist/`.
- `.gitignore`: `node_modules/`, `dist/`, `.peerloop/`, `COMMIT_MSG`.

## Layout

As `plan.md` §3, minus `adapters/pi-cli.ts`, `extensions/`, `commands/`. `detect.ts` only checks
whether `claude` and `gemini` are on `PATH`.

## Behaviour

### Pipeline

Phases in order: `spec`, `plan-gen`, `plan`, `exec`, `code`, `commit-msg`. The three gate phases
(`spec`, `plan`, `code`) loop:

1. Critic pass, round `n` (starting at 1). The review is written to
   `.peerloop/reviews/<phase>-round-<n>.md`.
2. `APPROVED`: move to the next phase.
3. `CHANGES_REQUIRED` and `n < maxRounds`: Builder fix step (`fix-spec`, `fix-plan`, `fix-code`),
   then round `n + 1`.
4. `CHANGES_REQUIRED` and `n == maxRounds`: stop with status `ESCALATED`, exit `20`. No fix step
   runs after the last pass.

The plan path defaults to the spec path with its `.md` extension replaced by `planSuffix`
(`docs/x.md` becomes `docs/x-plan.md`), overridable with `--plan`.

### Verdict

As `plan.md` §4.1. The last non-empty line must match the verdict pattern, and the parser also
scans every earlier line: any other line that is itself a verdict line with the opposite verdict
makes the result `MALFORMED`. A malformed verdict triggers one retry of the same round with a
format reminder appended to the prompt; the retry overwrites that round's review file. If still
malformed, the round counts as `CHANGES_REQUIRED`.

### Prompts

As `plan.md` §4.2 (Decision Log on both sides). Prompts name files by path (spec, plan, snapshot,
latest review) and never inline their contents, so prompts stay small. They are always passed as
a single argv element. A prompt over 100 KB is a programming error and throws. *My call: this
replaces the "argv, or stdin above ARG_MAX" rule in `plan.md` §8 with one code path.*

### Git snapshot

As `plan.md` §4.3, including `ensureLocalExclude()`. The exclude file is located with
`git rev-parse --git-path info/exclude`, never a hardcoded `.git/info/exclude`, so it works in
worktrees and subdirectories.

### State

`.peerloop/state.json`, written atomically (write temp file, rename) after every phase change and
every round: spec path, plan path, current phase, current round, status (`RUNNING`, `ESCALATED`,
`FAILED`, `INTERRUPTED`, `DONE`), and the last review path. Only `peerloop run` writes it;
`peerloop critic` never touches it, so `peerloop status` reflects `run` only.

- `peerloop run <spec> [--from <phase>]` starts at that phase (default `spec`), round 1.
- `peerloop run --resume` takes no `<spec>`: spec path, plan path and phase come from the state
  file, and it starts that phase at round 1. Exit `2` if there is no state file, or if `<spec>`
  or `--from` is also given. If the recorded status is `DONE`, print that and exit `0`.
- Before starting, the files the starting phase needs must exist, otherwise exit `2`: the spec
  always, and the plan file for `plan`, `exec`, `code` and `commit-msg`.

### Adapters

The `CriticAdapter` and `BuilderAdapter` interfaces from `plan.md` §4.4 stay, because the
orchestrator tests need fakes and the Pi slice needs a second implementation. Argv construction
is a pure function per CLI so tests can assert on it without spawning.

**Critic (`gemini`)**, flags checked against the Gemini CLI docs and `config.ts` on 2026-11-29:

```text
gemini --approval-mode=plan --skip-trust [-m <model>] -p <prompt>
```

- `--skip-trust` is required: in an untrusted folder Gemini silently drops plan mode to default.
- The review is whatever Gemini prints to stdout, parsed as described under Verdict.
- A non-zero exit (Gemini documents `1`, `42`, `53`) is a failure, not a verdict.

**Builder (`claude`)**, flags checked against `claude` 2.1.332:

```text
claude -p <prompt> [--model <model>] --allowedTools <list> --disallowedTools <list>
```

- The prompt goes directly after `-p`, because `--allowedTools` is variadic.
- Each `<list>` is one comma-joined argv element, as in `plan.md` §4.4.
- Allowed list: the one in `plan.md` §4.4, plus `Bash(node --test:*)`, plus any entries from a
  new config key `builder.extraAllowedTools` (array, default empty). *My call: without it a
  project whose tests are run by anything else (make, npx, just) cannot be built by the loop.*
- Disallowed list: as `plan.md`, plus `Bash(git clean:*)`.

### Guards

- **Builder:** `git rev-parse HEAD` before and after every Builder step. A changed `HEAD` stops
  the run with status `FAILED`, exit `1`.
- **Critic:** *My call, added because Gemini's plan mode is not a hard guarantee (in headless
  runs it can leave plan mode, and it may write `.md` plan files).* Hash the snapshot content
  (computed in memory, the same content `code-snapshot.md` would hold) and `HEAD` before and
  after every Critic invocation, in all three gate phases, in both `peerloop run` and
  `peerloop critic`. Any difference is a failure: exit `1`, and in `run` status `FAILED`. Known ceiling: changes inside `.peerloop/`, to ignored files, or
  beyond the per-file size cap are not seen.
- **Timeout and signals:** each child gets an `AbortSignal` combining a timeout with the
  parent's `SIGINT`/`SIGTERM` handler, passed to `spawn`. Critic passes use `timeoutSeconds`
  (default 600). Builder steps use a new key `builder.timeoutSeconds` (default 3600, env
  `PEERLOOP_BUILDER_TIMEOUT_SECONDS`). *My call: one 10-minute limit would kill the `exec` step
  on most real plans.* The two causes are told apart (by the abort reason or an interrupted
  flag): a timeout sets status `FAILED` and exits `1`; `SIGINT`/`SIGTERM` sets status
  `INTERRUPTED` and exits `130`. The state file is written before exiting in both cases. Known ceiling: only the direct child is
  signalled; grandchildren are left to the vendor CLI to clean up.

### CLI

Subcommands and flags as `plan.md` §5.1, plus `--resume` on `run`. Parsed with
`node:util.parseArgs`.

`peerloop critic` builds the code snapshot itself for the `code` phase, retries once on a
malformed verdict, and exits `0` or `10`. Its defaults match `run`: `--plan` defaults to the
spec path with `planSuffix`, and `--out` to `.peerloop/reviews/<phase>-round-<n>.md`.

Exit codes as `plan.md`, plus:

- `1`: runtime failure (backend exited non-zero, timeout, `HEAD` changed, critic changed the
  tree). *My call: `plan.md` has no code for these.*
- `--backend pi`, or `auto` with `claude`/`gemini` missing: exit `2` with a message naming what
  is missing.

### Config

Layers and schema as `plan.md` §6. `builder.provider` and `critic.provider` are accepted and
unused until the Pi slice. Two keys are added: `builder.timeoutSeconds` (default `3600`) and
`builder.extraAllowedTools` (default `[]`). Environment variables: `PEERLOOP_BACKEND`,
`PEERLOOP_MAX_ROUNDS`, `PEERLOOP_TIMEOUT_SECONDS`, `PEERLOOP_BUILDER_TIMEOUT_SECONDS`,
`PEERLOOP_BUILDER_MODEL`, `PEERLOOP_CRITIC_MODEL`.

### Plugin and skill

- `.claude-plugin/plugin.json` as `plan.md` §7 without the `commands` key.
- `skills/peerloop/SKILL.md` tells the active agent to: run `peerloop critic <phase>` from the
  plugin's own `bin/`, or a `peerloop` already on `PATH`; on exit `10` read the review file, fix,
  record rejected suggestions under `## Decision Log`, and re-run with the next `--round`; stop
  and ask the human after 4 rounds on one gate; finish by writing `COMMIT_MSG`; never run
  `git commit`, `git push`, or `git reset`.

  *My call: no `npx peerloop` fallback. The npm name is not confirmed to be ours, and `npx` would
  download and run whatever is published under it inside the user's repo.*

### Publishing

Publishing to npm is out of scope for this slice. "Works from an npm install" is checked by
`npm pack`, installing the tarball into a temporary directory, and running `peerloop status`.

## Tests

`node:test`, one `test()` per scenario, all offline. Scenarios as `plan.md` §9 items 1 to 3, and
item 4 for the `gemini` and `claude` argv only. Additions:

- Critic guard: a fake critic that edits a tracked file causes `FAILED`.
- Malformed verdict: malformed then valid is accepted after one retry; malformed twice counts as
  `CHANGES_REQUIRED`, never approval.
- `--resume`: continues from an `ESCALATED` or `FAILED` state file; exits `2` with none.
- A prompt over 100 KB throws.
- A timeout exits `1` with `FAILED`; an interrupt exits `130` with `INTERRUPTED`.
- One end-to-end test that puts stub `claude` and `gemini` shell scripts on `PATH` and runs
  `bin/peerloop.mjs run` in a temporary git repo, asserting exit `0` and a written `COMMIT_MSG`.
  This is the only test that exercises real spawning.

## Left to the builder

- Exact prompt wording.
- Whether `format.ts` stays a separate file.
- How the skill resolves the plugin's `bin/` path (check what Claude Code substitutes in skill
  text; validate the manifest with the `claude` CLI).
- The `flake.nix` details.
- README content.

## Not verifiable on the design machine

`gemini` is not installed here. Its flags were checked against upstream docs and source, not by
running it. A real end-to-end run needs `gemini` installed and authenticated.

## Amendments after final review

- **Code-gate snapshot on stdin.** Gemini's `read_file` refuses git-ignored paths, and the work
  dir is git-ignored, so the code-gate Critic could not read its snapshot file. `criticPass` now
  passes the snapshot content as `CriticInput.stdin` for the `code` gate (on the retry too), and
  the gemini adapter pipes it to the child; `-p <prompt>` is unchanged and Gemini appends it to
  the stdin input. The snapshot file is still written. This is the one exception to "stdin
  ignored" and "prompts name files, never inline them". Every other child keeps stdin ignored.
- **Commit message file removed before drafting.** The orchestrator deletes the commit message
  file (resolved against `cwd`) right before `write-commit-msg`, so a leftover from an earlier run
  cannot pass the non-empty check. The plan file is not deleted before `plan-gen`.
