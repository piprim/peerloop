# Open questions

What the code cannot tell. Each question comes from a feature sheet and is for the business to answer.

## pipeline / Automated run

- When a run is resumed after an escalation, the gate gets a full new set of rounds. Is that intended, or should the rounds already spent count?
  - **Answer:** Intended. Resuming is a human's decision to try again, so the rounds already spent do not count (README, `run`).
- With `--from`, a run can start at a late phase without any check that the earlier gates were ever approved. Is that an accepted shortcut, and for whom?
  - **Answer:** Accepted. It is for the person starting the run who has already done the skipped review themselves; they answer for it, since nothing checks it (README, `run`).
- The Builder is allowed to edit the specification written by the human, at all three gates. Is the human expected to re-read the specification before committing?
  - **Answer:** Yes. The run never commits: every change the Builder makes, to the specification included, is left for the human to review and commit (README, introduction; design specification, summary).
- An empty plan file passes the plan-writing phase, while an empty commit message is refused. Should an empty plan be refused too?
- The format of the commit message (72-character subject, blank line, body) is asked of the Builder but not verified. Is that enough?

## pipeline / Run status

- For a run that escalated, failed or was interrupted, the status command gives no hint about what to do next, while a stale run gets the command to continue it. Should the other statuses get a hint too?
- The command ends successfully whatever the status of the run, a failed or escalated one included. Is a script expected to read the `status:` line rather than the exit code?

## claude-code-plugin / Peerloop skill

- The skill's limit of 4 rounds per gate is fixed in its text and does not follow the `maxRounds` setting. Is a single fixed limit intended for interactive sessions, or should the setting apply?
- When the limit is reached, the session asks the human "how to proceed" without being given any options. Which outcomes are expected: more rounds, giving up, going on without approval?
- The skill's git rules (no commit on the base branch, no merge, no push, reset or clean) are instructions to the session that the `critic` command neither prevents nor detects between two rounds. Is trusting the session enough, or is a check expected?
- At a code gate carried out by roborev, a rejected suggestion recorded in the plan's Decision Log is not passed on to roborev. Should the session still record it, and how is a suggestion that keeps coming back meant to be settled?
- The skill's short description says the loop ends with "no commit", while its committing workflow commits on a feature branch. Which wording should the human rely on?
- The skill is to be used "after a spec file exists". Who writes that specification, and who is expected to start the skill: the human, or the session on its own?

## review / Critic pass

- When the Critic twice gives a reply without a clear verdict, the pass silently counts as "changes required". Should the user or the Builder be told that the verdict was not readable?
- The location given with `--out` is not checked: it can be outside the project and can overwrite an existing file. Is that freedom intended?
- A `--plan` option given at the `spec` gate is accepted and ignored. Should it be refused, or should the plan be mentioned to the Critic?
- The round number is not compared with earlier rounds, and the `critic` command keeps no record. Is the caller alone expected to keep count?
- The Critic is asked to report "substantive issues" only, and style remarks never justify requiring changes. Who decided that threshold, and is it meant to be adjustable per project?

## review / Code snapshot

- The total limit on the content of new files is fixed at 1 MiB, while the limit per file can be configured. Should the total be configurable too, and should a limit per file above the total be refused?
- New files are shown in the order git lists them, so the first ones use the allowance. Is that order acceptable, or should some files be shown first?
- Without a base, the snapshot shows everything that is not committed, whether or not the current work produced it. Is the human expected to start from a clean project?
- Files git already follows are shown in full, however large the differences. Is that intended for very large changes?
- Nothing checks that the Critic actually read the snapshot. Is the instruction to read it first considered enough?

## review / Roborev code gate

- With roborev, the code is no longer reviewed against the specification and the plan. Is a general code review an accepted replacement at that gate, or a complement that is still missing?
- A suggestion rejected by the Builder and recorded in the Decision Log is not passed on to roborev. How is a suggestion that roborev keeps raising meant to be settled?
- The `critic code` command still asks for the specification and the plan although roborev receives neither. Should they stay required?
- The model configured for the Critic is ignored at this gate without notice. Should the user be told?
- When roborev fails or gives no readable verdict, a change it made to the project is not reported. Is the failure message considered enough?
- With a base, the gate refuses to run on uncommitted work, including a new project configuration file. Is committing that file the expected practice?

## review / No-commit and read-only guard

- An additional Builder permission may name one of the four forbidden git commands. Which list prevails in the `claude` tool, and should peerloop refuse such an entry? (Marked as a deduction in the sheet: not verifiable in peerloop's code.)
- The checks only detect: after a failure, the commit or the changed files are left as they are. Is the human expected to repair by hand, and how?
- When a Builder step or a review fails, runs out of time or is interrupted, a commit or a change made meanwhile is not reported. Should the check still be made in those cases?
- The message always names the Critic ("critic modified the working tree") even when the user or another tool made the change. Should the message be neutral?
- The check does not see changes to ignored files, to the commit message draft or to the working folder, nor a push. Are those accepted limits?
- When writing the commit message, the Builder is told to touch nothing else, and nothing verifies it. Should that step be checked like a review?
- The `critic` command used alone applies none of the Builder restrictions to whoever fixes between two reviews. Is that the intended split between the automated run and the skill?

## setup / Configuration

- A misspelt setting name is ignored without notice. Should unknown names be refused, or at least reported?
- The working folder may be set to an existing folder of the project, which `clean --all` then removes entirely, and the commit message draft may be set to an existing untracked file, which is then deleted. Should such locations be refused?
- The project's file is looked for in the directory where the command is run, not at the root of the repository. Is running from a sub-directory a supported use?
- A project's file applies without confirmation and can add to what the Builder may run. Is the README's warning considered enough for repositories that are not trusted?
- `builder.provider`, `critic.provider`, `builder.backend` and `critic.backend` have no effect today, and the `pi` backend is refused. What are they meant for, and when?
- Lines added to git's local ignore list are never removed. Is that intended when a location changes?
- The time limits accept up to 2,147,483 seconds, about 24 days, and the round limit has no maximum. Are business limits expected?

## setup / Cleanup

- The command removes whatever is at the configured locations, without confirmation and without printing anything. Should it say what it removed, or ask first?
- Nothing prevents cleaning while an automated run is in progress. Should the command refuse, as `run` does when another run is alive?
- After a plain `clean`, the run record still names a review that no longer exists. Should the record be updated, or the status say so?
- A specification or a plan kept inside the working folder is removed with it, although the README says neither is deleted. Is keeping them there simply not supported?
- The lines added to git's local ignore list are left in place by `clean --all`. Is that intended?

## setup / Technical failures

- A failed, timed-out or interrupted call is never tried again. Is a manual `run --resume` or a new `critic` call the intended recovery in every case?
- Sign-in, network and service problems of the tools all appear as the same kind of failure. Should some be told apart, with advice to the user?
- `status` and `clean` do not react to an interruption. Is that acceptable, given how short they are?
- When a tool is stopped, programs it started itself may go on. Is that an accepted limit?
- `PEERLOOP_DEBUG` is turned on by any non-empty value, `0` included. Should `0` turn it off?
- git calls have no time limit and cannot be interrupted. Is that intended?
- Exit code 1 covers both a tool that failed and a rule broken during the work (a commit made, a change during a review). Should scripts be able to tell them apart?
