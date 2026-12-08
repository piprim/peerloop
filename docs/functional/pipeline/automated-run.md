# Automated run

## What it does

The automated run takes a specification file through the whole chain without anyone at the keyboard: review of the specification, writing and review of a plan, implementation, review of the code, and drafting of a commit message. Two automated roles do the work: the Builder (the `claude` tool), which writes and fixes, and the Critic (the `agy` tool), which reviews without changing anything. Each of the three reviews is a gate: the run goes on only when the Critic approves, and it stops ("escalates") when a gate is still not approved after the maximum number of rounds, 4 by default. The run never commits: it ends with a drafted commit message, and, as the README puts it, "you review and commit".

## How it works

**Before starting.** The command checks, in this order, and stops at the first failure:

1. at most one specification file is given;
2. the current directory is a git repository with at least one commit;
3. the configuration is valid (see the Configuration sheet);
4. the tools it needs are installed: `claude` and `agy`, plus `roborev` when the roborev code gate is switched on;
5. the working folder and the commit message file are in acceptable places (see the Configuration sheet);
6. no other run is still alive in this project;
7. the specification file exists;
8. the plan file exists, when the run starts at the plan gate or later.

Unless told otherwise by the configuration, it then makes sure git ignores the working folder and the commit message file, for this copy of the repository only.

**The plan file.** Its location is the one given with `--plan`. Otherwise it is derived from the specification: the `.md` ending is removed and the configured plan suffix is added, `-plan.md` by default (`docs/x.md` gives `docs/x-plan.md`). A specification whose name does not end in `.md` simply gets the suffix added.

**The six phases**, always in this order:

| Phase | Who acts | What happens | What lets the run go on |
|---|---|---|---|
| `spec` | Critic, then Builder | The Critic reviews the specification. | The Critic approves. |
| `plan-gen` | Builder | The Builder writes the plan, and is told not to implement anything yet. | The plan file exists, and differs from the plan that was there before, if there was one. An empty plan file is accepted (anomaly). |
| `plan` | Critic, then Builder | The Critic reviews the plan against the specification. | The Critic approves. |
| `exec` | Builder | The Builder implements the plan, with tests, and is told to make them pass. | The Builder finishes. |
| `code` | Critic, then Builder | The Critic reviews the code changes against the specification and the plan. With the roborev code gate switched on, roborev carries out its own general code review instead, without the specification or the plan. | The Critic approves. |
| `commit-msg` | Builder | Any commit message file left by an earlier run is deleted, then the Builder writes a new one. | The commit message file exists and is not empty. |

**A gate, round by round.** The Critic reviews and gives a verdict, approved or changes required. The review is kept in a file. If changes are required and the round limit is not reached, the Builder is given the review and fixes: the specification at the `spec` gate; the plan, and the specification if needed, at the `plan` gate; the code and the tests at the `code` gate, after which it runs the tests again. Then a new round starts. The Builder may reject a remark of the Critic; it is told to write the reason in a "Decision Log" section: of the specification at the `spec` gate, of the plan or the specification at the `plan` and `code` gates. The Critic is told to respect what is recorded there unless it introduces a concrete bug or a security flaw. A Critic reply with no clear verdict is asked for once more, then counted as "changes required" (see the Critic pass sheet). With the roborev code gate switched on, the code gate has no such second request: a roborev reply without a verdict fails the run.

The specification written by the human can therefore be edited by the Builder during all three gates: to fix it at the `spec` and `plan` gates, and to record a rejected remark at the `plan` and `code` gates. The plan can likewise be edited at the `plan` and `code` gates.

**The round limit.** When the Critic still requires changes at the round that equals the limit, the run stops there: no further fix is attempted, the run is recorded as escalated, and the command prints which gate failed, after how many rounds, and where the last review is. The limit is 4 unless the configuration or `--max-rounds` says otherwise; it must be a whole number greater than zero.

**What the code gate reviews.** In an automated run, the code gate looks at everything in the project that is not committed yet, new files included, whether or not this run produced it (see the Code snapshot sheet).

