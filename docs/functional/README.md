# peerloop: functional documentation

## Overview

peerloop takes a specification file through three review gates: the specification, the plan and the code. Two automated roles work on it. The Builder writes and fixes; the Critic reviews and changes nothing. A gate is passed only when the Critic approves, within a maximum number of rounds. The README sums it up: "You write the spec", the Builder and the Critic "work through three review gates", and "the run ends with a drafted `COMMIT_MSG`; you review and commit". peerloop itself never commits.

It can be used in two ways:

- as a command that drives the whole chain on its own (the automated run);
- gate by gate, with the `critic` command, by a person or by an interactive Claude Code session through the peerloop skill.

This documentation describes what the code does, feature by feature. What the code cannot tell is listed in [Open questions](open-questions.md).

## Modules

### Pipeline

The automated chain, from the specification to the drafted commit message.

- [Automated run](pipeline/automated-run.md): the `run` command, its six phases, the round limit, escalation, starting later and resuming.
- [Run status](pipeline/run-status.md): the `status` command, which shows where the last automated run stands.

### Review

One review by the Critic, and the guards that protect the project during Builder and Critic steps.

- [Critic pass](review/critic-pass.md): the `critic` command, one read-only review of a specification, a plan or code changes.
- [Code snapshot](review/code-snapshot.md): what the Critic is given at the code gate.
- [Roborev code gate](review/roborev-code-gate.md): the code gate carried out by roborev.
- [No-commit and read-only guard](review/no-commit-guard.md): the checks that the Builder made no commit and that the Critic changed nothing.

### Setup

- [Configuration](setup/configuration.md): the configuration files, environment variables and options.
- [Cleanup](setup/cleanup.md): the `clean` command.
- [Technical failures](setup/technical-failures.md): exit codes, time limits, missing tools, interruption.

### Claude Code plugin

- [Peerloop skill](claude-code-plugin/peerloop-skill.md): the gate loop followed by an interactive Claude Code session, its two workflows, its round limit and what it forbids.

## Interactions between modules

**How the modules work together**

```mermaid
flowchart LR
    H([Human]) -->|run, status| P[Pipeline]
    H -->|critic| R[Review]
    H -->|clean, configuration files| S[Setup]
    K[Claude Code plugin] -->|one critic pass per round| R
    P -->|one Critic pass per round of a gate| R
    P -->|reads the configuration| S
    R -->|reads the configuration| S
    S -->|clean removes the reviews and the code snapshot; with --all, the whole working folder and the commit message draft| P
    S -->|clean removes the reviews and the code snapshot| R
```

## Glossary

| Term | Meaning |
|---|---|
| Specification | The file that says what is to be built. The Critic reviews it at the `spec` gate, and reviews the plan and the code against it at the `plan` and `code` gates. When the code gate is carried out by roborev, that review is a general code review, made without the specification or the plan. |
| Plan | The implementation plan written from the specification. |
| Builder | The role that writes and fixes: the `claude` tool in an automated run, the interactive Claude Code session with the skill. |
| Critic | The role that reviews without changing anything: the `agy` tool, or roborev at the code gate when that option is on. |
| Gate | A review that must be approved before the work goes on. There are three: `spec`, `plan` and `code`. |
| Round | One review by the Critic at a gate. A fix by the Builder is followed by a new round. |
| Verdict | The outcome of a round: approved, or changes required. |
| Phase | One of the six steps of an automated run: `spec`, `plan-gen`, `plan`, `exec`, `code`, `commit-msg`. |
| Escalation | The stop of an automated run when a gate is still not approved at the round limit. |
| Review | The text written by the Critic in a round, kept in a file. |
| Decision Log | The section of the specification or the plan where a rejected remark of the Critic is recorded, with its reason. |
| Run record | What an automated run records about itself: phase, round, status, files. |
| Working folder | The folder where peerloop keeps its transient files (`.peerloop` by default). |
| Commit message draft | The file written at the end of an automated run, or by the Builder at the end of the skill's gate loop (`COMMIT_MSG` by default), for the human to review. |

*Generated with [peerdoc](https://github.com/piprim/peerdoc). Each sheet is checked against the code by an independent reader; a sheet that was not approved says so at its top.*
