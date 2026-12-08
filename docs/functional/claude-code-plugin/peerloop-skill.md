# Peerloop skill

## What it does

The Claude Code plugin provides one skill, `peerloop`. It is a set of written instructions for an interactive Claude Code session: the session becomes the Builder and takes a specification file through the three review gates (`spec`, `plan`, `code`), asking the Critic for one review per round with the `peerloop critic` command. A gate is passed only when the Critic approves it; after 4 rounds without approval on one gate, the session must stop and ask the human. The loop ends with a commit message draft for the human to review. The skill forbids the session to push, to merge, to commit on the branch it started from and, in a workflow that does not commit, to commit at all.

Most of these rules are instructions that the session is asked to follow. peerloop itself enforces only what the `critic` command checks; the sheet says which is which.

## How it works

**What the skill needs.** A specification file, a git repository with at least one commit, and the Critic's tool `agy`, installed and signed in. When the roborev code gate is turned on in the configuration, `roborev` is needed as well.

**1. Finding the command.** The session uses `peerloop` if it is installed on the machine. Otherwise it uses the copy that comes with the plugin; the README says of the plugin: "No build is needed". If neither works, the session stops and tells the human. It must not download peerloop.

**2. Choosing where the work lives.** This is decided before any code is written and kept for the whole loop:

- **Committing workflow** (the skill gives the `superpowers` skills as an example, which commit the specification, the plan and each task): the work must be on a branch of its own. The session notes the branch it starts from, called the base branch, and creates a feature branch if it is still on the base branch. At the code gate it names the base branch, so that the Critic reviews everything done since the feature branch left it, commits included.
- **Non-committing workflow**: every change stays uncommitted, and the code gate reviews the uncommitted changes only.

**3. The gate loop.** The gates are run in order: `spec`, then `plan`, then `code`. Each starts at round 1. One round is one call of the `critic` command, which prints the location of the review it wrote and ends with a code that the session reads:

| Outcome of the round | What the skill tells the session to do |
|---|---|
| Approved (exit code 0) | Go to the next gate. |
| Changes required (exit code 10) | Read the review, fix the substantive issues, record each rejected suggestion with its reason under `## Decision Log` (in the specification at the `spec` gate, in the plan at the `plan` and `code` gates), and run the next round. |
| Any other exit code | Stop and show the human the error. |

A review can take more than ten minutes. The session is told to run it in the background, or with the longest waiting time it has, and to edit no file until it ends. That last instruction is backed by the command: a change to the project files during a review makes the round fail (see the error cases).

Each round is independent: the `critic` command keeps no record of earlier rounds (the README says "`critic` does not record state"), and the round number only tells the Critic which round it is and names the review file (when the code gate is carried out by roborev, it only names the review file). Unless the session asks for another location, the review of a round is kept in the working folder as `reviews/<phase>-round-<n>.md`; running the same round again replaces it.

**4. Between the gates.**

- Once the specification is approved, the session writes the plan. Without another convention, the plan goes next to the specification, under the same name ending in `-plan.md` (`docs/x.md` gives `docs/x-plan.md`).
- Once the plan is approved, the session implements it, with tests, and runs them.

With the `superpowers` skills, the skill says where each gate fits: the `spec` gate on the design document written by `brainstorming`, before `writing-plans`; the `plan` gate on the plan it writes, before it is carried out; the `code` gate after the final review of the implementation, and before `finishing-a-development-branch`.

**5. Round limit.** After 4 rounds on one gate without approval, the session stops and asks the human how to proceed. It must never treat an unapproved gate as passed. This limit is written in the skill and nothing in the command counts the rounds; the README states that the `maxRounds` setting does not change it.

**6. Finishing.** When the code is approved, the session writes the commit message draft (`COMMIT_MSG`, or the file the project configured). In a committing workflow it is one message for the whole branch, meant for a squash merge. The session then tells the human to review, and to commit or merge.

