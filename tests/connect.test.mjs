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

test("the catalog checks prerequisites only on an explicit connect or recheck", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "connect-prerequisite-"));
  const lifetime = new AbortController();
  t.after(async () => { lifetime.abort(); await rm(root, { recursive: true, force: true }); });

  let larkInstalled = false;
  const checks = [];
  const adapter = {
    inspect: async ({ name }) => {
      checks.push(name);
      if (name === "Google Drive") return "setup_required";
      return larkInstalled ? "ready" : "install_required";
    },
    authorize: () => assert.fail("These requests must not start authorization"),
  };
  const connect = createConnect(root, lifetime.signal, { "remote-mcp": adapter, "lark-cli": adapter });

  assert.deepEqual(await connect.list(), {
    "google-drive": { kind: "connect" }, notion: { kind: "connect" }, "feishu-docs": { kind: "connect" },
  });
  assert.deepEqual(checks, []);

  assert.equal((await connect.begin("google-drive", "en")).kind, "setup_required");
  assert.equal((await connect.begin("feishu-docs", "en")).kind, "install_required");
  assert.deepEqual(checks, ["Google Drive", "Feishu Docs"]);

  larkInstalled = true;
  assert.equal((await connect.list())["feishu-docs"].kind, "install_required");
  assert.deepEqual(checks, ["Google Drive", "Feishu Docs"]);

  assert.equal((await connect.recheck("feishu-docs")).kind, "connect");
  assert.equal((await connect.state("feishu-docs")).kind, "connect");
  assert.deepEqual(checks, ["Google Drive", "Feishu Docs", "Feishu Docs"]);
});
