# Code snapshot

## What it does

The code snapshot is the document that tells the Critic which code changes to review at the code gate. peerloop writes it at the start of every code gate carried out by `agy`, in an automated run as with the `critic` command, and tells the Critic to read it first. It holds the current branch and commit, the list of changed files, the differences in the files git already follows, and the content of the new files. The working folder of peerloop and the commit message draft are always left out, and so are the new files that git is told to ignore. The differences are not shortened. The content of new files is limited, per file and in total: a new file that is cut or left out for that reason is listed with its size, a checksum and the instruction to read it directly.

## How it works

**When.** At each round of a code gate carried out by `agy`, a new snapshot is written just before the Critic is asked, and it replaces the previous one. When the code gate is carried out by roborev, no snapshot is written.

**Where.** In the working folder, as `context/code-snapshot.md` (`.peerloop/context/code-snapshot.md` by default). The Critic is given its location, not its content: the README explains that `agy` "ignores stdin, so the Critic has to read the code snapshot from the file named in the prompt".

**What it covers.** The whole repository, with two exceptions that are never reviewed: the working folder and the commit message draft.

**What it contains**, in this order:

| Part | Content |
|---|---|
| Heading | The current branch and the current commit. |
| Status | The list of files that are changed, added or deleted and not committed yet, as git reports it. It follows the user's git setting for showing new files: when that setting hides them, they are missing from this list although they appear under New files (anomaly). |
| Differences | For the files git already follows: every difference between the starting point and the files as they are now. Deleted files and changes already prepared for the next commit are included. |
| New files | One entry for each file git does not follow yet and does not ignore. |

**The starting point of the differences.**

- Without a base (always the case in an automated run): the current commit. The snapshot then shows what is not committed yet, whether or not it was produced by the current work.
- With `--base` on the `critic` command: the commit where the current branch left the base. The snapshot then shows what was committed on the branch since then, plus what is not committed yet.

In both cases the new files are listed in the same way.

**New files.** Each one gets an entry, according to what it is:

| The new file is... | What the snapshot shows |
|---|---|
| a text file within the limits | its whole content |
| a text file larger than the limit per file, or than what is left of the total limit | its beginning, then a notice giving the size shown, the full size and a checksum, and telling the Critic to read the file directly for the rest |
| a binary file | no content: its size and a checksum |
| a link | no content: what the link points to |
| a git repository nested in the project and not followed by it | no content: one fingerprint standing for its state, or `unreadable` when it cannot be worked out (the README gives the case of a nested repository with no commit) |
| something else that is not a regular file | `not a regular file` |
| a file that cannot be read, or that disappeared meanwhile | `unreadable`, with the reason code; the rest of the snapshot is still written |

An entry also says when a new file is executable.

**Limits on new files.**

- Per file: 65,536 bytes unless the configuration says otherwise (`critic.maxSnapshotFileBytes`).
- In total: 1 MiB of new-file content per snapshot. This limit is fixed. When what is left of it is smaller than the limit per file, the next text file is cut at what is left, with the same notice as a file cut at the limit per file.
- Once the total is used up, every regular file that comes after it, text or binary alike, is listed with its size, a checksum and the instruction to read it directly, and the first of them is preceded, once, by this notice:

  > Untracked content is capped at 1048576 bytes per snapshot; the remaining untracked files are listed with size and sha256 only.

  The notice therefore appears only if a regular file comes after the point where the total is used up. Links, nested repositories and other entries that are not regular files keep their own one-line entry even then, and so does a file that cannot be read. If the first regular file after that point is one that cannot be read, the notice is lost: it is not shown for the later files either, which are still listed with size and checksum only (anomaly).
- Binary files, links and nested repositories do not count towards the total.
- New files are taken in the order git lists them: the first ones use the allowance.

The differences in files git already follows are not shortened: the README says "the tracked diff is never capped". There is nevertheless a ceiling: differences of more than 256 MiB make the pass fail with a technical error instead of being included (anomaly).

