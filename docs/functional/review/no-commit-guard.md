# No-commit and read-only guard

## What it does

peerloop never commits: the README says "No peerloop step runs `git commit`, `git push`, `git reset` or `git clean`". Two checks watch the roles it starts. After each Builder step of an automated run, it verifies that the current commit of the project is still the same, and fails the run otherwise. Around each review, in an automated run as with the `critic` command, it verifies that the reviewer changed nothing in the project, and fails the review otherwise. In an automated run, the Builder is in addition started with a short list of permitted actions and a separate list of four forbidden git commands. These checks detect; they do not undo anything, and the README lists what they cannot see.

## How it works

### The Builder, in an automated run

**What the Builder is permitted to do.** For each of its steps, the Builder is started with:

- the permission to read, search, create and edit files;
- the permission to run a fixed list of commands: `git status`, `git diff`, and the test commands of npm, pnpm, cargo, go, pytest and `node --test`;
- any additional permission listed in the configuration (`builder.extraAllowedTools`), added to that list. This list is empty by default. It can only be set in the user's configuration file or in the project's one, not by an environment variable or a command option; when both files set it, the project's list replaces the user's one, it is not added to it;
- four commands forbidden: `git commit`, `git push`, `git reset` and `git clean`.

Every request to the Builder also ends with the same instruction: never run those four commands, and leave all changes in the project for the human to review and commit.

The README warns that this list is not a closed boundary: "Your own and the project's Claude Code settings (allow rules, hooks, default permission mode) apply on top of the tool lists peerloop passes, so the Builder may be able to run more than the list above". It adds that a project's configuration file "can widen what the Builder is allowed to run, so read it before running peerloop in a repository you do not trust".

Nothing checks the additional permissions against the four forbidden commands: an entry may name one of them. Which of the two lists then prevails is decided by the `claude` tool, and cannot be told from peerloop's code (deduction: not verified).

**The check after each Builder step.** The current commit of the project is noted before the step and compared after it. If it differs, the run fails with a message naming the step, and is recorded as failed. This applies to all six kinds of Builder step: fixing the specification, writing the plan, fixing the plan, implementing, fixing the code, writing the commit message.

The README states the limits of this check: it "only detects a changed `HEAD` SHA. It cannot prevent a commit made indirectly (for example by a test script), and it does not see `git stash`, `git checkout -- <file>`, a commit made on another branch, or a push".

The comparison is made only when the Builder step ended normally. When the Builder fails, runs out of time, writes too much output or is interrupted, the run ends for that reason and a commit made during the step is not reported (anomaly).

When writing the commit message, the Builder is told to edit no other file and to prepare nothing for the next commit. Of the checks of the guard, only the commit check above applies to that step: nothing verifies that the other files were left alone, nor that nothing was prepared for the next commit (anomaly).

### The reviewer, in an automated run and with the `critic` command

**How the Critic is started.** `agy` is started in its planning mode, and every request tells it that it is read-only: it must not leave that mode, run commands, or write or edit any file. The README is explicit that this is not a guarantee: "Plan mode is not a hard read-only sandbox: it left the working tree alone in one live run, which is an observation and not a guarantee. The actual check is the guard".

**How roborev is started.** When the roborev code gate is on, roborev receives no request from peerloop at the code gate: no planning mode and no read-only instruction. Only the check below applies to it.

**The check around each review.** Before a request to the reviewer, peerloop takes a fingerprint of the project; after the reply, it takes it again. If the two differ, the review fails with `critic modified the working tree`, no review file is written and no verdict is given. In an automated run, the run is recorded as failed.

The fingerprint covers:

- the current commit and the current branch: moving to another branch fails the review even when the commit and the files are the same;
- the list of changed files as git reports it, with, for each file, whether it has changes prepared for the next commit and whether it has changes that are not: preparing a change, or undoing that, fails the review when it alters that status, even when no file content changed. It is not seen when the file had both kinds of changes before and still has both afterwards;
- every difference between that commit and the files as they are, for the files git follows;
- every new regular file that git does not ignore: its content, or a checksum of the whole file when the content is not shown in full, and whether it is executable (the README notes that making a file executable "counts as a change"). One edit escapes: adding or removing the final line break of a new text file that is shown in full is not detected (anomaly);
- for a new link, only what it points to, not the content behind it; for another new entry that is not a regular file, or one that cannot be read, only that fact.

It is built like a code snapshot without a base (see the Code snapshot sheet), with the same two exceptions: the working folder of peerloop and the commit message draft are not covered.

The check applies to every reviewer and every request: each of the one or two requests made to `agy` in a pass, and the roborev review when the roborev code gate is on.

The check cannot tell who made the change. A file edited by the user, or by an interactive session, while a review is running fails the review with the same message.

