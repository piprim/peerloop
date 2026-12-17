# peerloop

Adversarial Spec → Plan → Code generator-critic loops between Claude and Antigravity, stopping cleanly before `git commit`.

You write the spec. Claude (the Builder) and Antigravity (`agy`, the Critic, read-only) then work through three review gates: spec, plan and code. The Critic must approve each one, within a maximum number of rounds. The run ends with a drafted `COMMIT_MSG`; you review and commit.

Functional documentation, feature by feature: <https://piprim.github.io/peerloop/> (written and checked with [peerdoc](https://github.com/piprim/peerdoc)).

## Requirements

- `claude` and `agy` (the Antigravity CLI) on `PATH`, installed and authenticated (`critic` alone needs only `agy`, or only `roborev` for `critic code` with `critic.withRoborev`). With `critic.provider` set to `anthropic`, `claude` is the Critic too and `agy` is not needed.
- Optional: [`roborev`](https://www.roborev.io) on `PATH`, when `critic.withRoborev` is set.
- Node >= 22.19.
- A git repository with at least one commit, as the working directory.

## Install

The package is not published to a registry.

### From a git clone

```sh
git clone https://github.com/piprim/peerloop peerloop
cd peerloop
npm install && npm run build && npm link
```

Or skip all of that and run `node /path/to/peerloop/bin/peerloop.mjs`: a clone needs no build and has no runtime dependencies.

### Inside ai-sandbox

peerloop runs inside an [ai-sandbox](https://github.com/pivaldi/ai-sandbox) jail straight from a clone, with no install. From the project directory:

```sh
ai-bwrap node /path/to/peerloop/bin/peerloop.mjs run spec.md
```

Run peerloop inside the jail, not `ai-bwrap` from within peerloop: the `claude` and Critic processes it starts inherit the jail. The jail must provide `node`, `claude` and `agy`.

### With Nix

```sh
nix run git+https://github.com/piprim/peerloop -- --help
nix profile install git+https://github.com/piprim/peerloop
```

`nix develop` gives a shell with Node; `npm install` inside it provides `tsc`.

### As a Claude Code plugin

The repository is its own single-plugin marketplace. In Claude Code:

```
/plugin marketplace add https://github.com/piprim/peerloop
/plugin install peerloop@peerloop
```

This was exercised once with a local clone as the marketplace (`/plugin marketplace add <path-to-clone>`, then `/reload-plugins`), not yet with the GitHub URL.

To try it from a clone instead:

```sh
claude --plugin-dir <path-to-clone>
```

The plugin provides the `peerloop` skill: your interactive Claude Code session is the Builder and calls `peerloop critic` for each gate. No build is needed.

The skill works with workflows that commit as they go, such as [superpowers](https://github.com/obra/superpowers): it has the work done on a feature branch and passes `--base` to the code gate. `peerloop run` is separate: its headless Builder does not use those skills and must not commit.

## Usage

```
peerloop run <spec> [--plan <file>] [--max-rounds <n>] [--from <phase>] [--backend <b>]
peerloop run --resume [--max-rounds <n>] [--backend <b>]
peerloop critic <spec|plan|code> --spec <file> [--plan <file>] [--round <n>] [--out <file>] [--base <ref>] [--backend <b>]
peerloop status
peerloop clean [--all]
```

- **`run`** drives the whole pipeline with headless `claude` and `agy`. Phases: `spec`, `plan-gen`, `plan`, `exec`, `code`, `commit-msg`. `--from` starts at a later phase; `--resume` restarts the recorded phase of the last run at round 1. After an escalation the gate therefore gets a full new set of rounds, by design: resuming is a human's decision to try again, so the rounds already spent do not count. The plan path defaults to the spec path with `.md` replaced by `-plan.md`. If the plan file already exists when `plan-gen` starts, the Builder must change it: a byte-identical plan fails the run with exit `1` ("plan file was not updated"). `run` (with or without `--resume`) exits `2` while the state file records a `RUNNING` run whose process is still alive.
- **`critic`** runs one read-only review pass and prints the path of the review file (default `.peerloop/reviews/<phase>-round-<n>.md`). The `plan` and `code` phases need the plan file to exist. `peerloop-critic` is a shorthand for it. An `--out` path outside the work directory is an untracked file, so later code snapshots include it. By default `critic code` reviews uncommitted changes only. With `--base <ref>` it reviews everything since the current branch left `<ref>`, commits included, and exits `2` when run on `<ref>` itself: committed work must be on its own branch.
- **`status`** shows the state of the last `run` (`critic` does not record state). For a `RUNNING` state it says whether that process is still alive; if it is not, the run is stale (it was killed or crashed) and `run --resume` continues it.
- **`clean`** removes the reviews and code snapshot. `--all` removes the whole work directory and `COMMIT_MSG`. Neither deletes the spec or plan.

To skip a review you have already done, start after it with `--from`. Nothing checks that the skipped phases were ever approved.

```sh
peerloop run docs/x.md --from plan-gen                     # spec already reviewed: write the plan, then go on
peerloop run docs/x.md --plan docs/x-plan.md --from exec   # plan already reviewed: execute it, then go on
peerloop run docs/x.md --plan docs/plans/x.md --from plan  # plan already written, under another name: review it, then go on
```

`--backend` accepts `auto`, `vendor-cli` or `pi`. The Pi backend is not available yet: `run` and `critic` reject `pi` with exit `2`.

## Exit codes

| Code | Meaning |
|------|---------|
| `0` | Success, or approved |
| `1` | Runtime failure: a vendor CLI failed, timed out or wrote more than 10 MiB to stdout, the Critic's CLI or roborev printed nothing, `HEAD` changed, the Critic changed the working tree, or `write-plan` left an existing plan unchanged |
| `2` | Usage or config error, missing file, binary or working directory, uncommitted work at a roborev code gate with `--base`, a configured path that fails the path checks, another live `run` in the project, not a git repository with a commit |
| `10` | Changes required (`critic`) |
| `20` | Escalated: a gate was not approved within `maxRounds` (`run`) |
| `130` | Interrupted |

Set `PEERLOOP_DEBUG=1` to print full error traces.

## Configuration

JSON, later layers winning: `~/.config/peerloop/config.json`, `.peerloop.json` in the project, environment variables, flags.

| Key | Default | Environment variable | Meaning |
|-----|---------|----------------------|---------|
| `backend` | `"auto"` | `PEERLOOP_BACKEND` | `auto`, `vendor-cli` or `pi` |
| `maxRounds` | `4` | `PEERLOOP_MAX_ROUNDS` | Critic passes per gate in `run` (`--max-rounds`) |
| `timeoutSeconds` | `600` | `PEERLOOP_TIMEOUT_SECONDS` | Limit for one Critic call, at most `2147483` |
| `manageGitExclude` | `true` | | Boolean. Add the work directory and commit message file to git's local `info/exclude` |
| `paths.planSuffix` | `"-plan.md"` | | Suffix of the default plan path |
| `paths.workDir` | `".peerloop"` | | Transient files. Relative path inside the project, outside `.git`; with symlinks resolved, it must stay inside the project |
| `paths.commitMsgFile` | `"COMMIT_MSG"` | | Relative path inside the project; with symlinks resolved, it must stay inside the project, and it must not be a directory or a file tracked by git |
| `builder.model` | `""` (CLI default) | `PEERLOOP_BUILDER_MODEL` | String, passed to `claude --model` |
| `builder.timeoutSeconds` | `3600` | `PEERLOOP_BUILDER_TIMEOUT_SECONDS` | Limit for one Builder step, at most `2147483` |
| `builder.extraAllowedTools` | `[]` | | Added to the Builder's `--allowedTools`, e.g. `["Bash(make test:*)"]` |
| `critic.provider` | `"google"` | | `google` runs the Critic with `agy`; `anthropic` runs it with a read-only `claude -p` (flags in [Claude as the Critic](#claude-as-the-critic)) |
| `critic.model` | `""` (CLI default) | `PEERLOOP_CRITIC_MODEL` | String, passed to `--model` of the Critic's CLI |
| `critic.extraAllowedTools` | `[]` | | Array of strings: skills, MCP tools or shell commands the `claude` Critic may use besides `Read`, `Glob` and `Grep` (see [Claude as the Critic](#claude-as-the-critic)). At most 16384 bytes once listed in the prompt. Ignored by `agy` |
| `critic.useTools` | `false` | | Boolean. Tells the `agy` Critic that it may use its installed MCP tools (see [Tools and instructions for the Critic](#tools-and-instructions-for-the-critic)). Ignored by `claude`, which uses `critic.extraAllowedTools` |
| `critic.instructions` | `""` | | String of at most 16384 bytes, added to the Critic prompt for `agy` and `claude`. A project file's value replaces the user file's. Not seen by roborev |
| `critic.backend` | `"auto"` | `PEERLOOP_CRITIC_BACKEND` | `auto` and `vendor-cli` run the Critic's CLI: `agy --mode plan [--model <m>] -p <prompt>`, or `claude` with `critic.provider` `anthropic`. `agy` is kept for existing config files and is rejected (exit `2`) together with `critic.provider` `anthropic` |
| `critic.withRoborev` | `false` | | Boolean. The code gate is run by `roborev review --local --wait --agent gemini` (`--agent claude-code` with `critic.provider` `anthropic`) instead of the Critic's CLI (see [Code gate with roborev](#code-gate-with-roborev)) |
| `critic.maxSnapshotFileBytes` | `65536` | | Bytes of each untracked file embedded in the code snapshot (all untracked files together are capped at 1 MiB, see Limits) |

Numeric values from environment variables and flags must be plain decimal digits: `1e3`, `0x10` or ` 5 ` exit `2`.

`critic` ignores `maxRounds`: each call is one pass. The skill's limit of 4 rounds per gate is fixed in the skill text, so changing `maxRounds` does not change it.

`builder.provider` must be a string and is unused for now. `builder.backend` and `critic.backend` must be `auto`, `vendor-cli` or `pi` (`critic.backend` also accepts `agy`, see the table; not together with `critic.provider` `anthropic`), and are otherwise unused for now, except that `pi` is rejected with exit `2` (not available yet) for a role the command needs: the Builder in `run`, the Critic in `run` and `critic`.

Before using them, `run`, `critic` and `clean` check the work directory and commit message paths and exit `2`, naming the config key, if either resolves outside the project (symlinks included) or to the project root itself, if the commit message target is a directory, or if it is a file tracked by git.

The only commands peerloop grants the Builder are `git status`, `git diff` and the test commands of npm, pnpm, cargo, go, pytest and `node --test`; add yours with `builder.extraAllowedTools`. A project's `.peerloop.json` can widen what the Builder is allowed to run, so read it before running peerloop in a repository you do not trust. It can also add text to the Critic prompt (`critic.instructions`) and tell the Critic to use its tools (`critic.useTools`, `critic.extraAllowedTools`).

Your own and the project's Claude Code settings (allow rules, hooks, default permission mode) apply on top of the tool lists peerloop passes, so the Builder may be able to run more than the list above. Headless `claude -p` applies a repository's `.claude/settings.json` without a trust prompt: run peerloop only in repositories you trust.

## Claude as the Critic

With `{ "critic": { "provider": "anthropic" } }`, every gate is reviewed by `claude` instead of `agy`, and `agy` is not needed on `PATH`. The Critic process gets only the `Read`, `Glob` and `Grep` tools, no MCP server and none of your Claude Code settings. It also runs without hooks, auto-memory, and `CLAUDE.md`, `AGENTS.md` and `.claude/rules` files, so that neither your setup nor the repository adds instructions to the review; the working-tree guard still applies. With `critic.withRoborev`, the code gate asks roborev for `--agent claude-code` instead of `gemini`.

`critic.extraAllowedTools` gives the Critic more to work with, in Claude Code's permission syntax:

```json
{ "critic": { "provider": "anthropic", "extraAllowedTools": ["Skill", "mcp__codegraph__codegraph_explore", "mcp__gitnexus__query", "Bash(graphify query:*)"] } }
```

- `Skill` lets it load your skills (a review skill, for example); `mcp__<server>__<tool>` allows one tool of an MCP server you have configured; `Bash(<command>:*)` allows one shell command, and a bare `Bash` any.
- When the list is not empty, the Critic loads your and the project's Claude Code settings and MCP servers, since they are what provides skills and tools. Hooks, auto-memory and `CLAUDE.md`, `AGENTS.md` and `.claude/rules` files stay excluded. What does reach the Critic: the names and descriptions of your skills, the instructions and tool lists of your MCP servers, and your settings' allow rules and permission mode, which can let it run more than the list. `git commit`, `git push`, `git reset` and `git clean` are disallowed as they are for the Builder.
- You choose what is safe: a tool that writes (some MCP tools do) is not blocked here. The working-tree guard still fails the run if a tracked or untracked file changes.

The Critic prompt then lists these tools, see the next section.

The Builder and the Critic are then the same model family, which makes the review less independent. Set `critic.model` to a different model from `builder.model` to reduce that.

## Tools and instructions for the Critic

The Critic prompt mentions tools only when you turn them on:

- **`claude`**, with a non-empty `critic.extraAllowedTools`: the prompt lists the allowed entries. Shell commands stay forbidden unless the list has a `Bash` or `Bash(...)` entry.
- **`agy`**, with `critic.useTools`: the prompt says it may use the MCP tools installed on the machine, a code graph for example. Shell commands stay forbidden and skills are not mentioned. What `agy` may actually use is whatever its own settings file allows (`permissions.allow`, for example `mcp(codegraph/codegraph_explore)`); peerloop never changes it. Allow the tools there first: in print mode, `agy` prints nothing at all once a tool is denied a permission, and the review then fails with exit `1` and `agy`'s own message.

In both cases the prompt tells the Critic to carry on without a tool that is missing or fails, so a review does not depend on any of them being installed. With `Skill` in the `claude` list, it also asks the Critic to load first a skill made for that kind of review, and not to use a code review skill on a spec or a plan. `agy` is not asked to load a skill, and its shell rule is not relaxed: both led it to commands its settings did not allow, and so to empty reviews (see [Limits](#limits)).

`critic.instructions` adds your own text to the prompt, for either CLI:

```json
{ "critic": { "instructions": "Load the code-review-excellence skill for code reviews. Query the code graph before reading files." } }
```

The prompt's own rules (read-only, only substantive issues justify `CHANGES_REQUIRED`, documented trade-offs, the `VERDICT:` line) are stated to take precedence over any loaded skill, over your instructions and over any other instruction the Critic was given (MCP servers, for example). With none of the three options set, the prompt is unchanged. roborev writes its own prompt and sees none of them.

## Code gate with roborev

With `{ "critic": { "withRoborev": true } }`, the code gate (`peerloop critic code`, and the `code` phase of `run`) is run by [roborev](https://www.roborev.io) instead of a direct call to the Critic's CLI. The spec and plan gates still use that CLI (`agy`, or `claude` with `critic.provider` `anthropic`).

```
roborev review --local --wait --agent gemini --dirty               # without --base
roborev review --local --wait --agent gemini --since=<fork point>  # with --base
```

- `gemini` is roborev's name for the agent that drives `agy`; with `critic.provider` `anthropic`, `--agent claude-code` is passed instead. `critic.model` is ignored at this gate: roborev refuses a model override with Antigravity.
- It is roborev's general code review. It does not check the code against the spec and plan, and which findings fail a review is roborev's rule (its own review guidelines, such as a `REVIEW.md`, apply).
- With `--base`, only committed work is reviewed. Uncommitted or untracked changes outside the work directory and the commit message file exit `2`: commit your fixes on the feature branch, then re-run the gate. That includes a new `.peerloop.json` (commit it, or set the option in `~/.config/peerloop/config.json`) and a review written with `--out` outside the work directory.
- Without `--base`, uncommitted and untracked files are reviewed, under git's ordinary ignore rules. With `manageGitExclude: false`, the work directory and `COMMIT_MSG` are part of the review unless you ignore them yourself.
- `--local` runs without roborev's daemon and stores nothing in its database, so roborev's agent hook does not pick the review up.
- `critic code` needs `roborev` on `PATH`, `run` needs `claude`, `agy` and `roborev`; `critic spec` and `critic plan` need `agy` only. With `critic.provider` `anthropic`, read `claude` for `agy`.
- roborev's exit code is not read as a verdict (a failed review exits `0`). A non-zero exit, or output without a verdict, is a runtime failure (exit `1`).

## It never commits

No peerloop step runs `git commit`, `git push`, `git reset` or `git clean`. In `run`, the Builder is also started with those four commands disallowed, and a changed `HEAD` after any Builder or Critic call fails the run. That `HEAD` check only detects a changed `HEAD` SHA. It cannot prevent a commit made indirectly (for example by a test script), and it does not see `git stash`, `git checkout -- <file>`, a commit made on another branch, or a push.

The Critic runs in `agy`'s plan mode, and is told not to leave it, run shell commands or edit files. One option relaxes the shell part of that instruction: with a `Bash` or `Bash(...)` entry in `critic.extraAllowedTools`, `claude` may run the listed commands. Plan mode is not a hard read-only sandbox: it left the working tree alone in one live run, which is an observation and not a guarantee. The actual check is the guard: any change to non-ignored files in the working tree or to `HEAD` during a review fails the run with exit `1`. The guard does not see pushes, edits to ignored files, anything outside the repository, `COMMIT_MSG` or the work directory (`.peerloop/`). An untracked nested git repository is covered through its own fingerprint (its `HEAD` and snapshot); one with no commits is listed as unreadable, so edits inside it are not seen.

## Limits

- The `agy` Critic was checked in one live run (spec, plan and code gates); the test suite is offline and uses stubs. `agy -p` ignores stdin, so the Critic has to read the code snapshot from the file named in the prompt (`.peerloop/context/code-snapshot.md`), which is git-ignored.
- The `claude` Critic and the tools prompt were checked in live runs on 2026-12-08, on one machine; the test suite uses stubs.
  - `claude`: spec and code gates with `Skill` allowed (at the code gate a code review skill was loaded and the verdict line kept; at the spec gate none fitted and none was used), a spec gate with tools that do not exist (not reported as an issue), and `critic.instructions` (followed). Before the settings that exclude them were added, `CLAUDE.md`, `AGENTS.md` and auto-memory reached the Critic; a probe afterwards found none of them. That exclusion relies on the Claude Code settings `claudeMdExcludes` and `autoMemoryEnabled`, and was not checked against other Claude Code versions.
  - `agy` with `critic.useTools`: spec and code gates end in a verdict with the final wording. With an earlier wording that allowed read-only shell commands and skills, `agy` ran `tsc`, was denied the permission, and printed nothing with exit `0`, twice. Whether it actually calls an MCP tool during a review was not measured.
- A Critic CLI that exits `0` with nothing on stdout fails the run with exit `1` and its stderr, instead of counting as a malformed review.
- With `critic.withRoborev`, roborev merges read permissions into `agy`'s settings file in your home directory (`~/.gemini/antigravity-cli/settings.json`). That is outside the repository, so the working-tree guard does not see it, and the review may fail where the home directory is read-only. One review took about four minutes at roborev's `fast` reasoning: raise `timeoutSeconds` if reviews time out.
- Code snapshot: each untracked file embeds at most `critic.maxSnapshotFileBytes`, and all untracked files together at most 1 MiB. Past that cap, files are listed with size and sha256 only, after one notice; the tracked diff is never capped. Whether an untracked file is executable is part of its listing, so `chmod +x` counts as a change.
- To fingerprint an untracked nested git repository, peerloop runs `git status` and `git diff` inside it, so that repository's own git configuration applies.
- A vendor CLI that writes more than 10 MiB to stdout is killed, and the call fails with exit `1`.
- The live-run check uses the pid recorded in the state file. A reused pid can make a dead run look alive; delete `.peerloop/state.json` (or run `peerloop clean --all`) if `run` refuses a run you know has ended.

## Development

```sh
npm install
npm test && npm run check && npm run build
```

## License

MIT
