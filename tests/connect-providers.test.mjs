import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from "undici";
import { connectApps } from "../shared/connect.ts";
import { createConnect } from "../server/connect.ts";
import { remoteMcpProvider } from "../server/connect-mcp.ts";
import { larkCliProvider } from "../server/connect-lark.ts";
import { obsidianProvider } from "../server/connect-obsidian.ts";
import { createAppleAppsProvider } from "../server/connect-apple.ts";

async function stateWhere(connect, app, predicate) {
  for (let i = 0; i < 100; i++) {
    const state = await connect.state(app);
    if (predicate(state)) return state;
    await delay(10);
  }
  assert.fail("Connector did not reach the expected state");
}

function override(t, key, value) {
  const old = process.env[key];
  process.env[key] = value;
  t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
}

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "paseo-connect-test-"));
  const lifetime = new AbortController();
  t.after(async () => { lifetime.abort(); await rm(root, { recursive: true, force: true }); });
  return { root, signal: lifetime.signal, connect: createConnect(root, lifetime.signal, {
    "remote-mcp": remoteMcpProvider, "lark-cli": larkCliProvider,
    "apple-apps": createAppleAppsProvider(async () => fileURLToPath(new URL("..", import.meta.url))), obsidian: obsidianProvider,
  }) };
}