The README lists what the check does not see: "pushes, edits to ignored files, anything outside the repository, `COMMIT_MSG` or the work directory". For a git repository nested in the project and not followed by it, the check relies on that repository's own fingerprint; "one with no commits is listed as unreadable, so edits inside it are not seen". A change that is undone before the end of the review is not seen either, since only the states before and after are compared.

The comparison after the review is made only when the reviewer ended normally. When it fails, runs out of time, writes too much output or is interrupted, the review ends for that reason and a change made to the project meanwhile is not reported (anomaly). With roborev, the verdict is read before the comparison: when roborev ends normally but gives an unknown verdict or none, the review fails for that reason and the comparison is not made either (anomaly). With `agy`, the comparison comes first and the verdict is read afterwards.

### What the guard does not cover

- **The `critic` command used alone.** It starts no Builder: none of the Builder permissions and no commit check apply to whoever fixes between two reviews, for instance the interactive session that follows the peerloop skill. Only the check around each review applies.
- **Repair.** Neither check restores anything. After a failure, the commit or the changed files are left as they are, for the human to deal with.

### What peerloop itself writes

Apart from what the Builder and the reviewer do, peerloop's own steps write: the files of its working folder (reviews, code snapshot, run record); the review of a `critic` command at the location given with `--out`, which may be outside the working folder or outside the project; the removal of an earlier commit message draft at the start of the commit message phase; and, unless the configuration turns it off, up to two lines in git's local ignore list for this copy of the repository, for the working folder and the commit message draft. The `clean` command removes the reviews and the code snapshot, or, with `--all`, the whole working folder and the commit message draft.

**The two checks in an automated run**

```mermaid
flowchart TD
    A[Builder step] --> B[Note the current commit]
    B --> C[Builder works, four git commands forbidden]
    C --> D{Builder ended normally?}
    D -->|no: failure, time limit, interruption| E([Run ends with that error, no commit check])
    D -->|yes| F{Same commit as before?}
    F -->|no| G([Run fails: HEAD changed during the step])
    F -->|yes| H[Next step]

    R[Review] --> S[Fingerprint of the project]
    S --> T[Reviewer works: agy told to be read-only, roborev given no instruction]
    T --> U{Reviewer ended normally, and for roborev with a pass or fail verdict?}
    U -->|no| V([Review ends with that error, no comparison])
    U -->|yes| W{Same fingerprint as before?}
    W -->|no| X([Review fails: critic modified the working tree])
    W -->|yes| Y[Review goes on: for agy the verdict is now read, and a reply without a clear verdict leads to a second request, checked the same way]
```

## Data and life cycles

The guard keeps nothing. The commit noted before a Builder step and the fingerprint taken before a review are only held for the time of that step or review, and are not written anywhere.

## Interactions with the rest of the system

- **Automated run**: every Builder step is followed by the commit check; every round of a gate is surrounded by the review check. A failure of either ends the run, recorded as failed; it can be resumed.
- **Critic pass**: the review check surrounds each request to `agy`; a failure ends the `critic` command with exit code 1 and no review file.
- **Roborev code gate**: the same review check surrounds the roborev review.
- **Code snapshot**: the fingerprint is built the same way, with the same limits on new files; checksums stand for what is not shown.
- **Peerloop skill**: asks the interactive session not to edit files during a review, and states its own git prohibitions, which peerloop does not enforce.
- **Configuration**: the additional Builder permissions, the location of the working folder and of the commit message draft, which are outside the check.

## Business error cases

Error messages are printed with the prefix `peerloop: `.

| Case | Rule not met | What the user sees |
|---|---|---|
| A commit was made during a Builder step that ended normally, so that the current commit changed | The run never commits | `HEAD changed during <step>`, exit code 1, where `<step>` is one of `fix-spec`, `write-plan`, `fix-plan`, `execute-plan`, `fix-code`, `write-commit-msg`; the run is recorded as failed |
| During a review, whoever did it: a project file changed, a commit was made, the branch was changed, or a change was prepared for the next commit or withdrawn from it in a way that alters the file's status | Nothing may change during a review | `critic modified the working tree`, exit code 1; no review file; in an automated run, the run is recorded as failed |
| The additional Builder permissions are not written as a list of texts | They must be a list of texts | `invalid config: builder.extraAllowedTools must be an array of strings`, exit code 2 |
| A commit was made during a Builder step that failed, ran out of time or was interrupted | — | Only the error that ended the step: the commit is not reported (anomaly) |
| A change was made during a review that failed, ran out of time or was interrupted, or during a roborev review that gave an unknown verdict or none | — | Only the error that ended the review: the change is not reported (anomaly) |

## User entry points

The guard has no command of its own. It acts in:

- every Builder step of `peerloop run`;
- every review of `peerloop run` and of `peerloop critic` (or its shorthand `peerloop-critic`).

The user can act on it through the configuration key `builder.extraAllowedTools`, the additional permissions given to the Builder, set in the user's or the project's configuration file; the README gives the example `["Bash(make test:*)"]`.
