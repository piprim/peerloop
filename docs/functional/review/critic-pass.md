# Critic pass

## What it does

A Critic pass is one review, by the Critic, of one of three things: the specification, the plan, or the code changes. It ends with a verdict, approved or changes required, and leaves the text of the review in a file. The Critic only reads: a pass during which a project file or the current commit changes fails. The `critic` command runs one pass and nothing else: it fixes nothing, keeps no record of earlier passes and does not count rounds; the README says "each call is one pass". The same pass is what each round of a gate runs in an automated run.

## How it works

**Before the review.** The `critic` command checks, in this order, and stops at the first failure:

1. the options are known ones;
2. the current directory is a git repository with at least one commit;
3. the configuration is valid (see the Configuration sheet);
4. the working folder and the commit message draft are in acceptable places (see the Configuration sheet);
5. exactly one gate is named: `spec`, `plan` or `code`;
6. the `pi` backend is not asked for, in general or for the Critic (asking for it for the Builder alone is not refused here); then the reviewing tool is installed: `agy`, or `roborev` alone at the code gate when the roborev code gate is turned on;
7. the specification is given with `--spec`, and the file exists;
8. the round number, 1 when none is given, is a whole number greater than zero, written without a leading zero;
9. at the `plan` and `code` gates, the plan file exists;
10. a base is named with `--base` at the code gate only, and that base is acceptable (see below).

Unless the configuration says otherwise, it then makes sure git ignores the working folder and the commit message draft, for this copy of the repository only.

**The plan file.** Its location is the one given with `--plan`. Otherwise it is derived from the specification: the `.md` ending is removed and the configured plan suffix is added, `-plan.md` by default. At the `spec` gate the plan is not used: it need not exist, and a `--plan` option is accepted and has no effect, without any notice (anomaly).

**What is reviewed at each gate.**

| Gate | What the Critic is asked to review |
|---|---|
| `spec` | The specification. |
| `plan` | The plan, against the specification, looking for missing requirements and drift from the specification. |
| `code` | The code changes, against the specification and the plan. The changes are handed over in a code snapshot, which the Critic is told to read first; if it cannot read it, it is told to say so and to require changes. It may read any other file of the project. |

**Which code changes.** Without `--base`, the code gate covers what is not committed yet, new files included. With `--base`, it covers everything since the current branch left the named base, commits included, plus what is not committed yet (see the Code snapshot sheet). The work must then be on a branch of its own: the command refuses to run when the current branch is the base itself. With the roborev code gate turned on, `--base` covers committed work only (see below).

**What the Critic is told, at every gate.**

- Which round of which gate this is.
- That it is read-only: it must not run commands, nor write or edit any file, and replies with text only.
- To report only substantive issues: architectural flaws, logic bugs, unhandled edge cases, missing test coverage, security vulnerabilities, drift from the specification or the plan; and for each one, where it is, why it matters and what would fix it.
- That any substantive issue means "changes required", that none means "approved", and that style-only remarks never justify requiring changes.
- To respect the trade-offs recorded in a `## Decision Log` section of the specification or the plan, unless they introduce a concrete bug or a security vulnerability.
- To end its reply with one of the two verdict lines, and to write the other one nowhere.

Files are named to the Critic by their location; their content is not copied into the request.

**Reading the verdict.** The verdict is read from the reply itself. The last non-empty line must be exactly `VERDICT: APPROVED` or `VERDICT: CHANGES_REQUIRED`, as plain text, and the opposite verdict line must not appear anywhere else in the reply. Colour codes added by the tool are ignored.

When the reply does not meet that rule, the Critic is asked once more, with the same request and a reminder of the expected ending. If the second reply does not meet it either, the pass counts as "changes required". Nothing tells the user that this happened (anomaly): the command ends as for an ordinary "changes required", and the review file holds the second reply, whatever its last line says. The first reply is not kept.

