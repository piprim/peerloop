# Configuration

## What it does

peerloop works without any configuration: every setting has a default. Settings can be changed in four places, each one overriding the previous: a file of the user, a file of the project, environment variables, and command options. Every command reads the configuration when it starts and refuses to run if a value is not acceptable, naming the first setting at fault. Before they use them, the `run`, `critic` and `clean` commands also check that the working folder and the commit message draft really stay inside the project. Unless told otherwise, `run` and `critic` make git ignore those two locations, for this copy of the repository only.

## How it works

**The four sources**, the later ones winning (the README says "later layers winning"):

1. the user's file, `~/.config/peerloop/config.json`;
2. the project's file, `.peerloop.json`, looked for in the directory where the command is run;
3. environment variables, for some settings only;
4. command options: `--backend` on `run` and `critic`, `--max-rounds` on `run`.

A file that does not exist is simply skipped. A setting is taken from the last source that gives it. Settings grouped in a section (`paths`, `builder`, `critic`) are combined setting by setting, so a file may give only some of them; a list, on the other hand, is replaced as a whole. An environment variable that is set but empty counts as not set. A setting name that peerloop does not know is ignored without any notice (anomaly).

**The settings.**

| Setting | Default | Environment variable | Meaning and accepted values |
|---|---|---|---|
| `backend` | `auto` | `PEERLOOP_BACKEND` | `auto`, `vendor-cli` or `pi`. `auto` and `vendor-cli` behave the same; `pi` is refused when a command needs it (see below). Also `--backend`. |
| `maxRounds` | 4 | `PEERLOOP_MAX_ROUNDS` | Rounds per gate in an automated run. A whole number greater than zero. Also `--max-rounds`. The README notes that `critic` ignores it. |
| `timeoutSeconds` | 600 | `PEERLOOP_TIMEOUT_SECONDS` | Time limit of one request to the Critic, or of one roborev review. A whole number from 1 to 2,147,483. |
| `manageGitExclude` | yes | none | Yes or no: make git ignore the working folder and the commit message draft. |
| `paths.planSuffix` | `-plan.md` | none | Ending of the default plan location. A non-empty text. |
| `paths.workDir` | `.peerloop` | none | The working folder. A location inside the project (see the rules below). |
| `paths.commitMsgFile` | `COMMIT_MSG` | none | The commit message draft. A location inside the project (see the rules below). |
| `builder.model` | empty | `PEERLOOP_BUILDER_MODEL` | Model asked of `claude`. A text; empty leaves the choice to the tool. |
| `builder.timeoutSeconds` | 3600 | `PEERLOOP_BUILDER_TIMEOUT_SECONDS` | Time limit of one Builder step. A whole number from 1 to 2,147,483. |
| `builder.extraAllowedTools` | empty list | none | Additional permissions given to the Builder. A list of texts. |
| `builder.backend` | `auto` | none | `auto`, `vendor-cli` or `pi`. |
| `builder.provider` | `anthropic` | none | A text. The README says it is "unused for now". |
| `critic.model` | empty | `PEERLOOP_CRITIC_MODEL` | Model asked of `agy`. A text; empty leaves the choice to the tool. |
| `critic.backend` | `auto` | `PEERLOOP_CRITIC_BACKEND` | `auto`, `vendor-cli`, `pi` or `agy`. The README says the first two and `agy` all run the Critic with `agy`, and that `agy` "is kept for existing config files". |
| `critic.provider` | `google` | none | A text. The README says it is "unused for now". |
| `critic.withRoborev` | no | none | Yes or no: have the code gate carried out by roborev. |
| `critic.maxSnapshotFileBytes` | 65,536 | none | Limit per new file in the code snapshot. A whole number greater than zero. |

**Numbers.** In a file, a number must be written as a number, not as a text. In an environment variable or a command option, it must be made of digits only: the README gives `1e3`, `0x10` and ` 5 ` as refused.

**Checking the values.** Once the four sources are combined, the values are checked. The first one that is not acceptable stops the command with a message naming the setting and what was expected. Only that first one is reported.

**The `pi` backend.** The value is accepted by the check above, but it is "not available yet" (README): a command that needs the role concerned refuses to start. `run` refuses it when it is asked for in general, for the Builder or for the Critic; `critic` refuses it in general or for the Critic. `status` and `clean` start no tool and do not refuse it. Apart from this, `builder.backend` and `critic.backend` have no effect.

**Rules on the working folder and the commit message draft.** Both are checked twice.

When the configuration is read, by every command, each of them must:

- be a non-empty text;
- be a location relative to the project and inside it: not an absolute location, not the project folder itself, not a location that climbs out of it;
- not be git's own folder, nor inside it.

Then, before using them, `run`, `critic` and `clean` check on the disk that:

- each still leads, links followed, inside the project, and not to the project folder itself;
- the commit message draft, links followed, is not a folder;
- the commit message draft is not a file tracked by git. This last check looks at the location as it is written, without following links: a draft that reaches a tracked file through a link is not caught (anomaly).

The `status` command does not make this second check (anomaly).

Apart from these rules, nothing protects what already exists at those locations. A working folder set to an existing folder of the project is accepted, and `clean --all` then removes that folder entirely; a commit message draft set to an existing file that git does not track is accepted, and that file is deleted by `clean --all` and at the commit message phase of an automated run (anomaly).

**The plan ending.** When no plan location is given to a command, it is derived from the specification: a final `.md` is removed from the location of the specification, then the plan ending is added (`docs/x.md` gives `docs/x-plan.md`); a specification that does not end in `.md` simply gets the ending added. The ending is not checked beyond being a non-empty text.