**The commit message.** The Builder is asked for a subject line of at most 72 characters, a blank line, then a body saying what changed and why, and is told to touch nothing else. The run only verifies that the file exists and is not empty. On success the command prints `done: commit message drafted in COMMIT_MSG` (with the configured file name).

**Following the progress.** Each step prints one line, such as `peerloop: builder: write-plan` or `peerloop: critic: spec round 1: CHANGES_REQUIRED`.

**Starting later: `--from`.** A new run can start at any of the six phases. The earlier phases are skipped, and nothing checks that they were ever done or approved.

**Resuming: `--resume`.** The run restarts the phase recorded by the last run, at round 1, with the specification and plan locations recorded then. It applies to a run that escalated, failed, was interrupted, or was left "running" by a process that no longer exists. A resumed gate gets a full new set of rounds. If the last run completed, the command prints `nothing to resume: run already completed` and ends successfully.

**No commit.** After each Builder step the run checks that no commit was made, and fails if one was; after each Critic review it checks that the Critic changed nothing (see the No-commit and read-only guard sheet).

**Interruption.** When the run is interrupted (Ctrl-C), it stops, records itself as interrupted, and no further step starts. It can be resumed.

**The phases of an automated run**

```mermaid
flowchart TD
    S[spec gate] -->|approved| PG[plan-gen: Builder writes the plan]
    PG --> P[plan gate]
    P -->|approved| E[exec: Builder implements]
    E --> C[code gate]
    C -->|approved| CM[commit-msg: Builder drafts the message]
    CM --> D([Done: the human reviews and commits])
    S -->|not approved at the round limit| X([Escalated])
    P -->|not approved at the round limit| X
    C -->|not approved at the round limit| X
```

**One gate**

```mermaid
flowchart TD
    R[Critic reviews] --> V{Verdict}
    V -->|approved| N([Next phase])
    V -->|changes required| L{Round limit reached?}
    L -->|yes| X([Escalated])
    L -->|no| F[Builder fixes from the review]
    F --> R
```

## Data and life cycles

**The run record.** One record per project describes the last run: the specification and plan locations, the current phase, the current round, the status, the location of the last review, and, while the run is in progress, the number of the process that carries it. It lives in the working folder (`.peerloop/state.json` by default). A new run overwrites the record of the previous one, whatever its status, except when that run is `RUNNING` and its process is still alive: the new run is then refused.

| Status | Meaning |
|---|---|
| `RUNNING` | The run is in progress, or its process died without being able to say so. |
| `ESCALATED` | A gate was not approved within the round limit. |
| `FAILED` | A step failed. |
| `INTERRUPTED` | The run was interrupted. |
| `DONE` | All phases completed; the commit message is drafted. |

**Statuses of a run**

```mermaid
stateDiagram-v2
    [*] --> RUNNING: run
    RUNNING --> DONE: all phases completed
    RUNNING --> ESCALATED: gate not approved at the round limit
    RUNNING --> FAILED: a step failed
    RUNNING --> INTERRUPTED: interrupted
    RUNNING --> RUNNING: run --resume or a new run, once the process has died
    ESCALATED --> RUNNING: run --resume, or a new run
    FAILED --> RUNNING: run --resume, or a new run
    INTERRUPTED --> RUNNING: run --resume, or a new run
    DONE --> RUNNING: a new run only
```

**Files of a run.**

- The specification: provided by the human, possibly edited by the Builder at the three gates.
- The plan: written by the Builder in the `plan-gen` phase, or provided beforehand when the run starts at `plan` or later; possibly edited by the Builder at the `plan` and `code` gates.
- The reviews: one file per gate and per round, in the working folder (`.peerloop/reviews/` by default). A later run that reaches the same gate and round replaces the file.
- The commit message draft (`COMMIT_MSG` by default): deleted at the start of the `commit-msg` phase, then written again.

## Interactions with the rest of the system

- **Critic pass**: each round of a gate is one Critic pass, the same as the one the `critic` command runs.
- **Code snapshot**: what the Critic is given at the code gate.
- **Roborev code gate**: when switched on, the code gate is carried out by roborev instead of `agy`, and the run also needs `roborev` installed.
- **No-commit and read-only guard**: what the Builder is allowed to run, and the checks after each Builder and Critic step.
- **Configuration**: the round limit, the time limits of the Builder and the Critic, the file locations, the plan suffix.
- **Run status**: the `status` command reads the run record written here.
- **Cleanup**: the `clean` command removes the reviews, or the whole working folder and the commit message draft.
- **Technical failures**: a tool that fails or runs out of time ends the run as `FAILED`.