**The review file.** The reply of the Critic is written as it is to the review file: the location given with `--out`, otherwise `reviews/<gate>-round-<n>.md` in the working folder (`.peerloop/reviews/` by default). Missing folders are created, and a file already there is replaced. The location given with `--out` is not checked in any way: it may be outside the working folder or outside the project, and an existing file at that place is overwritten without warning (anomaly). The usage text warns that a review written outside the working folder is a new file of the project, which later code reviews will include.

**The result.** The command prints the location of the review file, on its own line and without prefix, and ends with exit code 0 when the verdict is "approved", 10 when it is "changes required". No review file is written when the pass fails.

**Read-only check.** Around each request to the Critic, the state of the project is compared before and after: if a project file or the current commit changed, the pass fails, whoever made the change (see the No-commit and read-only guard sheet). Editing files while a pass is running therefore fails it.

**Time limit.** Each request to the Critic has a time limit, 600 seconds unless configured otherwise. A pass makes one request, or two when the first reply had no clear verdict.

**With the roborev code gate.** When that option is on, the code gate is carried out by roborev instead of `agy` (see the Roborev code gate sheet). The `spec` and `plan` gates are unchanged. At the code gate:

- roborev makes its own review, without the specification, the plan, the code snapshot or the round number; it gives its verdict directly, apart from the text of its review, and is never asked a second time;
- with `--base`, only committed work is reviewed, and the command refuses to run while any uncommitted or new file remains outside the working folder and the commit message draft;
- everything else still applies: the checks made before the review (the specification and the plan must still be given and exist), the read-only check, the time limit, the review file, whose default name still carries the round number, and the exit codes 0 and 10.

**The `pi` backend.** The command accepts `--backend`. The values `auto` and `vendor-cli` do the same thing: the usage text says "the Critic always runs agy". The value `pi` is refused.

**One Critic pass carried out by `agy`**

```mermaid
flowchart TD
    A[A pass carried out by agy: critic command, or one round of a gate in an automated run] --> B{Code gate?}
    B -->|yes| C[Write the code snapshot]
    B -->|no| D[Ask the Critic]
    C --> D
    D --> E{Did the project change during the review?}
    E -->|yes| F([Failure: critic modified the working tree])
    E -->|no| G{Does the reply end with one clear verdict?}
    G -->|yes| H[Write the review file]
    G -->|no, first reply| I[Ask once more, with a reminder]
    I --> E
    G -->|no, second reply| J[Count as changes required]
    J --> H
    H --> K{Verdict}
    K -->|approved| L([Approved: exit code 0 for the critic command])
    K -->|changes required| M([Changes required: exit code 10 for the critic command])
```

## Data and life cycles

- **Review**: one file per pass, holding the reply of the Critic. A pass for the same gate and round, or with the same `--out` location, replaces it. The `clean` command removes the reviews kept in the working folder.
- **Verdict**: approved or changes required. It is not stored anywhere by the `critic` command: it is given by the exit code. The last non-empty line of the review also carries it, but only for a reply of `agy` that ended with one clear verdict: not after two replies without one, and not in a review made by roborev.
- **Code snapshot**: written in the working folder at each code gate carried out by `agy`, and replaced by the next one.

A pass has no states of its own and the `critic` command keeps no record: the README says "`critic` does not record state". The round number is not compared with anything: any round can be run at any time, in any order.

## Interactions with the rest of the system

- **Automated run**: each round of its three gates is one Critic pass, with the default review location and no base. The run, not the pass, counts the rounds and hands the review to the Builder.
- **Peerloop skill**: the interactive session calls the `critic` command once per round.
- **Code snapshot**: prepared at the start of a code gate carried out by `agy`.
- **Roborev code gate**: replaces `agy` at the code gate when turned on.
- **No-commit and read-only guard**: the check made around each request to the Critic.
- **Configuration**: the working folder, the plan suffix, the time limit of a request, the model asked of `agy`, the roborev option, the option that makes git ignore the working files.
- **Cleanup**: removes the reviews and the code snapshot.
- **Technical failures**: a tool that fails, runs out of time or is interrupted ends the pass without a verdict.