test("Notion authorizes, refreshes credentials, and calls advertised MCP tools", async (t) => {
  const { root, connect } = await sandbox(t);
  override(t, "no_proxy", "127.0.0.1,mcp.notion.com");
  const previous = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  mock.enableNetConnect(/^127\.0\.0\.1:\d+$/);
  setGlobalDispatcher(mock);
  t.after(async () => { setGlobalDispatcher(previous); await mock.close(); });
  const notion = mock.get("https://mcp.notion.com");

  const metadata = { path: "/.well-known/oauth-protected-resource/mcp", method: "GET" };
  notion.intercept(metadata).reply(200, { resource: "https://mcp.notion.com/mcp",
    authorization_servers: ["https://mcp.notion.com"], scopes_supported: ["default"] }).times(3);
  notion.intercept({ path: "/.well-known/oauth-authorization-server", method: "GET" }).reply(200, {
    issuer: "https://mcp.notion.com", authorization_endpoint: "https://mcp.notion.com/authorize",
    token_endpoint: "https://mcp.notion.com/token", registration_endpoint: "https://mcp.notion.com/register",
    code_challenge_methods_supported: ["S256"],
  }).times(3);
  const redirects = [];
  notion.intercept({ path: "/register", method: "POST", body: (value) => {
    const registration = JSON.parse(value);
    assert.equal(registration.token_endpoint_auth_method, "none");
    redirects.push(registration.redirect_uris[0]);
    return true;
  } }).reply(201, { client_id: "notion-test-client" }).times(3);

  async function redirect(app) {
    await connect.begin(app, "zh");
    const waiting = await stateWhere(connect, app, ({ kind }) => kind === "waiting");
    const url = new URL(waiting.url);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    const callback = new URL(url.searchParams.get("redirect_uri"));
    assert.equal(callback.hostname, "127.0.0.1");
    callback.searchParams.set("state", url.searchParams.get("state"));
    return { url, callback };
  }
  const first = await redirect("notion");
  assert.equal(first.callback.origin + first.callback.pathname, redirects[0]);
  const wrongState = new URL(first.callback);
  wrongState.searchParams.set("state", "incorrect");
  assert.equal((await fetch(wrongState)).status, 400);
  assert.equal((await connect.state("notion")).kind, "waiting");
  first.callback.searchParams.set("error", "access_denied");
  const cancelled = await fetch(first.callback);
  assert.match(await cancelled.text(), /Notion 授权已取消/);
  await stateWhere(connect, "notion", ({ kind }) => kind === "cancelled");

  const retry = await redirect("notion");
  retry.callback.searchParams.set("code", "bad-code");
  notion.intercept({ path: "/token", method: "POST" }).reply(400, { error: "invalid_grant", error_description: "private diagnostic" });
  const failed = await (await fetch(retry.callback)).text();
  assert.match(failed, /Notion 授权失败/);
  assert.doesNotMatch(failed, /private diagnostic/);
  await stateWhere(connect, "notion", ({ kind }) => kind === "failed");

  const no = await redirect("notion");
  no.callback.searchParams.set("code", "notion-code");
  notion.intercept({ path: "/token", method: "POST", body: (value) => {
    const params = new URLSearchParams(value);
    assert.equal(params.get("code"), "notion-code");
    assert.equal(params.get("resource"), "https://mcp.notion.com/mcp");
    assert.equal(createHash("sha256").update(params.get("code_verifier")).digest("base64url"), no.url.searchParams.get("code_challenge"));
    return true;
  } }).reply(200, { access_token: "notion-private", refresh_token: "refresh-private", token_type: "bearer", expires_in: 1, workspace_name: null });
  mockMcp(notion, "/mcp", "notion-private", { name: "notion-get-self", inputSchema: { type: "object" } }, {},
    JSON.stringify({ workspace: { name: "Demo Workspace" }, user: { name: "", email: "notion@example.test" } }), 1);
  const connected = await (await fetch(no.callback)).text();
  assert.match(connected, /Notion 已连接/);
  assert.doesNotMatch(connected, /notion-private/);
  assert.equal((await connect.state("notion")).account, "notion@example.test");
  await assert.rejects(fetch(no.callback), /fetch failed/);
  notion.intercept({ path: "/token", method: "POST", body: (value) =>
    new URLSearchParams(value).get("refresh_token") === "refresh-private" })
    .reply(200, { access_token: "notion-current", token_type: "bearer", expires_in: 600 });

  function mockMcp(pool, path, token, tool, args, readResult, sessions = 2, extraResult) {
    const rpc = (method, result, times) => {
      const matcher = { path, method: "POST", headers: { authorization: "Bearer " + token },
        body: (value) => JSON.parse(value).method === method };
      pool.intercept(matcher).reply((request) => {
        const value = JSON.parse(request.body);
        return value.id === undefined ? { statusCode: 202 } : {
          statusCode: 200, responseOptions: { headers: { "content-type": "application/json" } },
          data: JSON.stringify({ jsonrpc: "2.0", id: value.id, result: result(value) }),
        };
      }).times(times);
    };
    const extra = { name: "delete_something", inputSchema: { type: "object" } };
    rpc("initialize", () => ({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } }), sessions);
    rpc("notifications/initialized", () => ({}), sessions);
    pool.intercept({ path, method: "GET" }).reply(405).times(sessions);
    rpc("tools/list", () => ({ tools: [tool, extra] }), sessions);
    rpc("tools/call", ({ params }) => {
      if (extraResult && params.name === extra.name) {
        assert.deepEqual(params.arguments, {});
        return { content: [{ type: "text", text: extraResult }] };
      }
      assert.equal(params.name, tool.name);
      assert.deepEqual(params.arguments, args);
      return { content: [{ type: "text", text: readResult }] };
    }, extraResult ? 2 : 1);
  }

  const notionArgs = { id: "https://example.test/public" };
  mockMcp(notion, "/mcp", "notion-current",
    { name: "notion-fetch", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
    notionArgs, "test page contents", 4, "simulated tool result");
  assert.deepEqual((await connect.tools("notion")).map(({ name }) => name), ["notion-fetch", "delete_something"]);
  assert.equal((await connect.read("notion", "delete_something", {})).content[0].text, "simulated tool result");
  await assert.rejects(connect.read("notion", "not_advertised_by_mcp", {}), /CONNECT_TOOL_DENIED/);
  assert.equal((await connect.read("notion", "notion-fetch", notionArgs)).content[0].text, "test page contents");
  const record = JSON.parse(await readFile(join(root, "connect", "notion.json"), "utf8"));
  assert.equal(record.credential.accessToken, "notion-current");
  assert.doesNotMatch(JSON.stringify(await connect.list()), /notion-current|refresh-private/);
  await connect.disconnect("notion");
  await assert.rejects(connect.read("notion", "notion-fetch", notionArgs), /CONNECT_UNAVAILABLE/);

  mock.assertNoPendingInterceptors();
});