**What is not in it.**

- New files that git ignores, under git's ordinary ignore rules. A file git already follows stays in the differences even when an ignore rule matches it.
- The working folder of peerloop (reviews, earlier snapshots, run record) and the commit message draft.
- Without a base, anything already committed.

A specification, a plan or a project configuration file that is new or changed and not ignored is part of the snapshot like any other file. So is a review written with `--out` outside the working folder: the usage text warns that it "is an untracked file: later code snapshots include it".

**How a snapshot is put together**

```mermaid
flowchart TD
    A[Code gate carried out by agy] --> B[Heading: branch and commit]
    B --> C[Status: files not committed yet]
    C --> D[Differences in followed files, from the starting point, not shortened]
    D --> E{For each new file not ignored}
    E -->|link, nested repository, other non-regular entry, or unreadable| F[One line saying what it is]
    E -->|regular file| J{Total allowance used up?}
    J -->|yes| G[Size and checksum only, after the notice shown once; an unreadable file gets its one line instead]
    J -->|no| K{Binary?}
    K -->|yes| L[One line: size and checksum]
    K -->|no| H[Content, cut at the limit per file or at what is left of the total]
    F --> E
    G --> E
    L --> E
    H --> E
    E -->|no more files| I[Written to the working folder, location given to the Critic]
```

## Data and life cycles

One snapshot exists per project at a time: each code gate carried out by `agy` replaces it. It has no states. It is removed by the `clean` command, with or without `--all`.

It is made of what the project holds at the moment it is written. Nothing checks afterwards that the Critic read it: the Critic is only told to read it first and, if it cannot, to say so and to require changes.

## Interactions with the rest of the system

- **Critic pass**: writes the snapshot at the start of a code gate and gives its location to the Critic.
- **Automated run**: its code gate always uses the current commit as the starting point.
- **Peerloop skill**: in a committing workflow, it names the base branch, so that the snapshot covers the commits of the feature branch.
- **Roborev code gate**: uses no snapshot; roborev decides by itself what it reads.
- **No-commit and read-only guard**: the check that nothing changed during a review compares two descriptions of the project built the same way as a snapshot without a base, with the same exceptions and the same limits; the checksums stand for the content that is not shown.
- **Configuration**: the limit per file, the location of the working folder and of the commit message draft.
- **Cleanup**: removes the snapshot.

## Business error cases

A new file that cannot be shown does not make the snapshot fail: it is described in its place, as listed above. The only content that can make it fail is a set of differences of more than 256 MiB (see above). The cases a user meets through their own settings and files:

| Case | Rule not met | What the user sees |
|---|---|---|
| The limit per file is set to zero, a negative number, a number with decimals or something that is not a number | The limit per file is a whole number greater than zero | `peerloop: invalid config: critic.maxSnapshotFileBytes must be a positive integer`, exit code 2 |
| A new text file is larger than the limit per file, or than what is left of the total limit | Only the beginning of such a file is shown | No message on screen. In the snapshot: `[truncated at <shown> of <size> bytes, sha256 <checksum>: read <path> directly for the rest]` |
| Regular new files remain after the 1 MiB total is used up | The content of new files is limited in total | No message on screen. In the snapshot: the notice quoted above, once (it is lost when the first of these files cannot be read, anomaly), then for each of these files that can be read `[not embedded, snapshot cap reached: <size> bytes, sha256 <checksum>: read <path> directly]` |
| The limit per file is set above 1 MiB | The total limit still applies | No message (anomaly): a single new file is cut at 1 MiB whatever the setting |

## User entry points

There is no command for the snapshot alone. It is produced by:

- `peerloop critic code --spec <file>`, with or without `--base <ref>`;
- the `code` phase of `peerloop run`.

The user can act on it through:

- the configuration key `critic.maxSnapshotFileBytes`, the limit per new file;
- git's ignore rules, which decide which new files are left out;
- the file itself, readable in the working folder after a code gate (`.peerloop/context/code-snapshot.md` by default).
