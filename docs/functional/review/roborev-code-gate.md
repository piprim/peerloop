# Roborev code gate

## What it does

When the option `critic.withRoborev` is turned on, the code gate is carried out by the roborev tool instead of a direct call to `agy`. This applies to `peerloop critic code` and to the `code` phase of an automated run; the `spec` and `plan` gates are not affected. The review is then roborev's own general code review: the README says "it does not check the code against the spec and plan, and which findings fail a review is roborev's rule". peerloop only starts roborev, reads its verdict, keeps the text of the review, and checks that nothing in the project changed meanwhile. When a base is named, only committed work is reviewed, and the gate refuses to run while uncommitted changes remain.

## How it works

**Turning it on.** The option is a yes/no value, off by default, set in the user's configuration file or in the project's one, which wins. It has no environment variable and no command option.

**What is needed.** With the option on:

- `peerloop critic code` needs `roborev` installed, and not `agy`;
- `peerloop critic spec` and `peerloop critic plan` need `agy` only, as usual;
- `peerloop run` needs `claude`, `agy` and `roborev`, whatever the phase it starts from.

The `critic code` command still requires the specification to be given and to exist, and the plan file to exist, at the location given or at the one derived from the specification, although roborev is given neither.

**What roborev reviews.**

| Situation | What is reviewed |
|---|---|
| No base named: `critic code` without `--base`, and always in an automated run | The work that is not committed yet, new files included, under git's ordinary ignore rules. |
| A base named: `critic code --base <ref>` | The commits made since the current branch left the base, and nothing else. |

With a base, uncommitted work would escape the review. The gate therefore refuses to run while any changed file, or any new file that git does not ignore, remains outside the working folder and the commit message draft, and asks for the changes to be committed first. The README points out that this includes a new project configuration file, and a review written with `--out` outside the working folder.

Without a base, the README notes one consequence of another option: when peerloop is told not to make git ignore its working files, "the work directory and `COMMIT_MSG` are part of the review unless you ignore them yourself".

**How roborev is run.** According to the README: with the agent that drives `agy`; without roborev's background service; and storing nothing in roborev's own database, "so roborev's agent hook does not pick the review up". peerloop waits for the review to end.

**What is not passed on.** roborev receives no request written by peerloop. Compared with a code gate carried out by `agy` (see the Critic pass sheet):

- no specification, no plan, no code snapshot, no round number;
- no instruction about the Decision Log: a suggestion that the Builder rejected and recorded there is not brought to roborev's attention by peerloop, although the Builder is still told to record it (anomaly);
- the model configured for the Critic is ignored at this gate, without notice; the README says "roborev refuses a model override with Antigravity".

**Reading the verdict.** roborev's output is expected to hold one line giving the verdict as a value, followed by the review as text.

| roborev's verdict | Outcome of the gate |
|---|---|
| `pass` | Approved |
| `fail` | Changes required |
| any other value | The gate fails with an error |
| no verdict line at all | The gate fails with an error that quotes the end of roborev's output |

The verdict is not read from the text of the review, which may itself quote a verdict line, nor from the way roborev ends: the README says "a failed review exits `0`". roborev is asked once only: unlike `agy`, it is not asked a second time when its answer cannot be read, and an unreadable answer is a failure, never a "changes required".

**The review file.** The text that follows the verdict line is written to the review file, at the same location as for any Critic pass. The review file then carries neither the verdict line nor what came before it. If nothing follows the verdict line, the whole output is written instead, verdict line included.

**After the verdict.** Everything goes on as for any code gate. The `critic` command prints the location of the review and ends with exit code 0 (approved) or 10 (changes required). In an automated run, the Builder is given the review and fixes, and a new round starts, within the round limit.

**Read-only check.** As for any review, the state of the project is compared before and after: a changed project file or a new commit during the review fails the gate. The comparison after the review is made only once roborev has ended normally with a `pass` or `fail` verdict: when roborev fails, runs out of time or gives no readable verdict, the gate fails for that reason and a change made to the project meanwhile is not reported (anomaly). The README warns of something this check cannot see: roborev "merges read permissions into `agy`'s settings file in your home directory", which is outside the project, "and the review may fail where the home directory is read-only".