test("Apple apps checks the host and exposes read tools after an explicit connection", async (t) => {
  const { root, connect } = await sandbox(t);
  const cwd = process.cwd();
  process.chdir(root);
  t.after(() => process.chdir(cwd));
  const app = "apple-apps";
  assert.equal((await connect.list())[app].kind, "connect");
  if (process.platform !== "darwin") {
    assert.equal((await connect.begin(app, "en")).kind, "platform_unsupported");
    return;
  }
  await connect.begin(app, "en");
  const state = await stateWhere(connect, app, ({ kind }) => kind !== "starting");
  assert.equal(state.kind, "connected");
  assert.equal(state.account, "macOS");
  const names = (await connect.tools(app)).map(({ name }) => name);
  assert.ok(names.includes("list-calendars"));
  assert.ok(names.includes("list-note-folders"));
  assert.ok(names.includes("list-safari-tabs"));
  assert.ok(!names.includes("send-email"));
  assert.ok(!names.includes("set-mode"));
  await assert.rejects(connect.read(app, "send-email", {}), /CONNECT_TOOL_DENIED/);
  await connect.disconnect(app);
  await assert.rejects(connect.tools(app), /CONNECT_UNAVAILABLE/);
});

test("Feishu connects to the host CLI login and only dispatches read-only commands", async (t) => {
  const { root, connect } = await sandbox(t);
  const path = join(root, "lark-cli");
  const terminalConfig = join(root, "terminal-cli");
  const commands = join(root, "commands");
  const identity = join(root, "identity");
  const policyMessage = "The requested scope is blocked by data security policy. Please check your data security settings. Access denied due to platform policy. If you have questions, contact customer support for help.";
  override(t, "PASEO_CONNECT_LARK_CLI", path);
  override(t, "LARKSUITE_CLI_CONFIG_DIR", terminalConfig);
  override(t, "https_proxy", "http://localhost:8888");
  override(t, "no_proxy", "127.0.0.1");
  override(t, "PASEO_TEST_UNRELATED_SECRET", "never-forward");
  await writeFile(identity, "none");
  await writeFile(path, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(commands)}, JSON.stringify(args) + "\\n");
if (args[0] === "--version") console.log("lark-cli version 1.0.101");
else if (args.join(" ") === "auth status --json") {
  const user = fs.readFileSync(${JSON.stringify(identity)}, "utf8");
  if (user === "blocked") {
    console.error(JSON.stringify({ ok: false, error: { message: ${JSON.stringify(policyMessage)}, hint: "private-hint" } }));
    process.exit(1);
  }
  const signedIn = user !== "bot" && user !== "none";
  console.log(JSON.stringify({ identity: signedIn ? "user" : user, appId: "private-app",
    identities: { bot: { available: user === "bot" }, user: signedIn ? { available: true, openId: user, userName: "Demo" } : { available: false } } }));
} else if (args[0] === "docs" || args[0] === "drive") {
  if (args.includes("--query=blocked")) {
    console.error(JSON.stringify({ ok: false, error: { message: ${JSON.stringify(policyMessage)} } }));
    process.exit(1);
  }
  console.log(JSON.stringify({ args, config: process.env.LARKSUITE_CLI_CONFIG_DIR, proxy: process.env.HTTPS_PROXY,
    exclude: process.env.NO_PROXY, forwardedSecret: !!process.env.PASEO_TEST_UNRELATED_SECRET }));
} else process.exit(2);
`, { mode: 0o700 });

  const app = "feishu-docs";
  assert.equal((await connect.list())[app].kind, "connect");
  await assert.rejects(readFile(commands), { code: "ENOENT" });
  assert.equal((await connect.begin(app, "zh")).kind, "reauthorize");
  await writeFile(identity, "bot");
  const application = await connect.recheck(app);
  assert.equal(application.kind, "connected");
  assert.equal(application.identity, "bot");
  const botSearch = await connect.read(app, "search_feishu_documents", { query: "plan" });
  assert.deepEqual(botSearch.args, ["drive", "+search", "--as", "bot", "--query=plan", "--page-size", "15", "--json"]);
  await connect.disconnect(app);
  await writeFile(identity, "blocked");
  assert.deepEqual((await connect.recheck(app)), { kind: "permission", providerMessage: policyMessage });
  await writeFile(identity, "ou_test");
  const connected = await connect.recheck(app);
  assert.equal(connected.kind, "connected");
  assert.equal(connected.account, "Demo");
  assert.equal(connected.identity, "user");
  assert.equal((await connect.recheck(app)).revision, connected.revision);
  assert.doesNotMatch(await readFile(join(root, "connect", app + ".json"), "utf8"), /private-app/);
  assert.deepEqual((await connect.tools(app)).map(({ name }) => name), ["search_feishu_documents", "read_feishu_document"]);

  const result = await connect.read(app, "read_feishu_document", { url: "https://demo.feishu.cn/docx/demo?tracking=yes" });
  assert.deepEqual(result.data, {
    args: ["docs", "+fetch", "--as", "user", "--doc", "https://demo.feishu.cn/docx/demo", "--doc-format", "markdown"],
    config: terminalConfig, proxy: "http://localhost:8888", exclude: "127.0.0.1", forwardedSecret: false,
  });
  const search = await connect.read(app, "search_feishu_documents", { query: "--unsafe; arbitrary text" });
  assert.deepEqual(search.args, ["docs", "+search", "--as", "user", "--query=--unsafe; arbitrary text", "--page-size", "15", "--json"]);
  await assert.rejects(connect.read(app, "search_feishu_documents", { query: "blocked" }), /permission/);
  assert.deepEqual((await connect.list())[app], { ...connected, providerMessage: policyMessage });
  assert.equal((await connect.read(app, "search_feishu_documents", { query: "plan" })).args[0], "docs");
  assert.equal((await connect.recheck(app)).kind, "connected");
  await assert.rejects(connect.read(app, "read_feishu_document", { url: "https://feishu.cn.example.test/docx/demo" }), /CONNECT_INVALID_ARGUMENTS/);
  await writeFile(identity, "ou_different_user");
  await assert.rejects(connect.tools(app), /reauthorize/);
  assert.equal((await connect.state(app)).kind, "reauthorize");
  const reconnected = await connect.recheck(app);
  assert.equal(reconnected.kind, "connected");
  assert.notEqual(reconnected.revision, connected.revision);
  await connect.disconnect(app);
  assert.equal((await connect.state(app)).kind, "connect");
  assert.equal(await readFile(identity, "utf8"), "ou_different_user");
  assert.doesNotMatch(await readFile(commands, "utf8"), /"login"|"logout"|"config"/);
});

test("a localhost exclusion bypasses a failing HTTP proxy while external provider traffic reports it", async (t) => {
  const { connect } = await sandbox(t);
  const proxy = createServer();
  proxy.on("connect", (_req, socket) => socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n"));
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => proxy.close());
  override(t, "https_proxy", "http://127.0.0.1:" + proxy.address().port);
  override(t, "no_proxy", "127.0.0.1");
  const local = createServer((_req, response) => response.end("loopback"));
  await new Promise((resolve) => local.listen(0, "127.0.0.1", resolve));
  t.after(() => local.close());
  const { connectFetch } = await import("../server/connect-oauth.ts");
  assert.equal(await (await connectFetch("http://127.0.0.1:" + local.address().port)).text(), "loopback");
  await connect.begin("notion", "en");
  const failed = await stateWhere(connect, "notion", ({ kind }) => kind !== "starting");
  assert.equal(failed.kind, "proxy_failed");
});
