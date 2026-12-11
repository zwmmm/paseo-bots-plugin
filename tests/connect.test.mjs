import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnect } from "../server/connect.ts";

test("authorization is only initiated by begin, and disconnect denies old callers", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "connect-test-"));
  const lifetime = new AbortController();
  t.after(async () => { lifetime.abort(); await rm(root, { recursive: true, force: true }); });
  let launches = 0;
  let finish;
  const adapter = {
    inspect: async () => "ready",
    authorize: async (_app, context) => {
      launches++;
      context.onUrl("https://example.test/authorize");
      const credential = await new Promise((resolve) => { finish = resolve; });
      await context.commit(credential);
    },
    tools: async () => [
      { name: "notion-fetch", inputSchema: { type: "object" } },
      { name: "notion-delete", inputSchema: { type: "object" } },
    ],
    read: async () => ({ source: "https://example.test/doc" }),
  };
  const connect = createConnect(root, lifetime.signal, { "remote-mcp": adapter, "lark-cli": adapter });
  assert.equal((await connect.state("notion")).kind, "connect");
  assert.equal(launches, 0);
  assert.equal((await connect.begin("notion", "en")).kind, "waiting");
  const waiting = await connect.state("notion");
  assert.equal(waiting.kind, "waiting");
  await connect.cancel("notion");
  finish({ kind: "oauth", account: "First", accessToken: "private-token", clientId: "client" });
  assert.equal((await connect.state("notion")).kind, "cancelled");
  await connect.begin("notion", "en");
  finish({ kind: "oauth", account: "Test", accessToken: "private-token", clientId: "client" });
  for (let i = 0; i < 100 && (await connect.state("notion")).kind === "waiting"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const state = await connect.state("notion");
  assert.equal(state.kind, "connected");
  assert.equal(state.account, "Test");
  assert.doesNotMatch(JSON.stringify(state), /private-token/);
  assert.deepEqual((await connect.tools("notion")).map(({ name }) => name), ["notion-fetch"]);
  await assert.rejects(connect.read("notion", "notion-delete", {}), /CONNECT_TOOL_DENIED/);
  assert.deepEqual(await connect.read("notion", "notion-fetch", {}), { source: "https://example.test/doc" });
  await connect.disconnect("notion");
  await assert.rejects(connect.read("notion", "notion-fetch", {}), /CONNECT_UNAVAILABLE/);
});
