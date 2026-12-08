# Cleanup

## What it does

The `clean` command removes the transient files that peerloop left in the project. Without option, it removes the reviews and the code snapshot, and keeps the record of the last automated run and the commit message draft. With `--all`, it removes the whole working folder and the commit message draft. The README states that neither form deletes the specification or the plan; the command indeed only removes what is at the configured locations. The command asks for no confirmation, prints nothing when it succeeds, and succeeds even when there was nothing to remove.

## How it works

1. The command accepts no argument, and only the options `--all` and `--help`. With `--help`, it prints the usage text and ends successfully at once, even when `--all` or an argument is also given: it reads no configuration and removes nothing. An unknown or badly written option is still refused first.
2. It reads the configuration, to know where the working folder and the commit message draft are (see the Configuration sheet).
3. It checks that those two locations are acceptable on the disk: inside the project, links followed; the draft not a folder, and not a file tracked by git (see the Configuration sheet). If not, nothing is removed.
4. It removes, with everything they contain:

   | Command | What is removed | What is kept |
   |---|---|---|
   | `peerloop clean` | The `reviews` folder and the `context` folder of the working folder: the reviews written at the default location, and the code snapshot. | The record of the last automated run, anything else in the working folder, and the commit message draft. |
   | `peerloop clean --all` | The whole working folder, and the commit message draft. | Nothing of peerloop's transient files. |

5. It ends with exit code 0, without printing anything. Something that is not there is not an error.

The command needs neither a git repository nor the `claude`, `agy` or `roborev` tools.

**What it leaves alone.** The command only removes what is at the locations listed above. Everything else is left untouched, as long as it is not inside those locations:

- the specification and the plan (README: "Neither deletes the spec or plan"). The command does not know where they are: a specification or a plan kept inside the working folder, or at the location of the commit message draft, is removed like anything else there;
- a review that a `critic` command wrote outside the working folder with `--out`. A review written with `--out` inside the working folder but outside its `reviews` and `context` folders is removed only by `--all`;
- the lines that peerloop added to git's local ignore list;
- the configuration files.

**What it removes without looking.** The command removes whatever is at the configured locations, whether or not peerloop put it there. If the working folder is set to an existing folder of the project, `clean --all` removes that folder entirely, and plain `clean` removes any `reviews` and `context` folders in it; if the commit message draft is set to an existing file that git does not track, `clean --all` deletes it (anomaly).

**While an automated run is in progress.** Nothing prevents the command from running: it does not look at the run record. The reviews and the code snapshot that the run is using, and with `--all` its record, are removed under it (anomaly).

**After a plain `clean`.** The run record is kept, so the `status` command still shows the location of the last review, although that file no longer exists (anomaly).

**After `clean --all`.** There is no run record any more: `peerloop status` prints `no peerloop run found`, and `peerloop run --resume` answers that there is nothing to resume. The README gives this as the way out when "`run` refuses a run you know has ended".

**What `clean` removes**

```mermaid
flowchart TD
    A[peerloop clean] --> B{Configuration valid, locations acceptable?}
    B -->|no| X([Refused, nothing removed, exit code 2])
    B -->|yes| C{--all?}
    C -->|no| D[Remove the reviews folder and the code snapshot folder]
    C -->|yes| E[Remove the whole working folder and the commit message draft]
    D --> F([Exit code 0, nothing printed; run record and draft kept])
    E --> G([Exit code 0, nothing printed; no run record left])
```

## Data and life cycles

The command creates nothing and changes nothing: it only removes. What it removes:

- **Reviews**: one file per gate and round, written by Critic passes.
- **Code snapshot**: written at each code gate carried out by `agy`.
- **Run record** (`--all` only): the state of the last automated run. Once removed, that run can no longer be resumed.
- **Commit message draft** (`--all` only): written at the end of an automated run, or by the session that follows the peerloop skill.

## Interactions with the rest of the system

- **Configuration**: gives the two locations, and the checks made on them before anything is removed.
- **Automated run**: writes the reviews, the code snapshot, the run record and the commit message draft that this command removes; without a record, a run cannot be resumed.
- **Critic pass**: writes the reviews and the code snapshot.
- **Run status**: reads the run record, which plain `clean` keeps and `clean --all` removes.
- **Peerloop skill**: its commit message draft is removed by `clean --all` like any other.

## Business error cases

Error messages are printed with the prefix `peerloop: `, and a usage error is followed by the usage text.

| Case | Rule not met | What the user sees |
|---|---|---|
| An argument is given, as in `peerloop clean reviews` | The command takes no argument | `clean takes no arguments`, followed by the usage text, exit code 2 |
| An unknown option is given | Only `--all` and `--help` are accepted | A message naming the unknown option, followed by the usage text, exit code 2 |
| The configuration is invalid | The configuration must be valid | `invalid config: ...` or `cannot load config ...`, exit code 2 (see the Configuration sheet) |
| The working folder or the commit message draft is not at an acceptable location on the disk | Both stay inside the project; the draft is neither a folder nor a tracked file | A message starting with `paths.`, exit code 2, and nothing is removed (see the Configuration sheet) |
| There is nothing to remove | — | Nothing: the command ends successfully |
| The command is used while an automated run is in progress | — | Nothing: the files are removed under the run (anomaly) |

## User entry points

- `peerloop clean`: remove the reviews and the code snapshot.
- `peerloop clean --all`: remove the whole working folder and the commit message draft.
- `peerloop clean --help`: the usage text.