**With the roborev code gate.** When that option is turned on in the configuration, the code gate is carried out by roborev:

- when the base branch is named (committing workflow), it reviews committed work only: the session must commit its fixes on the feature branch before running the gate again, and the command refuses to run while any uncommitted or new file remains outside the working folder and the commit message draft;
- when no base branch is named (non-committing workflow), it reviews the uncommitted and new files.

In both cases the review is roborev's general code review, made without the specification or the plan (README, "Code gate with roborev"): recording a rejected suggestion in the plan's Decision Log, as the skill asks, is not passed on to roborev by peerloop (anomaly).

**What the session must never do.** Never commit on the base branch, never merge into it, never run `git push`, `git reset` or `git clean`; in a non-committing workflow, never run `git commit` either. These are instructions only: the `critic` command does not start the Builder, and nothing in it prevents or detects these actions between two rounds. In the automated run, by contrast, the Builder is started with `git commit`, `git push`, `git reset` and `git clean` disallowed. The command only checks that nothing changed during a review, and refuses the code gate on the base branch itself.

The short description of the skill says the loop ends with "no commit", whereas its committing workflow does commit on the feature branch (anomaly).

**The gate loop followed by the session**

```mermaid
flowchart TD
    A([Specification file]) --> B[spec gate, round 1]
    B --> C{Outcome of the round}
    C -->|changes required| E{4 rounds done on this gate?}
    E -->|yes| G([Stop and ask the human])
    E -->|no| D[Fix, record rejected suggestions in the Decision Log]
    D --> F[Next round]
    F --> C
    C -->|any other exit code| H([Stop and show the human the error])
    C -->|approved| I{Which gate was it?}
    I -->|spec| J[Write the plan, then plan gate, round 1]
    I -->|plan| K[Implement with tests, then code gate, round 1]
    J --> C
    K --> C
    I -->|code| L[Write the commit message draft]
    L --> M([Human reviews, then commits or merges])
```

## Data and life cycles

The skill keeps no record of its own. What it works on:

- **Specification and plan**: files of the project, edited by the session. Each may hold a `## Decision Log` section. At the three gates carried out by `agy`, the Critic is told to respect the trade-offs recorded there, unless they introduce a concrete bug or a security vulnerability.
- **Reviews**: one file per round, written by the `critic` command.
- **Commit message draft**: written by the session at the end.

Each time it runs, the `critic` command makes git ignore the working folder and the commit message draft locally, unless that is turned off in the configuration.

A gate has no stored state: it is approved when a round ends with exit code 0, and that is known only to the session.

**A gate, as the session follows it**

```mermaid
stateDiagram-v2
    [*] --> InReview: round 1
    InReview --> Approved: approved
    InReview --> BeingFixed: changes required, fewer than 4 rounds done
    BeingFixed --> InReview: next round
    InReview --> WaitingForHuman: changes required at round 4
    InReview --> Stopped: any other exit code
    Approved --> [*]
```

## Interactions with the rest of the system

- **Critic pass**: every round of every gate is one `critic` command. Its rules (required files, checks, verdict) apply as they are.
- **Code snapshot**: at a code gate carried out by `agy`, what the Critic is given: the uncommitted changes, or everything since the base branch when it is named. A code gate carried out by roborev uses no code snapshot.
- **Roborev code gate**: when it is turned on, the code gate is carried out by roborev and, with a base branch, covers committed work only.
- **No-commit and read-only guard**: a review during which the project files or the current commit change fails.
- **Configuration**: the location of the working folder and of the commit message draft, the roborev option and the option that makes git ignore the working files come from the configuration: the user's own file, then the project's file, which wins. The round limit of the skill does not.
- **Automated run**: separate. The README says "`peerloop run` is separate: its headless Builder does not use those skills and must not commit". The skill never calls it.
- **Claude Code**: the plugin is installed from the repository, which the README describes as "its own single-plugin marketplace", or tried from a local copy. The README adds that installation "was exercised once with a local clone as the marketplace", "not yet with the GitHub URL".

