import assert from "node:assert/strict";
import test from "node:test";
import { teamMessagePreview } from "../client/team-message-preview.ts";

test("a Team reply is capped before its natural height is known", () => {
  assert.deepEqual(teamMessagePreview(undefined, false), { maxHeight: 240, showToggle: false, showFade: false });
});

test("only replies taller than 240 pixels show the collapsed preview controls", () => {
  for (const height of [239.9, 240]) {
    assert.deepEqual(teamMessagePreview(height, false), { maxHeight: 240, showToggle: false, showFade: false });
  }
  assert.deepEqual(teamMessagePreview(240.1, false), { maxHeight: 240, showToggle: true, showFade: true });
});

test("expanding a long reply removes the cap and fade and keeps the toggle", () => {
  assert.deepEqual(teamMessagePreview(380, true), { maxHeight: undefined, showToggle: true, showFade: false });
  assert.deepEqual(teamMessagePreview(200, true), { maxHeight: undefined, showToggle: false, showFade: false });
  assert.deepEqual(teamMessagePreview(380, false), { maxHeight: 240, showToggle: true, showFade: true });
});
