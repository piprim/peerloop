# Run status

## What it does

The status command shows where the last automated run of the project stands: its phase, its round, its status, the specification and plan it works on, and the last review it produced. For a run recorded as still running, it also says whether the process that carries it is really alive; if it is not, the run is reported as stale, with the command to continue it. The command only reads: it changes nothing, and it ends successfully whatever the status of the run.

## How it works

1. The command accepts no argument.
2. It reads the configuration, to know where the working folder is (see the Configuration sheet).
3. It reads the run record kept there by the last automated run.
4. If there is no record, it prints `no peerloop run found` and ends successfully.
5. Otherwise it prints six lines:

   | Line | Content |
   |---|---|
   | `phase:` | the phase the run was in: `spec`, `plan-gen`, `plan`, `exec`, `code` or `commit-msg` |
   | `round:` | the round of that phase |
   | `status:` | `RUNNING`, `ESCALATED`, `FAILED`, `INTERRUPTED` or `DONE` |
   | `spec:` | the location of the specification |
   | `plan:` | the location of the plan |
   | `last review:` | the location of the last review, or `none` when no review has been produced yet |

6. When the status is `RUNNING`, it adds one line, depending on the process recorded with the run:
   - the process is alive: `process: <number> is still running`;
   - the process no longer exists: `stale: process <number> is not running; the run was killed or crashed. Continue it with: peerloop run --resume`;
   - no process was recorded: `stale: no process recorded; the run was killed or crashed. Continue it with: peerloop run --resume`.

For the other statuses (`ESCALATED`, `FAILED`, `INTERRUPTED`, `DONE`) nothing is added: the command gives no hint about what to do next.

Unlike the `run` and `critic` commands, the status command does not require a git repository, nor the `claude`, `agy` or `roborev` tools.

Unlike `run`, `critic` and `clean`, it also skips the checks on the location of the working folder and of the commit message file: where those commands refuse to start, for instance because the working folder is a link that leads outside the project, the status command still reads the record there (anomaly).

Only automated runs are shown. A review made with the `critic` command alone leaves no record: the README says "`critic` does not record state".

**What the status command prints**

```mermaid
flowchart TD
    A[peerloop status] --> B{Is there a run record?}
    B -->|no| C([no peerloop run found])
    B -->|yes| D[Six lines: phase, round, status, spec, plan, last review]
    D --> E{Status is RUNNING?}
    E -->|no| F([Nothing more])
    E -->|yes| G{Is the recorded process alive?}
    G -->|yes| H([process: number is still running])
    G -->|no, or none recorded| I([stale: ... Continue it with: peerloop run --resume])
```

## Data and life cycles

The command reads the run record and never changes it. The record, its statuses and their life cycle are described in the Automated run sheet.

A record is only shown if it is complete and well formed: specification and plan locations, a known phase, a known status, a whole number of rounds. Otherwise the command refuses to show it (see the error cases).

## Interactions with the rest of the system

- **Automated run**: writes the record that this command shows, and provides `run --resume`, which the stale message points to.
- **Configuration**: gives the location of the working folder where the record is kept.
- **Cleanup**: `peerloop clean --all` removes the working folder, record included; the status command then prints `no peerloop run found`. Plain `peerloop clean` keeps the record.

## Business error cases

Error messages are printed with the prefix `peerloop: `, and a usage error is followed by the usage text.

| Case | Rule not met | What the user sees |
|---|---|---|
| An argument is given, as in `peerloop status now` | The command takes no argument | `status takes no arguments`, exit code 2 |
| An unknown option is given | The command has no option other than `--help` | A message naming the unknown option, exit code 2 |
| The run record is damaged or incomplete | The record must be complete and well formed | `cannot load state <path>: <reason>`, exit code 2 |
| The configuration is invalid | The configuration must be valid | `invalid config: ...` or `cannot load config ...`, exit code 2 (see the Configuration sheet) |

Known limit, stated in the README ("Limits"): whether a run is alive is judged from the process number recorded with it. If the system has given that number to an unrelated process, a dead run is shown as still running.

## User entry points

- `peerloop status`: show the state of the last automated run.
- `peerloop status --help`: the usage text.
