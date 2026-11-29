# peerloop

Adversarial Spec → Plan → Code generator-critic loops between Claude and Gemini, stopping cleanly before `git commit`.

You write the spec. Claude (the Builder) and Gemini (the Critic, read-only) then work through three review gates: spec, plan and code. The Critic must approve each one, within a maximum number of rounds. The run ends with a drafted `COMMIT_MSG`; you review and commit.

> **Not yet verified against a running `gemini`.** The Gemini CLI flags were checked against upstream documentation and source, and the test suite is offline (it uses stubs). Two real runs are the outstanding check: `peerloop critic spec --spec <file>`, and `peerloop critic code --spec <file>` with one tracked edit and one new untracked file in the tree. For the second, confirm that the review cites the diff, and watch whether Gemini tries to leave plan mode.

## Requirements

- `claude` and `gemini` on `PATH`, installed and authenticated (`critic` alone needs only `gemini`).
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

### With Nix

```sh
nix run git+https://github.com/piprim/peerloop -- --help
nix profile install git+https://github.com/piprim/peerloop
```

`nix develop` gives a shell with Node and `tsc`.

### As a Claude Code plugin

The repository is its own single-plugin marketplace. In Claude Code:

```
/plugin marketplace add https://github.com/piprim/peerloop
/plugin install peerloop@peerloop
```

This route has not been exercised end to end yet.

To try it from a clone instead:

```sh
claude --plugin-dir <path-to-clone>
```

The plugin provides the `peerloop` skill: your interactive Claude Code session is the Builder and calls `peerloop critic` for each gate. No build is needed.

## Usage

```
peerloop run <spec> [--plan <file>] [--max-rounds <n>] [--from <phase>] [--backend <b>]
peerloop run --resume [--max-rounds <n>] [--backend <b>]
peerloop critic <spec|plan|code> --spec <file> [--plan <file>] [--round <n>] [--out <file>] [--backend <b>]
peerloop status
peerloop clean [--all]
```

- **`run`** drives the whole pipeline with headless `claude` and `gemini`. Phases: `spec`, `plan-gen`, `plan`, `exec`, `code`, `commit-msg`. `--from` starts at a later phase; `--resume` restarts the recorded phase of the last run at round 1. The plan path defaults to the spec path with `.md` replaced by `-plan.md`.
- **`critic`** runs one read-only review pass and prints the path of the review file (default `.peerloop/reviews/<phase>-round-<n>.md`). The `plan` and `code` phases need the plan file to exist. `peerloop-critic` is a shorthand for it.
- **`status`** shows the state of the last `run` (`critic` does not record state).
- **`clean`** removes the reviews and code snapshot. `--all` removes the whole work directory and `COMMIT_MSG`. Neither deletes the spec or plan.

`--backend` accepts `auto`, `vendor-cli` or `pi`. The Pi backend is not available yet: `run` and `critic` reject `pi` with exit `2`.

## Exit codes

| Code | Meaning |
|------|---------|
| `0` | Success, or approved |
| `1` | Runtime failure: a vendor CLI failed or timed out, `HEAD` changed, or the Critic changed the working tree |
| `2` | Usage or config error, missing file or binary, not a git repository with a commit |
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
| `timeoutSeconds` | `600` | `PEERLOOP_TIMEOUT_SECONDS` | Limit for one Critic call |
| `manageGitExclude` | `true` | | Add the work directory and commit message file to git's local `info/exclude` |
| `paths.planSuffix` | `"-plan.md"` | | Suffix of the default plan path |
| `paths.workDir` | `".peerloop"` | | Transient files. Relative path inside the project, outside `.git` |
| `paths.commitMsgFile` | `"COMMIT_MSG"` | | Relative path inside the project |
| `builder.model` | `""` (CLI default) | `PEERLOOP_BUILDER_MODEL` | Passed to `claude --model` |
| `builder.timeoutSeconds` | `3600` | `PEERLOOP_BUILDER_TIMEOUT_SECONDS` | Limit for one Builder step |
| `builder.extraAllowedTools` | `[]` | | Added to the Builder's `--allowedTools`, e.g. `["Bash(make test:*)"]` |
| `critic.model` | `""` (CLI default) | `PEERLOOP_CRITIC_MODEL` | Passed to `gemini -m` |
| `critic.maxSnapshotFileBytes` | `65536` | | Bytes of each untracked file embedded in the code snapshot |

`critic` ignores `maxRounds`: each call is one pass. The skill's limit of 4 rounds per gate is fixed in the skill text, so changing `maxRounds` does not change it.

`builder.provider`, `builder.backend`, `critic.provider` and `critic.backend` are accepted and unused for now.

The only commands peerloop grants the Builder are `git status`, `git diff` and the test commands of npm, pnpm, cargo, go, pytest and `node --test`; add yours with `builder.extraAllowedTools`. A project's `.peerloop.json` can widen what the Builder is allowed to run, so read it before running peerloop in a repository you do not trust.

Your own and the project's Claude Code settings (allow rules, hooks, default permission mode) apply on top of the tool lists peerloop passes, so the Builder may be able to run more than the list above. Headless `claude -p` applies a repository's `.claude/settings.json` without a trust prompt: run peerloop only in repositories you trust.

## It never commits

No peerloop step runs `git commit`, `git push`, `git reset` or `git clean`. In `run`, the Builder is also started with those four commands disallowed, and a changed `HEAD` after any Builder or Critic call fails the run. That `HEAD` check only detects a changed `HEAD` SHA. It cannot prevent a commit made indirectly (for example by a test script), and it does not see `git stash`, `git checkout -- <file>`, a commit made on another branch, or a push.

The Critic runs in Gemini's plan mode, and is told not to leave it, run shell commands or edit files. Plan mode is not a hard read-only sandbox: in a headless run Gemini approves its own request to exit plan mode and then runs in YOLO mode, so a single model decision gives the Critic every tool. Any change to non-ignored files in the working tree or to `HEAD` during a review fails the run with exit `1`. The guard does not see pushes, edits to ignored files, anything outside the repository, `COMMIT_MSG`, the work directory (`.peerloop/`), or untracked nested git repositories.

## Development

```sh
npm install
npm test && npm run check && npm run build
```

## License

MIT
