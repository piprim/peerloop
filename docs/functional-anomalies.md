# Anomalies found while documenting

Code as of commit 0e13c6d.

## pipeline / Automated run

- The usage text lists `pi` among the backends without saying that `run` always refuses it ("the pi backend is not available yet") — src/cli/main.ts:24, src/core/adapters/detect.ts:21
- The live-run check trusts the process number recorded in the state file: a number reused by an unrelated process makes a dead run look alive, and `run` is refused until the state file is deleted (acknowledged in the README, "Limits") — src/cli/main.ts:82
- The plan-writing phase accepts an empty plan file, while the commit-message phase refuses an empty commit message — src/core/orchestrator.ts:128, src/core/orchestrator.ts:138
- The "unknown phase" check of the pipeline cannot be reached from the command line: `--from` is validated first, and a resumed phase is validated when the state file is read — src/core/orchestrator.ts:80, src/cli/main.ts:130, src/core/state-store.ts:21

## pipeline / Run status

- A `RUNNING` run is reported as "still running" on the sole evidence that a process with the recorded number exists: a number reused by an unrelated process, or a process owned by another user, counts as alive (acknowledged in the README, "Limits") — src/cli/main.ts:83, src/cli/main.ts:206
- `status` reads the run record without the path checks that `run`, `critic` and `clean` apply first, although those checks are described as running "before anything reads, writes or removes" the configured paths (reported by the Critic, checked) — src/cli/main.ts:59, src/cli/main.ts:194

## claude-code-plugin / Peerloop skill

- The skill asks the Builder to record a rejected suggestion of the `code` gate under `## Decision Log` in the plan, but with `critic.withRoborev` that gate passes neither the spec, nor the plan, nor the Decision Log instruction to roborev, so peerloop gives the record no effect there — skills/peerloop/SKILL.md:40, src/core/orchestrator.ts:52, src/core/adapters/roborev.ts:11, src/core/prompts.ts:32
- The skill's description announces a loop "ending with a drafted COMMIT_MSG and no commit", while its committing workflow has the work committed on a feature branch — skills/peerloop/SKILL.md:3, skills/peerloop/SKILL.md:24
- The skill's git prohibitions (no commit on the base branch, no merge, no push, reset or clean) are text only: the `critic` command checks the tree and `HEAD` during a pass, never between two passes, and does not start the Builder, whereas `run` starts its Builder with `git commit`, `git push`, `git reset` and `git clean` disallowed (`git merge` is not in that list) — skills/peerloop/SKILL.md:64, src/core/orchestrator.ts:37, src/core/adapters/vendor-cli.ts:14

## review / Critic pass

- The `--out` location of the review is written without any of the checks applied to `paths.workDir` and `paths.commitMsgFile`: it may resolve outside the project, and an existing file there (the spec, a source file) is overwritten — src/core/orchestrator.ts:44, src/core/orchestrator.ts:46, src/cli/main.ts:187
- A Critic reply that is malformed twice is turned into `CHANGES_REQUIRED` with no message or log line: the caller cannot tell it from a real verdict, and the first malformed reply is discarded — src/core/orchestrator.ts:69, src/core/orchestrator.ts:74
- The usage text lists `pi` among the backends although `critic` always refuses it for the Critic — src/cli/main.ts:24, src/core/adapters/detect.ts:21
- A `--plan` option given at the `spec` gate is accepted and silently unused: the file is not checked and the spec prompt does not name it — src/cli/main.ts:178, src/cli/main.ts:179, src/core/prompts.ts:18
- `criticPass` returns `reviewMarkdown` and `durationMs`, which no caller reads — src/core/orchestrator.ts:47, src/core/types.ts:55

## review / Code snapshot

- The Status section is built without `--untracked-files=all`, unlike the clean-tree check: with `status.showUntrackedFiles=no` in the user's git configuration it omits new files, which the snapshot nevertheless embeds further down — src/core/git-snapshot.ts:125, src/core/git-snapshot.ts:115
- `critic.maxSnapshotFileBytes` accepts any positive integer although a value above the fixed 1 MiB total cap can never take effect; nothing warns about it — src/core/config.ts:66, src/core/git-snapshot.ts:50, src/core/git-snapshot.ts:82
- The tracked diff is announced as never capped, but git's output is read through a 256 MiB buffer: a larger diff fails the pass with a raw runtime error — src/core/git-snapshot.ts:13, src/core/git-snapshot.ts:127
- Once the cap is reached, the notice flag is set before the checksum of the first capped file is computed: if that file is unreadable, the "Snapshot cap reached" notice is lost and never shown for the later files (reported by the Critic, checked) — src/core/git-snapshot.ts:79, src/core/git-snapshot.ts:80, src/core/git-snapshot.ts:102

