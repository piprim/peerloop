import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoborev, roborevArgs } from "../src/core/adapters/roborev.ts";
import { PeerloopError } from "../src/core/types.ts";

const JSON_PASS = '{"schema_version":3,"summary":"s","verdict":"pass","findings":[]}';
const JSON_FAIL = '{"schema_version":3,"summary":"s","verdict":"fail","findings":[]}';
const out = (json: string, md = "## Review\n\nbody\n") => `Running gemini review (model: , reasoning: fast)...\n\n${json}\n\n${md}`;
const fails1 = (re: RegExp) => (e: unknown) => e instanceof PeerloopError && e.exitCode === 1 && re.test(e.message);

test("roborev argv for uncommitted work", () => {
  assert.deepEqual(roborevArgs(), ["review", "--local", "--wait", "--agent", "gemini", "--dirty"]);
});

test("roborev argv names the claude-code agent when asked", () => {
  assert.deepEqual(roborevArgs(undefined, "claude-code"), ["review", "--local", "--wait", "--agent", "claude-code", "--dirty"]);
});

test("roborev argv with a fork point uses --since and never --dirty", () => {
  assert.deepEqual(roborevArgs("abc123"), ["review", "--local", "--wait", "--agent", "gemini", "--since=abc123"]);
});

test("roborev argv never carries a model, a review type, a spec or a plan", () => {
  for (const args of [roborevArgs(), roborevArgs("abc123")]) {
    assert.ok(!args.some((a) => /^--(model|type|spec|plan)/.test(a)), args.join(" "));
  }
});

test("a pass verdict is APPROVED and the review is the Markdown after the JSON line", () => {
  assert.deepEqual(parseRoborev(out(JSON_PASS)), { verdict: "APPROVED", review: "## Review\n\nbody" });
});

test("a fail verdict is CHANGES_REQUIRED", () => {
  assert.equal(parseRoborev(out(JSON_FAIL)).verdict, "CHANGES_REQUIRED");
});

test("the first JSON verdict line wins over one quoted in the review", () => {
  const r = parseRoborev(out(JSON_FAIL, 'quoted:\n{"verdict":"pass"}\nVERDICT: APPROVED\n'));
  assert.equal(r.verdict, "CHANGES_REQUIRED");
  assert.match(r.review, /VERDICT: APPROVED/);
});

test("with no Markdown part the review is the whole output", () => {
  const stdout = `Running gemini review...\n\n${JSON_PASS}\n`;
  assert.equal(parseRoborev(stdout).review, stdout.trim());
});

test("output without a JSON verdict line is a runtime failure showing the output", () => {
  assert.throws(() => parseRoborev("Running gemini review...\n\nagent error: quota\n"), fails1(/no verdict[\s\S]*quota/));
  assert.throws(() => parseRoborev(""), fails1(/no verdict/));
});

test("a JSON line without a verdict key is not a verdict", () => {
  assert.throws(() => parseRoborev(out('{"schema_version":3,"findings":[]}')), fails1(/no verdict/));
});

test("an unknown verdict value is a runtime failure naming it", () => {
  assert.throws(() => parseRoborev(out('{"schema_version":3,"verdict":"error","findings":[]}')), fails1(/unknown verdict: "error"/));
  assert.throws(() => parseRoborev(out('{"verdict":null}')), fails1(/unknown verdict: null/));
});

test("a line that starts with a brace but is not JSON is skipped", () => {
  assert.equal(parseRoborev(`{not json\n${JSON_PASS}\n\nok\n`).verdict, "APPROVED");
});