## Business error cases

Error messages are printed with the prefix `peerloop: `, and a usage error is followed by the usage text.

| Case | Rule not met | What the user sees |
|---|---|---|
| An unknown option is given | Only the options of the command are accepted | A message naming the unknown option, followed by the usage text, exit code 2 |
| The current directory is not a git repository, or has no commit | A repository with at least one commit is required | `<directory> must be a git repository with at least one commit: <reason>`, exit code 2 |
| No gate is named, or something other than `spec`, `plan` or `code`, or more than one word | Exactly one gate must be named | `critic takes one phase: spec, plan or code`, followed by the usage text, exit code 2 |
| `agy` is not installed (or `roborev`, at the code gate with the roborev option) | The reviewing tool must be installed | `not found on PATH: agy` (or `roborev`), exit code 2 |
| The `pi` backend is asked for, in general or for the Critic | That backend is not available yet | `the pi backend is not available yet; use auto or vendor-cli`, exit code 2. The usage text still lists `pi` among the backends (anomaly). |
| `--backend` is given another value than `auto`, `vendor-cli` or `pi` | The backend must be a known one | `invalid config: backend must be auto, vendor-cli or pi`, exit code 2 |
| `--spec` is missing | The specification is required at every gate | `critic needs --spec <file>`, followed by the usage text, exit code 2 |
| The specification does not exist or is not a file | The specification must exist | `spec file not found: <path>`, exit code 2 |
| `--round` is zero, starts with a zero, or is not made of digits only | The round is a whole number greater than zero | `--round must be a positive integer`, followed by the usage text, exit code 2 |
| The plan does not exist or is not a file, at the `plan` or `code` gate | These two gates need the plan | `plan file not found: <path>`, exit code 2 |
| `--base` is given at the `spec` or `plan` gate | A base only applies to the code gate | `--base only applies to critic code`, followed by the usage text, exit code 2 |
| `--base` names the current branch, or something that ends with `/` followed by the current branch name (`origin/main` while on `main`) | Committed work must be on a branch of its own | `--base <base>: the work must be on a branch other than <branch>; create one before committing`, exit code 2 |
| `--base` names something unknown, or that shares no history with the current work | The base must exist and share history with the current branch | `--base <base>: not a commit sharing history with HEAD`, exit code 2 |
| At the code gate with the roborev option and `--base`, an uncommitted or new file remains outside the working folder and the commit message draft | That gate reviews committed work only | `critic.withRoborev with --base reviews committed work only: commit your changes on the feature branch, then re-run`, exit code 2 |
| A project file was changed, or a commit was made, while the review was running | Nothing may change during a review | `critic modified the working tree`, exit code 1 |
| The Critic twice gives a reply without one clear verdict | The reply must end with exactly one verdict line | No message (anomaly): the location of the review is printed and the exit code is 10, as for an ordinary "changes required" |
| The pass is interrupted (Ctrl-C) | — | `interrupted`, exit code 130 |

The configuration and the location checks can also stop the command, with `invalid config: ...`, `cannot load config ...` or a message starting with `paths.`, exit code 2 (see the Configuration sheet).

## User entry points

- `peerloop critic spec --spec <file>`: review the specification.
- `peerloop critic plan --spec <file>`: review the plan against the specification.
- `peerloop critic code --spec <file>`: review the code changes against the specification and the plan.
- Options:
  - `--spec <file>`: the specification, required.
  - `--plan <file>`: the location of the plan.
  - `--round <n>`: the round number, 1 by default.
  - `--out <file>`: where to write the review.
  - `--base <ref>`: at the code gate, review everything since the current branch left that base.
  - `--backend <b>`: `auto` or `vendor-cli`; `pi` is refused.
- `peerloop-critic ...`: a shorthand for `peerloop critic ...`, with the same gates and options.
- `peerloop critic --help`: the usage text.
- In an automated run: one pass per round of each gate (see the Automated run sheet).