## Business error cases

Error messages are printed with the prefix `peerloop: `, and a usage error is followed by the usage text. The escalation line, like the two success lines quoted above (`done: ...` and `nothing to resume: run already completed`), is printed without that prefix.

| Case | Rule not met | What the user sees |
|---|---|---|
| Two or more files given | A run takes one specification | `run takes one spec file`, exit code 2 |
| No file given, without `--resume` | A specification is required | `run needs a spec file`, exit code 2 |
| The specification does not exist or is not a file | The specification must exist | `spec file not found: <path>`, exit code 2 |
| The plan does not exist, and the run starts at `plan`, `exec`, `code` or `commit-msg` | These phases need an existing plan | `plan file not found: <path>`, exit code 2 |
| `--from` names something else than the six phases | The start must be a known phase | `--from must be one of spec, plan-gen, plan, exec, code, commit-msg`, exit code 2 |
| `--max-rounds` is zero or is not made of digits only | The limit is a whole number greater than zero | `invalid config: maxRounds must be a positive integer`, exit code 2 |
| `--resume` with a specification, `--from` or `--plan` | A resumed run takes its files and phase from the record | `run --resume takes no spec, --from or --plan`, exit code 2 |
| `--resume` with no earlier run | There must be a run to resume | `nothing to resume: no peerloop run found`, exit code 2 |
| `--resume` when the run record cannot be read | The record must be readable | `cannot load state <path>: <reason>`, exit code 2. A new run is not blocked: it replaces the record. |
| Another run of the project is still alive | One run per project at a time | `a peerloop run is already running in this project (pid <number>)`, exit code 2 |
| The current directory is not a git repository, or has no commit | The run needs a repository with a commit | `<directory> must be a git repository with at least one commit: <reason>`, exit code 2 |
| `claude`, `agy` or (if needed) `roborev` is not installed | The tools must be available | `not found on PATH: <names>`, exit code 2 |
| `--backend` is given a value other than `auto`, `vendor-cli` or `pi` | The backend must be a known one | `invalid config: backend must be auto, vendor-cli or pi`, exit code 2 |
| The `pi` backend is chosen | It is not available yet | `the pi backend is not available yet; use auto or vendor-cli`, exit code 2. The usage text still lists `pi` among the backends (anomaly). |
| A gate is not approved at the round limit | Each gate must be approved within the limit | `escalated: <phase> gate not approved after <n> round(s); last review: <path>`, exit code 20 |
| A plan already existed and the Builder left it exactly as it was | The plan of this run must be new | `<plan path>: plan file was not updated`, exit code 1 |
| The Builder wrote no plan | The plan must exist after `plan-gen` | `<plan path> was not written`, exit code 1 |
| The Builder wrote no commit message, or an empty one | The draft must exist and not be empty | `<file> was not written` or `<file> is empty`, exit code 1 |
| A commit was made during a Builder step | The run never commits | `HEAD changed during <step>`, exit code 1 |
| The Critic changed a file or made a commit during a review | The Critic is read-only | `critic modified the working tree`, exit code 1 |
| The run is interrupted | — | `interrupted`, exit code 130 |

Known limit, stated in the README ("Limits"): the check for another live run relies on the process number recorded by the last run. If the system has given that number to an unrelated process, a dead run looks alive and `run` is refused; the README says to delete the state file, or to run `peerloop clean --all`.

## User entry points

- `peerloop run <spec>`: a new run from the `spec` phase.
  - `--plan <file>`: the location of the plan.
  - `--from <phase>`: start at a later phase.
  - `--max-rounds <n>`: the round limit per gate.
  - `--backend <b>`: `auto` or `vendor-cli`; `pi` is refused.
- `peerloop run --resume`: restart the recorded phase of the last run; accepts `--max-rounds` and `--backend` only.
- `peerloop run --help`: the usage text.