**Making git ignore the working files.** Unless `manageGitExclude` is set to no, `run` and `critic` add the working folder and the commit message draft to git's local ignore list, which belongs to this copy of the repository and is not shared. Each is added only if it is not listed yet. Nothing is ever removed from that list: after a change of location, the earlier lines stay. `status` and `clean` do not touch the list.

With the setting off, the two locations are still left out of the code snapshot and of the checks made around reviews; the README notes one effect, at a roborev code gate without a base: "the work directory and `COMMIT_MSG` are part of the review unless you ignore them yourself".

**A warning from the README.** A project's file can add to what the Builder is permitted to run: "read it before running peerloop in a repository you do not trust".

**How a setting gets its value**

```mermaid
flowchart LR
    D[Defaults] --> U[User's file]
    U --> P[Project's file]
    P --> E[Environment variables]
    E --> O[Command options]
    O --> C{All values acceptable?}
    C -->|no| X([Refused: invalid config, exit code 2])
    C -->|yes| L{run, critic or clean?}
    L -->|yes| K{Working folder and draft acceptable on the disk?}
    K -->|no| Y([Refused: message starting with paths., exit code 2])
    K -->|yes| G[The command goes on]
    L -->|no, status| G
```

## Data and life cycles

The configuration is read again by every command and is not kept between two commands. peerloop never writes either configuration file.

The only thing the configuration makes peerloop write outside its working folder is the pair of lines in git's local ignore list, added once and never removed.

## Interactions with the rest of the system

- **Automated run**: the round limit, the time limits, the plan ending, the locations, the models, the additional Builder permissions.
- **Critic pass**: the time limit of a request, the model, the plan ending, the location of the reviews.
- **Code snapshot**: the limit per new file; the two locations left out of it.
- **Roborev code gate**: the option that turns it on.
- **No-commit and read-only guard**: the additional Builder permissions; the two locations that the checks do not cover.
- **Run status**: reads the configuration to find the working folder, without the checks on the disk.
- **Cleanup**: removes what is at the configured locations.
- **Peerloop skill**: its limit of 4 rounds does not follow `maxRounds` (README).

## Business error cases

Error messages are printed with the prefix `peerloop: `, and all of these end the command with exit code 2.

| Case | Rule not met | What the user sees |
|---|---|---|
| A configuration file cannot be read, or is not valid JSON | A file that exists must be readable | `cannot load config <path>: <reason>` |
| A configuration file holds something other than a set of settings (a list, a text, a number) | The file must be a set of settings | `cannot load config <path>: not a JSON object` |
| `maxRounds`, `timeoutSeconds`, `builder.timeoutSeconds` or `critic.maxSnapshotFileBytes` is zero, negative, not whole, or not a number; or the matching variable or option is not made of digits only | A whole number greater than zero | `invalid config: <setting> must be a positive integer` |
| `timeoutSeconds` or `builder.timeoutSeconds` is above 2,147,483 | The time limit has a maximum | `invalid config: <setting> must be at most 2147483` |
| `manageGitExclude` or `critic.withRoborev` is not yes or no | A yes/no value | `invalid config: <setting> must be a boolean` |
| `backend` or `builder.backend` has an unknown value | A known backend | `invalid config: <setting> must be auto, vendor-cli or pi` |
| `critic.backend` has an unknown value | A known backend | `invalid config: critic.backend must be auto, vendor-cli, pi or agy` |
| A model or a provider is not a text | A text | `invalid config: <setting> must be a string` |
| `builder.extraAllowedTools` is not a list of texts | A list of texts | `invalid config: builder.extraAllowedTools must be an array of strings` |
| `paths.planSuffix`, `paths.workDir` or `paths.commitMsgFile` is empty or not a text | A non-empty text | `invalid config: <setting> must be a non-empty string` |
| `paths.workDir` or `paths.commitMsgFile` is an absolute location, the project folder itself, or climbs out of the project | A location inside the project | `invalid config: <setting> must be a relative path inside the project` |
| `paths.workDir` or `paths.commitMsgFile` is git's own folder or inside it | Outside git's own folder | `invalid config: <setting> must be outside .git` |
| With `run`, `critic` or `clean`: the working folder or the draft leads, through a link, outside the project or to the project folder itself | Inside the project, links followed | `paths.<key> resolves outside the project: <location>` |
| With `run`, `critic` or `clean`: the real location of the working folder or of the draft cannot be worked out on the disk, for instance because of a broken link | The location must be resolvable | `paths.<key> cannot be resolved: <reason>` |
| With `run`, `critic` or `clean`: a folder exists where the draft should be | The draft is not a folder | `paths.commitMsgFile is a directory: <file>` |
| With `run`, `critic` or `clean`: the draft is a file tracked by git | The draft is not a tracked file | `paths.commitMsgFile is tracked by git: <file>` |
| The `pi` backend is asked for and the command needs that role | Not available yet | `the pi backend is not available yet; use auto or vendor-cli` |
| A setting name is misspelt | — | Nothing: the setting is ignored, and the default, or the value from an earlier source, applies (anomaly) |

## User entry points

- The user's file: `~/.config/peerloop/config.json`.
- The project's file: `.peerloop.json`, in the directory where the command is run.
- Environment variables: `PEERLOOP_BACKEND`, `PEERLOOP_MAX_ROUNDS`, `PEERLOOP_TIMEOUT_SECONDS`, `PEERLOOP_BUILDER_TIMEOUT_SECONDS`, `PEERLOOP_BUILDER_MODEL`, `PEERLOOP_CRITIC_MODEL`, `PEERLOOP_CRITIC_BACKEND`.
- Command options: `--backend <b>` on `run` and `critic`; `--max-rounds <n>` on `run`.