## review / Roborev code gate

- With `critic.withRoborev`, the Builder of `run` is still told to record a rejected suggestion under `## Decision Log` at the `code` gate, but the roborev call carries no spec, plan or Decision Log instruction, so the record has no effect on the next roborev round — src/core/prompts.ts:44, src/core/prompts.ts:51, src/core/adapters/roborev.ts:11, src/core/orchestrator.ts:58
- `critic code` with `critic.withRoborev` still requires `--spec` and an existing plan file, although neither is passed to roborev — src/cli/main.ts:174, src/cli/main.ts:179, src/core/orchestrator.ts:52
- `critic.model` is silently ignored at the roborev code gate: the arguments never carry it (acknowledged in the README, "Code gate with roborev") — src/core/adapters/roborev.ts:11
- `run` with `critic.withRoborev` requires `agy` on `PATH` even when started with `--from code` or later, where no phase calls `agy` — src/cli/main.ts:108, src/core/orchestrator.ts:52
- The guard skips its after-review fingerprint comparison whenever the wrapped call throws, so a tree change made by a roborev review that fails or times out is not detected (the same holds on the `agy` path); and because the roborev output is also parsed inside the guarded call, an unknown or missing verdict skips the comparison too, unlike on the `agy` path, where the verdict is parsed after the guard (reported by the Critic, checked) — src/core/orchestrator.ts:39, src/core/orchestrator.ts:40, src/core/orchestrator.ts:58, src/core/orchestrator.ts:68, src/core/adapters/roborev.ts:28, src/core/adapters/roborev.ts:32, src/core/adapters/roborev.ts:37, src/core/adapters/vendor-cli.ts:108

## review / No-commit and read-only guard

- The `HEAD` comparison after a Builder step is skipped when the Builder call throws (failure, timeout, stdout overflow, interruption): a commit made during that step is not reported — src/core/orchestrator.ts:95, src/core/orchestrator.ts:96, src/core/adapters/vendor-cli.ts:49
- The fingerprint comparison after a review is skipped when the reviewer call throws (failure, timeout, stdout overflow, interruption, and for roborev an unknown or missing verdict, parsed inside the guarded call): a tree change made during that review is not reported — src/core/orchestrator.ts:39, src/core/orchestrator.ts:40, src/core/orchestrator.ts:58, src/core/adapters/roborev.ts:37, src/core/adapters/vendor-cli.ts:49
- `builder.extraAllowedTools` is only checked to be an array of strings and is appended to the allowed list as is: an entry can name one of the four disallowed git commands, and the outcome is left to the `claude` CLI — src/core/config.ts:81, src/core/adapters/vendor-cli.ts:36, src/core/adapters/vendor-cli.ts:37
- The `write-commit-msg` step is told to edit no other file and to stage nothing, but only the `HEAD` check and the existence and non-emptiness of the commit message file are verified afterwards — src/core/prompts.ts:53, src/core/orchestrator.ts:101, src/core/orchestrator.ts:137, src/core/orchestrator.ts:138
- The guard error always blames the Critic ("critic modified the working tree") although the fingerprint cannot tell who changed the tree — src/core/orchestrator.ts:40
- A fully embedded untracked text file is fingerprinted through its fenced block, which adds a final newline when the content has none: adding or removing the trailing newline of such a file leaves the fingerprint unchanged, so the guard does not see it (reported by the Critic, checked) — src/core/git-snapshot.ts:37, src/core/git-snapshot.ts:95, src/core/git-snapshot.ts:151
- The fingerprint holds `git status` letters and a diff against `HEAD`, never the index content: staging or unstaging part of a file that keeps both staged and unstaged changes is not seen by the guard (reported by the Critic, checked) — src/core/git-snapshot.ts:125, src/core/git-snapshot.ts:127

