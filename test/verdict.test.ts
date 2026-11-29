import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVerdict } from "../src/core/verdict.ts";

const cases: [string, string, string][] = [
  ["approves an exact trailing verdict", "Looks fine.\nVERDICT: APPROVED", "APPROVED"],
  ["approves with trailing newlines", "ok\nVERDICT: APPROVED\n\n\n", "APPROVED"],
  ["approves through ANSI colour codes", "ok\n\x1b[32mVERDICT: APPROVED\x1b[0m\n", "APPROVED"],
  ["approves with CRLF line endings", "ok\r\nVERDICT: APPROVED\r\n", "APPROVED"],
  ["reports changes required", "bug\nVERDICT: CHANGES_REQUIRED\n", "CHANGES_REQUIRED"],
  ["rejects a missing verdict", "all good, ship it", "MALFORMED"],
  ["rejects a verdict followed by caveats", "VERDICT: APPROVED\nbut fix the tests first", "MALFORMED"],
  ["rejects a mid-sentence verdict", "I would say VERDICT: APPROVED", "MALFORMED"],
  ["rejects conflicting verdict lines", "VERDICT: CHANGES_REQUIRED\nmore\nVERDICT: APPROVED", "MALFORMED"],
  ["rejects empty output", "", "MALFORMED"],
  ["rejects whitespace-only output", " \n\t\n", "MALFORMED"],
  ["rejects an unknown token", "VERDICT: MAYBE", "MALFORMED"],
  ["approves through an OSC hyperlink ended by BEL", "ok\n\x1b]8;;https://x.invalid\x07VERDICT: APPROVED\x1b]8;;\x07\n", "APPROVED"],
  ["approves through an OSC hyperlink ended by ST", "ok\n\x1b]8;;https://x.invalid\x1b\\VERDICT: APPROVED\x1b]8;;\x1b\\\n", "APPROVED"],
  ["approves through a lone ESC sequence", "ok\n\x1b7VERDICT: APPROVED\x1b8\n", "APPROVED"],
  ["rejects a conflicting verdict hidden behind an unterminated OSC", "x\x1b]0;t\nVERDICT: CHANGES_REQUIRED\n\x07\nVERDICT: APPROVED\n", "MALFORMED"],
  ["rejects output that is only escape sequences", "\x1b[0m\x1b]0;title\x07\x1b7\n", "MALFORMED"],
];
for (const [name, input, status] of cases) {
  test(name, () => assert.equal(parseVerdict(input).status, status));
}
test("accepts a repeated identical verdict", () =>
  assert.equal(parseVerdict("VERDICT: APPROVED\nagain\nVERDICT: APPROVED").status, "APPROVED"));
test("returns the raw last line when malformed", () =>
  assert.deepEqual(parseVerdict("a\nnot a verdict\n"), { status: "MALFORMED", rawLastLine: "not a verdict" }));
