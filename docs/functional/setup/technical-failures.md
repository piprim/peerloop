# Technical failures

## What it does

peerloop relies on three outside tools, `claude`, `agy` and `roborev`, that can be missing, fail, take too long or be interrupted. All commands handle these failures in the same way: the command stops, prints a message saying what happened, and ends with an exit code that tells the kind of outcome. git, which peerloop also uses, is not handled this way (see below). A failure is never turned into a verdict, and nothing is tried a second time. In an automated run, the failure is also written in the run record, so that the run can be resumed.

## How it works

**Exit codes.** Every command ends with one of these codes, listed in the README:

| Code | Meaning |
|---|---|
| 0 | Success, or approved |
| 1 | Failure while working: a tool failed, ran out of time or wrote too much; a commit was made during a Builder step; something changed during a review; the Builder did not produce the expected file |
| 2 | Refused before working: wrong usage, invalid configuration, missing file or tool, location not acceptable, another run alive, not a git repository |
| 10 | Changes required (`critic`) |
| 20 | Escalated: a gate was not approved within the round limit (`run`) |
| 130 | Interrupted |

A failure that peerloop did not foresee, for instance a git command that fails in the middle of the work, ends with code 1 and the raw message of the failure.

**Messages.** An error is printed as a message starting with `peerloop: `, on the error output. It is usually one line; when it quotes the end of what a tool reported, it may span several lines. Results (the location of a review, the status lines, the end of a run) are printed on the standard output, without that prefix. A usage error is followed by the usage text.

**Full details.** When the environment variable `PEERLOOP_DEBUG` is set, the error is printed in full, with its technical trace, in place of that message and without the prefix. The README says to "set `PEERLOOP_DEBUG=1`"; any non-empty value turns it on, `0` included (anomaly).

**The usage text.** `peerloop --help`, `peerloop -h`, or `--help` after a command print the usage text and end with code 0. The short form `-h` is accepted only as the first word, before any command, and whatever follows it is then ignored; after a command it is refused as an unknown option (anomaly). After a command, `--help` is only honoured once the options have been accepted: given together with a badly written option, the command is refused. A missing or unknown command, or a badly written option (an unknown option, an option without the value it needs, a yes/no option given a value), prints a message, then the usage text, and ends with code 2.

**Missing tools.** Before starting, a command checks that the tools it needs are installed:

| Command | Tools required |
|---|---|
| `run` | `claude` and `agy`, plus `roborev` when the roborev code gate is on |
| `critic` | `agy`, or `roborev` alone at the code gate when the roborev code gate is on |
| `status`, `clean` | none |

All the missing ones are named in a single message. Nothing checks at that point that a tool is signed in or working: that shows only when it is used.

**A tool that fails.** When a tool ends in failure, the command stops with a message that gives the name of the tool, how it ended, and the end of what the tool itself reported. A sign-in problem, a network problem or an unavailable service of a tool appear in this form: peerloop does not tell them apart.

**Time limits.** Each call to a tool has a limit:

- one request to the Critic, or one roborev review: 600 seconds unless configured otherwise;
- one Builder step: 3600 seconds unless configured otherwise.

When the limit is reached, the tool is told to stop, and is stopped by force if it has not ended two seconds later. The command then fails. The limit applies to each call, not to the command as a whole: a run or a pass made of several calls can last longer.

**Too much output.** A tool that prints more than 10 MiB on its standard output is stopped the same way; what it prints on its error output is not limited, and the command fails (README, "Limits").

**Interruption.** When the user interrupts `run` or `critic` (Ctrl-C, or a request to terminate), the tool that is working is stopped as above, no further step starts, and the command ends with `interrupted` and code 130. `status` and `clean` do not react to an interruption: they carry on to their end (anomaly).

Only the tool started by peerloop is told to stop. Programs that this tool started itself may go on (anomaly).

**git.** The rules above concern `claude`, `agy` and `roborev`. git is used differently:

- it is not part of the check for missing tools: when git is not installed, `run` and `critic` answer that the folder "must be a git repository with at least one commit";
- its calls have no time limit and are not stopped by an interruption, which takes effect once they have ended;
- when a git call fails in the middle of the work, the command ends with code 1 and the raw message of that failure.