**Time limit.** The review is subject to the same time limit as a request to the Critic, 600 seconds unless configured otherwise. The README reports that "one review took about four minutes" and advises to "raise `timeoutSeconds` if reviews time out".

**The code gate with roborev**

```mermaid
flowchart TD
    A[Code gate, option on] --> B{Base named?}
    B -->|no| D[roborev reviews the uncommitted work]
    B -->|yes| C{Uncommitted or new files left?}
    C -->|yes| X([Refused: commit first, exit code 2])
    C -->|no| E[roborev reviews the commits since the base]
    D --> G{Verdict given by roborev}
    E --> G
    G -->|other value, none, or roborev failed| Z([Failure, no review file])
    G -->|pass or fail| F{Did the project change during the review?}
    F -->|yes| Y([Failure: critic modified the working tree, no review file])
    F -->|no, verdict pass| H([Approved, review file written])
    F -->|no, verdict fail| I([Changes required, review file written])
```

## Data and life cycles

- **The option**: on or off, read from the configuration each time a command runs. It has no other state.
- **The review**: one file per round, as for any Critic pass, holding roborev's text without its verdict line, or the whole output when no text follows that line.
- **No code snapshot** is written at this gate.

Nothing is kept by peerloop about roborev between two rounds.

## Interactions with the rest of the system

- **Critic pass**: the roborev review takes the place of the request to `agy` at the code gate; the checks before the review, the review file and the exit codes are those of the Critic pass.
- **Automated run**: its `code` phase uses roborev when the option is on, always without a base; the run then requires `roborev` in addition to `claude` and `agy`.
- **Peerloop skill**: in a committing workflow it names the base branch, so the session must commit its fixes before each round of the code gate.
- **Code snapshot**: not used at this gate.
- **No-commit and read-only guard**: the same check surrounds the roborev review.
- **Configuration**: the option itself, the time limit, the location of the working folder and of the commit message draft, the option that makes git ignore the working files.
- **roborev**: an outside tool, which finds and drives the reviewing agent itself. Its own review guidelines apply; the README gives "a `REVIEW.md`" as an example.

## Business error cases

Error messages are printed with the prefix `peerloop: `.

| Case | Rule not met | What the user sees |
|---|---|---|
| The option is given a value that is not yes or no | The option is a yes/no value | `invalid config: critic.withRoborev must be a boolean`, exit code 2 |
| `roborev` is not installed | The tool must be installed when the option is on | `not found on PATH: roborev`, exit code 2 (in an automated run, the message lists every missing tool) |
| A base is named and a changed file, or a new file that git does not ignore, remains outside the working folder and the commit message draft | With a base, only committed work is reviewed | `critic.withRoborev with --base reviews committed work only: commit your changes on the feature branch, then re-run`, exit code 2 |
| roborev gives a verdict other than `pass` or `fail` | The verdict must be one of the two | `roborev returned an unknown verdict: <value>`, exit code 1 |
| roborev's output holds no verdict | A verdict is required | `roborev printed no verdict: <end of the output>`, exit code 1 |
| roborev itself ends in failure | The review must complete | `roborev exited with code <n>: <detail>`, exit code 1 |
| The review takes longer than the time limit | A review must end within the limit | `roborev timed out after <n>s`, exit code 1 |
| A project file was changed, or a commit was made, during the review | Nothing may change during a review | `critic modified the working tree`, exit code 1 |
| A model is configured for the Critic | — | Nothing: the setting is ignored at this gate, without notice |

In an automated run, the first two cases stop the command before the run starts, and nothing is recorded; the third cannot happen, since a run never names a base; the failures that occur during the review (unknown or missing verdict, roborev's own failure, time limit, change during the review) end the run, which is recorded as failed (see the Automated run sheet).

## User entry points

- The configuration key `critic.withRoborev`, set to true in `~/.config/peerloop/config.json` or in the project's `.peerloop.json`.
- `peerloop critic code --spec <file>`, with or without `--base <ref>`.
- The `code` phase of `peerloop run`.
