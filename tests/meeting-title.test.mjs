import assert from "node:assert/strict";
import { test } from "node:test";

test("meeting title schema rejects controls without Unicode property escapes", async () => {
  const { z } = await import("zod");
  const { meetingTitle } = await import("../shared/meetings.ts");
  const pattern = z.toJSONSchema(meetingTitle).pattern;
  assert.equal(pattern.includes("\\p{"), false);
  assert.equal(pattern.includes("\\P{"), false);
  assert.equal(meetingTitle.safeParse("季度会").success, true);
  assert.equal(meetingTitle.safeParse("a\nb").success, false);
  assert.equal(meetingTitle.safeParse("a\u0000b").success, false);
  assert.equal(meetingTitle.safeParse("a\u007fb").success, false);
  assert.equal(meetingTitle.safeParse("a\u009fb").success, false);
  assert.equal(meetingTitle.safeParse("a\u2028b").success, false);
  assert.equal(meetingTitle.safeParse("a\u2029b").success, false);
});