**No second try.** A failed, timed-out or interrupted call is never repeated by peerloop. The only repeated request is the one made to `agy` when its reply has no clear verdict, which is not a failure (see the Critic pass sheet).

**What a failure leaves behind.**

- With `critic`: no review file and no verdict. The command can simply be run again.
- With `run`, once the run has started: the run record says `FAILED`, or `INTERRUPTED` after an interruption, with the phase and round reached. `peerloop run --resume` restarts that phase. If the record itself cannot be written, the original error is still the one reported.
- With `run`, when the command is refused before the run starts (code 2): nothing is recorded, and an earlier record is left as it was.
- In every case, the files of the project are left as they are at the moment of the failure: nothing is undone.

**From a tool call to an exit code**

```mermaid
flowchart TD
    A[A command calls claude, agy or roborev] --> B{Tool installed?}
    B -->|no| C([not found on PATH, code 2])
    B -->|yes| D[The tool works]
    D --> E{How does it end?}
    E -->|normally| F[The command goes on]
    E -->|it fails| G([tool exited with code n, code 1])
    E -->|time limit reached| H([tool timed out, code 1])
    E -->|more than 10 MiB on standard output| I([tool wrote more than ..., code 1])
    E -->|the user interrupts| J([interrupted, code 130])
```

## Data and life cycles

Failures have no data of their own. In an automated run, a failure moves the run record from `RUNNING` to `FAILED` or `INTERRUPTED` (see the Automated run sheet); `critic`, `status` and `clean` record nothing.

## Interactions with the rest of the system

- **Automated run**: every Builder step and every review is a tool call subject to these rules; a failure ends the run, which can be resumed.
- **Critic pass** and **Roborev code gate**: a failed review gives no verdict and no review file.
- **No-commit and read-only guard**: its two failures (a commit during a Builder step, a change during a review) end with code 1 like the others; its checks are not made when the tool call itself failed.
- **Run status**: shows `FAILED` or `INTERRUPTED` after such a failure, and ends with code 0 whatever the status shown.
- **Configuration**: the two time limits; an invalid configuration is a refusal with code 2.

## Business error cases

Error messages are printed with the prefix `peerloop: `.

| Case | Rule not met | What the user sees |
|---|---|---|
| No command is given | A command is required | `missing command`, followed by the usage text, exit code 2 |
| The command is not `run`, `critic`, `status` or `clean` | A known command | `unknown command: <name>`, followed by the usage text, exit code 2 |
| An option is badly written: unknown (`-h` after a command included), without the value it needs, or a yes/no option given a value | Only the options of the command, correctly written, are accepted | A message naming the option, followed by the usage text, exit code 2 |
| `claude`, `agy` or `roborev` is required and not installed | The tools must be installed | `not found on PATH: <names>`, exit code 2 |
| A tool cannot be started | The tool must be runnable | `cannot run <tool>: <reason>`, exit code 2 when it is not found, otherwise 1 |
| The project folder disappeared while the command was working | The folder must exist | `working directory does not exist: <folder>`, exit code 2 |
| A tool ends in failure | The tool must complete | `<tool> exited with code <n>: <end of what the tool reported>`, or `<tool> was killed by <signal>: ...`, exit code 1 |
| A tool exceeds its time limit | One call must end within its limit | `<tool> timed out after <n>s`, exit code 1 |
| A tool prints more than 10 MiB on its standard output | Standard output is limited | `<tool> wrote more than 10485760 bytes to stdout`, exit code 1 |
| The user interrupts `run` or `critic` | — | `interrupted`, exit code 130 |
| The user interrupts `status` or `clean` | — | Nothing: the command carries on to its end (anomaly) |

## User entry points

- The exit code of every command.
- The error line printed by every command.
- `PEERLOOP_DEBUG`: set it to see errors in full.
- `peerloop --help`, `peerloop -h`, `peerloop <command> --help`: the usage text.
- The time limits: `timeoutSeconds` and `builder.timeoutSeconds` in the configuration, or `PEERLOOP_TIMEOUT_SECONDS` and `PEERLOOP_BUILDER_TIMEOUT_SECONDS`.
- `peerloop run --resume`: continue an automated run after a failure or an interruption.
