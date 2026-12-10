import assert from "node:assert/strict";
import test from "node:test";
import { privateMcpTimeline } from "../client/private-mcp-timeline.ts";

const botId = "primary";
const server = "04aa9721-7572-433c-89da-bf437c1e563f";
const failure = `  personal-assistants-${botId}-${server}: failed: MCP server requires authentication`;
const warning = (...lines) => ({
  item: { type: "notification", level: "warning", message: ["MCP servers need attention:", ...lines, "Run /mcp to fix."].join("\n") },
  phase: "complete",
});

test("rewrites private MCP authentication warnings using only server references", () => {
  assert.deepEqual(privateMcpTimeline.transform(warning(failure)), {
    items: [{ type: "plugin", kind: "private-mcp-authentication", version: 1, data: { botId, serverIds: [server] } }],
  });
});

test("keeps unrelated or mixed provider notifications intact", () => {
  assert.equal(privateMcpTimeline.transform(warning(failure, "  shared: failed: connection refused")), undefined);
  assert.equal(privateMcpTimeline.transform(warning(failure.replace("requires authentication", "timed out"))), undefined);
  assert.equal(privateMcpTimeline.transform(warning(failure.replace(server, "-".repeat(36)))), undefined);
  assert.equal(privateMcpTimeline.transform({ ...warning(failure), phase: "streaming" }), undefined);
});
