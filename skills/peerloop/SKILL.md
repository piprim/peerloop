---
name: peerloop
description: Use after a spec file exists, to take it through spec, plan and code review gates with an independent read-only critic (Antigravity), ending with a drafted COMMIT_MSG and no commit.
---

# Peerloop

You are the Builder. The Critic is another model, run read-only by the `peerloop` CLI. You need a spec file, a git repository with at least one commit, and the Critic's CLI, `agy` (Antigravity) or `claude` when the project sets `critic.provider` to `anthropic`, installed and authenticated (plus `roborev` when the project sets `critic.withRoborev`).

## 1. Find the CLI

Use `peerloop` if it is on `PATH` (`command -v peerloop`). Otherwise use the copy shipped with this plugin:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/peerloop.mjs"
```

Below, `peerloop` means whichever of the two works. If neither does, stop and tell the human. Do not download it.

## 2. Choose where the work lives

Decide this before writing any code, and keep to it for the whole run:

- **Committing workflow** (for example the `superpowers` skills, which commit the spec, the plan and each task): the work must be on a branch of its own. Note the branch you start from as `<base>` (`git branch --show-current`, typically `master` or `main`). If you are on it, create a feature branch now (`git checkout -b <name>`). Never commit on `<base>`. Pass `--base <base>` to the `code` gate, so the Critic reviews everything since the branch left `<base>`; the CLI refuses to run on `<base>` itself.
- **Non-committing workflow**: leave every change uncommitted and omit `--base`. The `code` gate then reviews the uncommitted changes only.

## 3. Gate loop

Run the gates in order: `spec`, `plan`, `code`. For each, start at round 1, from the project directory:

```sh
peerloop critic spec --spec <spec> --round <n>
peerloop critic plan --spec <spec> --plan <plan> --round <n>
peerloop critic code --spec <spec> --plan <plan> --round <n> [--base <base>]
```

A critic pass can take more than 10 minutes: run it in the background or with the longest timeout you have, and do not edit files until it exits.

- Exit `0`: approved. Go to the next gate.
- Exit `10`: changes required. Read the review at the path printed on stdout (by default `.peerloop/reviews/<phase>-round-<n>.md`). Fix the substantive issues. Record each suggestion you reject, with its reason, under `## Decision Log` in the spec (`spec` gate) or the plan (`plan` and `code` gates). Re-run with `--round <n+1>`.
- Any other exit code: stop and show the human the error.

If the project sets `critic.withRoborev`, the `code` gate with `--base` reviews commits only: commit your fixes on the feature branch before re-running it (exit `2` tells you when you forgot).

## 4. Between gates

- After `spec` is approved, write the plan. Without another convention, put it next to the spec as `<spec>-plan.md`, where `<spec>` is the spec path without `.md` (`docs/x.md` gives `docs/x-plan.md`).
- After `plan` is approved, implement it, with tests, and run them.

With the `superpowers` skills, the gates slot in like this:

1. `brainstorming` writes the design doc: that is `<spec>`. Run the `spec` gate on it before `writing-plans`.
2. `writing-plans` writes the plan under `docs/superpowers/plans/`: pass that path as `--plan` every time. Run the `plan` gate before executing.
3. `subagent-driven-development` or `executing-plans` implements and commits on the feature branch. Run the `code` gate with `--base <base>` after its final review, and before `finishing-a-development-branch`.

## 5. Round limit

After 4 rounds on one gate without approval, stop and ask the human how to proceed. Never treat an unapproved gate as passed.

## 6. Finish

When `code` is approved, write the commit message to `COMMIT_MSG` (or the project's `paths.commitMsgFile`): in a committing workflow, one message covering the whole branch, for a squash merge. Tell the human to review and to commit or merge.

Never commit on `<base>`. Never merge into it, and never run `git push`, `git reset` or `git clean`, at any step. In a non-committing workflow, never run `git commit` either.
