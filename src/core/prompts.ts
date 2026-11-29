import type { BuilderTask, Gate } from "./types.ts";

// Prompts name files by path and never inline them; each is passed as one argv element.
// The code snapshot is the exception: it travels on the critic's stdin, not in the prompt.
export const MAX_PROMPT_BYTES = 100_000;

export const FORMAT_REMINDER = `

REMINDER: your previous reply did not follow the output format. The final non-empty line of your reply must be exactly \`VERDICT: APPROVED\` or exactly \`VERDICT: CHANGES_REQUIRED\`, as plain text, with nothing after it. Do not write the other verdict line anywhere else.`;

export function assertPromptSize(prompt: string): void {
  const bytes = Buffer.byteLength(prompt);
  if (bytes > MAX_PROMPT_BYTES) throw new Error(`prompt is ${bytes} bytes, over the ${MAX_PROMPT_BYTES} byte limit`);
}

export function criticPrompt(i: { phase: Gate; specPath: string; planPath: string; snapshotPath?: string; round: number }): string {
  if (i.phase === "code" && i.snapshotPath === undefined) throw new Error("criticPrompt: the code phase needs a snapshotPath");
  const subject: Record<Gate, string> = {
    spec: `Review the specification at \`${i.specPath}\`.`,
    plan: `Review the implementation plan at \`${i.planPath}\` against the specification at \`${i.specPath}\`. Look for missing requirements and drift from the specification.`,
    code: `Review the code changes against the specification at \`${i.specPath}\` and the implementation plan at \`${i.planPath}\`.
The changes are in a code snapshot (branch, status, diff and untracked files). The snapshot content is supplied with this message, ahead of these instructions. If it is missing, read the snapshot file \`${i.snapshotPath}\`. If you can see neither, say so and end with \`VERDICT: CHANGES_REQUIRED\`. Read any repository file you need for context.`,
  };

  return `You are the Critic in a Builder/Critic review loop. This is review round ${i.round} of the ${i.phase} gate.

${subject[i.phase]}

You are read-only: do not exit plan mode, do not run shell commands, and do not write or edit any file. Reply with your review as text only.

Report only substantive issues: architectural flaws, logic bugs, unhandled edge cases, missing test coverage, security vulnerabilities, or spec/plan drift. For each issue, say where it is, why it matters and what would fix it. If you find no substantive issues, the verdict is \`VERDICT: APPROVED\`; if you find any substantive issue, it is \`VERDICT: CHANGES_REQUIRED\`. Style-only remarks never justify \`CHANGES_REQUIRED\`.

Respect documented trade-offs in \`## Decision Log\` sections of the spec or plan unless they introduce a concrete bug or security vulnerability.

Output contract: the final non-empty line of your reply must be exactly one of these two lines, as plain text with nothing after it:
VERDICT: APPROVED
VERDICT: CHANGES_REQUIRED
Do not write the other verdict line anywhere else in your reply.`;
}

export function builderPrompt(i: { task: BuilderTask; specPath: string; planPath: string; reviewPath?: string; commitMsgFile: string }): string {
  if (i.task.startsWith("fix-") && i.reviewPath === undefined) throw new Error(`builderPrompt: ${i.task} needs a reviewPath`);
  const files = `The specification is at \`${i.specPath}\`. The implementation plan path is \`${i.planPath}\`.`;
  const fix = (target: string, log: string) => `Address the latest Critic review at \`${i.reviewPath}\` by editing ${target}.
If you reject a Critic suggestion on technical grounds or because it violates user constraints, document the reason briefly under a \`## Decision Log\` section in ${log}.`;

  const work: Record<BuilderTask, string> = {
    "fix-spec": fix("the specification", "the specification"),
    "write-plan": `Write an implementation plan for the specification to \`${i.planPath}\`. If a plan file already exists at that path, rewrite it for this specification; it must not be left as is (an unchanged plan fails the run). Cover every requirement, including how it will be tested. Do not implement anything yet.`,
    "fix-plan": fix("the implementation plan (and the specification if needed)", "the plan or the specification"),
    "execute-plan": `Implement the plan, with tests, following the specification. Run the tests and make them pass.`,
    "fix-code": `${fix("the code and tests", "the plan or the specification")}
Then re-run the tests and make them pass.`,
    "write-commit-msg": `Write a commit message for the working-tree changes (including untracked files) to \`${i.commitMsgFile}\`: a subject line of at most 72 characters, a blank line, then a body saying what changed and why. Do nothing else: do not edit any other file, and do not stage files.`,
  };

  return `You are the Builder in a Builder/Critic review loop.

${files}

${work[i.task]}

Never run \`git commit\`, \`git push\`, \`git reset\` or \`git clean\`. Leave all changes in the working tree for the human to review and commit.`;
}
