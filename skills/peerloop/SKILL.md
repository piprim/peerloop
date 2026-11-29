---
name: peerloop
description: Use after a spec file exists, to take it through spec, plan and code review gates with an independent read-only Gemini critic, ending with a drafted COMMIT_MSG and no commit.
---

# Peerloop

You are the Builder. Gemini, run by the `peerloop` CLI, is the Critic. You need a spec file, a git repository with at least one commit, and `gemini` installed and authenticated.

## 1. Find the CLI

Use `peerloop` if it is on `PATH` (`command -v peerloop`). Otherwise use the copy shipped with this plugin:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin/peerloop.mjs"
```

Below, `peerloop` means whichever of the two works. If neither does, stop and tell the human. Do not download it.

## 2. Gate loop

Run the gates in order: `spec`, `plan`, `code`. For each, start at round 1, from the project directory:

```sh
peerloop critic spec --spec <spec> --round <n>
peerloop critic plan --spec <spec> --plan <plan> --round <n>
peerloop critic code --spec <spec> --plan <plan> --round <n>
```

A critic pass can take more than 10 minutes: run it in the background or with the longest timeout you have, and do not edit files until it exits.

- Exit `0`: approved. Go to the next gate.
- Exit `10`: changes required. Read the review at the path printed on stdout (by default `.peerloop/reviews/<phase>-round-<n>.md`). Fix the substantive issues. Record each suggestion you reject, with its reason, under `## Decision Log` in the spec (`spec` gate) or the plan (`plan` and `code` gates). Re-run with `--round <n+1>`.
- Any other exit code: stop and show the human the error.

## 3. Between gates

- After `spec` is approved, write the plan next to the spec as `<spec>-plan.md`, where `<spec>` is the spec path without `.md` (`docs/x.md` gives `docs/x-plan.md`).
- After `plan` is approved, implement it, with tests, and run them.
- Use the `superpowers` planning and execution skills when they are available, but do not let them commit.

## 4. Round limit

After 4 rounds on one gate without approval, stop and ask the human how to proceed. Never treat an unapproved gate as passed.

## 5. Finish

When `code` is approved, write the commit message to `COMMIT_MSG` (or the project's `paths.commitMsgFile`) and tell the human to review and commit.

Never run `git commit`, `git push`, `git reset` or `git clean`, at any step.