## Business error cases

The messages below are printed by the `critic` command with the prefix `peerloop: `; a usage error is followed by the usage text. The session, not the human, receives them: for every exit code other than 0 and 10, the skill tells it to stop and show the human the error.

| Case | Rule not met | What the user sees |
|---|---|---|
| The project is not a git repository, or has no commit yet | A git repository with at least one commit is required | `<folder> must be a git repository with at least one commit: ...`, exit code 2 |
| `agy` is not installed (or `roborev`, at the code gate with the roborev option) | The Critic's tool must be installed | `not found on PATH: agy` (or `roborev`), exit code 2 |
| The specification file does not exist | A gate needs the specification file | `spec file not found: <path>`, exit code 2 |
| The plan file does not exist at the `plan` or `code` gate | These two gates need the plan file | `plan file not found: <path>`, exit code 2 |
| The code gate names the base branch while the session is still on it, or names something that ends with `/` followed by the current branch name (`origin/main` while on `main`) | Committed work must be on a branch of its own | `--base <base>: the work must be on a branch other than <branch>; create one before committing`, where `<branch>` is the current branch, exit code 2 |
| A base branch is named at the `spec` or `plan` gate | A base branch only applies to the code gate | `--base only applies to critic code`, followed by the usage text, exit code 2 |
| The base named at the code gate is unknown, or shares no history with the current work | The base must exist and share history with the current branch, so that the point where the branch left it can be found | `--base <base>: not a commit sharing history with HEAD`, exit code 2 |
| With the roborev option and a base branch, an uncommitted or new file remains outside the working folder and the commit message draft, at any round (fixes not yet committed, a new project configuration file) | That gate reviews committed work only | `critic.withRoborev with --base reviews committed work only: commit your changes on the feature branch, then re-run`, exit code 2 |
| The `pi` backend is asked for, in general or for the Critic (in a configuration file, an environment variable or the backend option of the command); asking for it for the Builder alone is not refused here | That backend is not available yet | `the pi backend is not available yet; use auto or vendor-cli`, exit code 2 |
| A project file was edited, or a commit was made, while a review was running | Nothing may change during a review | `critic modified the working tree`, exit code 1, whoever made the change |
| The commit message draft is a file tracked by git: committed earlier, or only added to the next commit | The draft must not be a file tracked by git | `paths.commitMsgFile is tracked by git: <file>`, exit code 2, at every gate |
| A folder exists where the commit message draft should be | The draft must not be a folder | `paths.commitMsgFile is a directory: <file>`, exit code 2, at every gate |
| The working folder or the commit message draft, though configured inside the project, leads through a link outside the project or back to the project folder itself | Both must stay inside the project, links followed | `paths.workDir resolves outside the project: <location>` (or `paths.commitMsgFile ...`), exit code 2, at every gate; when the location cannot be worked out at all, `paths.<key> cannot be resolved: ...` |
| A gate is still not approved after 4 rounds | An unapproved gate is never treated as passed | No message from the command: the session stops and asks the human how to proceed |
| Neither `peerloop` nor the plugin's copy can be run | The skill must not download the command | No message from peerloop: the session stops and tells the human |

## User entry points

- The `peerloop` skill, in an interactive Claude Code session where the plugin is installed. Its description tells the session when to use it: "after a spec file exists".
- Installing the plugin, as given in the README: `/plugin marketplace add https://github.com/piprim/peerloop`, then `/plugin install peerloop@peerloop`; or, to try it from a local copy, `claude --plugin-dir <path-to-clone>`.
- The commands the session runs for the human: `peerloop critic spec`, `peerloop critic plan` and `peerloop critic code`, each with the specification, the plan when the gate needs it, the round number and, at the code gate of a committing workflow, the base branch.