## setup / Configuration

- Unknown keys in a configuration file are merged and never validated: a misspelt setting is silently ignored — src/core/config.ts:30, src/core/config.ts:57
- `paths.workDir` only has to be a relative path inside the project and outside `.git`: an existing project directory (for example `src`) is accepted, and `clean --all` then removes it recursively — src/core/config.ts:89, src/core/config.ts:91, src/cli/main.ts:219, src/cli/main.ts:220
- `paths.commitMsgFile` is only protected when the file is tracked by git: an existing untracked or ignored file is accepted, then deleted by `clean --all` and at the `commit-msg` phase of `run` — src/cli/main.ts:78, src/cli/main.ts:219, src/core/orchestrator.ts:136
- `paths.planSuffix` is only checked to be a non-empty string and is appended as is to the spec path, once a trailing `.md` is stripped: it can make the default plan path point anywhere — src/core/config.ts:82, src/core/config.ts:120
- `status` reads the configured work directory without the on-disk path checks applied by `run`, `critic` and `clean` — src/cli/main.ts:194, src/cli/main.ts:60
- `builder.provider` and `critic.provider` are validated but read nowhere, and `builder.backend` and `critic.backend` have no effect beyond the `pi` refusal (acknowledged in the README, "Configuration") — src/core/config.ts:78, src/core/adapters/detect.ts:20
- `ensureLocalExclude` only appends: after `paths.workDir` or `paths.commitMsgFile` is changed, the earlier entries stay in `info/exclude` — src/core/git-snapshot.ts:165, src/core/git-snapshot.ts:169
- `.peerloop.json` is resolved against the current directory, while the git check only requires being inside a work tree: run from a sub-directory, the project file at the repository root is not read and the work directory is created in the sub-directory — src/core/config.ts:104, src/core/git-snapshot.ts:22
- The tracked-file check on `paths.commitMsgFile` passes the configured path as is to `git ls-files`, which does not follow symlinks, while the other path checks resolve them: a draft path that reaches a tracked file through a symlinked directory passes, and that file is then deleted by `clean --all` and by the `commit-msg` phase (reported by the Critic, checked) — src/cli/main.ts:78, src/cli/main.ts:67, src/cli/main.ts:220, src/core/orchestrator.ts:136

## setup / Cleanup

- `clean` removes the configured locations recursively with no check of what they hold: with `paths.workDir` set to an existing project directory, `clean --all` deletes it and plain `clean` deletes its `reviews` and `context` sub-directories; an untracked file configured as `paths.commitMsgFile` is deleted by `clean --all` — src/cli/main.ts:219, src/cli/main.ts:220, src/core/config.ts:91
- `clean` never reads the state file: it runs while a `RUNNING` run is alive and removes the reviews, the code snapshot and, with `--all`, the state file under it, whereas `run` checks for a live run — src/cli/main.ts:215, src/cli/main.ts:93
- Plain `clean` keeps `state.json`, whose `lastReviewPath` then points to a removed file that `status` still prints — src/cli/main.ts:219, src/cli/main.ts:204
- `clean` asks for no confirmation and prints nothing, whether or not anything was removed (`rm` with `force`) — src/cli/main.ts:220, src/cli/main.ts:221

## setup / Technical failures

- `PEERLOOP_DEBUG` is tested for truthiness as a string: any non-empty value enables full traces, `0` and `false` included — src/cli/main.ts:266
- `-h` is accepted as the first argument only; after a command it is an unknown option and a usage error, while `--help` is accepted in both places — src/cli/main.ts:226, src/cli/main.ts:233
- `main` installs SIGINT and SIGTERM handlers for every command, which replace the default termination, but `status` and `clean` never read the abort signal: an interruption is ignored until they finish — src/cli/main.ts:261, src/cli/main.ts:262, src/cli/main.ts:250, src/cli/main.ts:253
- On timeout, overflow or interruption only the direct child process is signalled: grandchildren started by a vendor CLI may be left running (acknowledged in a code comment) — src/core/adapters/vendor-cli.ts:56
- An oversized prompt is thrown as a plain `Error`, so it ends with exit code 1 and not as a usage or configuration error — src/core/prompts.ts:12, src/cli/main.ts:267
