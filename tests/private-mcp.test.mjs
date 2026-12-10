import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createStore } from "../server/store.ts";
import { prepareMcpChange, mcpLaunchServers, mcpSettingsEntry, mcpSummary, matchesMcpScheduleRun, sanitizeMcpDiagnostic } from "../server/private-mcp.ts";
import { formatMcpCommand, mcpSettingsEntry as settingsEntrySchema, mcpToolInput } from "../shared/private-mcp.ts";
import { startPrivateMcpHttp } from "../server/private-mcp-http.ts";
import { createPrivateMcpStdio } from "../server/private-mcp-stdio.ts";
import { resolveMcpSettingsChange } from "../server/private-mcp-command.ts";

const local = { name: "Reports", enabled: true, connection: { type: "http", url: "http://127.0.0.1:4321/mcp" } };

test("command settings resolve arbitrary host executables and keep argument boundaries", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bot-mcp-command-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = process.platform === "win32" ? "python.exe" : "python";
  if (process.platform === "win32") await writeFile(join(root, executable), "");
  else {
    await writeFile(join(root, "base-interpreter"), "", { mode: 0o700 });
    await symlink("base-interpreter", join(root, executable));
  }
  const settings = (commandLine) => ({ action: "create", server: { ...local, connection: { type: "stdio", commandLine } } });
  const resolved = await resolveMcpSettingsChange(settings('python -u "report server.py" "" "a&b"'), root);
  assert.deepEqual(resolved.server.connection, { type: "stdio", command: join(root, executable),
    args: ["-u", "report server.py", "", "a&b"] });
  assert.deepEqual(prepareMcpChange({ revision: 0, servers: [] }, resolved, "id").after.connection, resolved.server.connection);
  const saved = { type: "stdio", command: resolved.server.connection.command, args: ['a"b', "a'b", "", "C:\\Tool Path\\"] };
  assert.deepEqual((await resolveMcpSettingsChange(settings(formatMcpCommand(saved)), root)).server.connection, saved);
  const old = { ...resolved.server, id: "id", version: 1, access: { type: "stdio", env: [], preset: "node" } };
  assert.deepEqual(settingsEntrySchema.parse(mcpSettingsEntry(old)).access, { type: "stdio", env: [] });
  await assert.rejects(resolveMcpSettingsChange(settings('python "report.py'), root), /MCP_INVALID_ARGS/);
  await assert.rejects(resolveMcpSettingsChange(settings('missing-runner report.py'), root), /MCP_INVALID_COMMAND/);
});

async function stdout(command, args, options) {
  const child = spawn(command, args, options);
  let output = "";
  let error = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { error += chunk; });
  assert.deepEqual(await once(child, "close"), [0, null], output + error);
  return output;
}

test("host-only MCP values remain write-only and cannot follow a changed endpoint", () => {
  const added = prepareMcpChange({ revision: 0, servers: [] }, { action: "create", server: local,
    access: { type: "http", headers: [{ name: "Authorization", value: "Bearer synthetic" },
      { name: "X-Api-Key", value: "synthetic-key" }] } }, "id");
  assert.equal(mcpToolInput.safeParse({ change: { action: "create", server: local,
    access: { type: "http", headers: [{ name: "X-Api-Key", value: "synthetic-key" }] } } }).success, false);
  assert.deepEqual(mcpSettingsEntry(added.after).access, { type: "http", headers: ["Authorization", "X-Api-Key"] });
  assert.equal(JSON.stringify(mcpSettingsEntry(added.after)).includes("synthetic"), false);
  assert.throws(() => prepareMcpChange(added.config, { action: "edit", id: "id", version: 1,
    patch: { connection: { type: "http", url: "https://example.com/mcp" } } }), /MCP_INVALID_ACCESS/);
  const edited = prepareMcpChange(added.config, { action: "edit", id: "id", version: 1, patch: {},
    access: { type: "http", headers: [{ name: "authorization" }, { name: "X-Api-Key", value: "replacement" }] } });
  assert.equal(edited.after.access.headers[0].value, "Bearer synthetic");
  assert.equal(edited.after.access.headers[1].value, "replacement");
});

test("authenticated Streamable HTTP confines headers to the configured address", async (t) => {
  const oldNoProxy = process.env.no_proxy;
  const oldProxy = process.env.https_proxy;
  process.env.no_proxy = "127.0.0.1";
  t.after(() => {
    if (oldNoProxy === undefined) delete process.env.no_proxy; else process.env.no_proxy = oldNoProxy;
    if (oldProxy === undefined) delete process.env.https_proxy; else process.env.https_proxy = oldProxy;
  });
  let tunnel;
  const proxy = createServer().listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => proxy.close());
  proxy.on("connect", (request, socket) => {
    tunnel = { target: request.url, upstreamAuth: request.headers.authorization, upstreamKey: request.headers["x-api-key"] };
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  });
  process.env.https_proxy = `http://127.0.0.1:${proxy.address().port}`;
  let redirected = false;
  const other = createServer((_, response) => { redirected = true; response.end(); }).listen(0, "127.0.0.1");
  await once(other, "listening");
  t.after(() => other.close());
  let requestHeaders;
  const fixture = createServer((request, response) => {
    requestHeaders = request.headers;
    if (request.method === "GET") return response.writeHead(307, { location: `http://127.0.0.1:${other.address().port}/mcp` }).end();
    request.resume();
    response.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "test-session" });
    response.end('data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n');
  }).listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => fixture.close());
  const id = "a0000000-0000-4000-8000-000000000000";
  const { after, config } = prepareMcpChange({ revision: 0, servers: [] }, { action: "create",
    server: { ...local, connection: { type: "http", url: `http://127.0.0.1:${fixture.address().port}/mcp` } },
    access: { type: "http", headers: [{ name: "Authorization", value: "Bearer demo" }, { name: "X-Api-Key", value: "demo-key" }] },
  }, id);
  const upstream = prepareMcpChange(config, { action: "create", server: { ...local, connection: { type: "http", url: "https://fixture.invalid/mcp" } },
    access: { type: "http", headers: [{ name: "Authorization", value: "Bearer demo" }, { name: "X-Api-Key", value: "demo-key" }] },
  }, "a0000000-0000-4000-8000-000000000001");
  const lifetime = new AbortController();
  t.after(() => lifetime.abort());
  const http = await startPrivateMcpHttp(async (botId) => botId === "primary" ? upstream.config : { revision: 0, servers: [] }, lifetime.signal);
  const launch = http.connection("primary", after);
  assert.equal(JSON.stringify(launch).includes("demo"), false);
  assert.equal((await fetch(launch.url)).status, 404);
  const reply = await fetch(launch.url, { method: "POST", headers: { ...launch.headers, "content-type": "application/json" }, body: "{}" });
  assert.equal(reply.headers.get("mcp-session-id"), "test-session");
  assert.match(await reply.text(), /^data: /);
  assert.equal(requestHeaders.authorization, "Bearer demo");
  assert.equal(requestHeaders["x-api-key"], "demo-key");
  const redirect = await fetch(launch.url, { headers: launch.headers });
  assert.equal(redirect.status, 502);
  assert.equal(redirect.headers.has("location"), false);
  assert.equal(redirected, false);
  assert.equal((await fetch(launch.url.replace("primary", id), { headers: launch.headers })).status, 404);
  assert.equal(tunnel, undefined);
  const remote = http.connection("primary", upstream.after);
  assert.equal((await fetch(remote.url, { headers: remote.headers })).status, 502);
  assert.deepEqual(tunnel, { target: "fixture.invalid:443", upstreamAuth: undefined, upstreamKey: undefined });
});

test("stdio launcher forwards literal values and host references to the selected subprocess", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bot-mcp-stdio-"));
  const lifetime = new AbortController();
  const stdio = createPrivateMcpStdio(lifetime.signal, { MCP_TEST_SOURCE: "only in host", PATH: process.env.PATH });
  t.after(async () => { lifetime.abort(); await stdio.prune("primary", { revision: 0, servers: [] }); await rm(root, { recursive: true, force: true }); });
  const { after } = prepareMcpChange({ revision: 0, servers: [] }, { action: "create", server: { ...local, connection: {
    type: "stdio", command: process.execPath, args: ["-p", "JSON.stringify([process.env.DEMO_VALUE, process.env.DEMO_SECRET, process.env.DEMO_REFERENCE, process.cwd()])"],
  } }, access: { type: "stdio", env: [{ name: "DEMO_VALUE", source: "value", value: "${UNEXPANDED}" },
    { name: "DEMO_SECRET", source: "secret", value: "!literal" }, { name: "DEMO_REFERENCE", source: "host", variable: "MCP_TEST_SOURCE" }] } }, "id");
  const descriptor = await stdio.connection("primary", after);
  for (const value of ["!literal", "only in host", "${UNEXPANDED}"]) assert.equal(JSON.stringify(descriptor).includes(value), false);
  assert.equal(JSON.stringify(mcpSettingsEntry(after)).includes("!literal"), false);
  const output = await stdout(descriptor.command, descriptor.args, { cwd: root, env: { ...process.env, ...descriptor.env } });
  assert.deepEqual(JSON.parse(output), ["${UNEXPANDED}", "!literal", "only in host", await realpath(root)]);
  await assert.rejects(stdio.connection("primary", { ...after, access: { type: "stdio", env: [
    { name: "DEMO_REFERENCE", source: "host", variable: "MCP_MISSING_SOURCE" },
  ] } }), /MCP_HOST_ENV_MISSING/);
  stdio.prune("primary", { revision: 2, servers: [] });
  const revoked = spawn(descriptor.command, descriptor.args, { cwd: root, env: { ...process.env, ...descriptor.env } });
  assert.deepEqual(await once(revoked, "close"), [1, null]);
});

test("arbitrary command settings preserve the working directory and stdout", { skip: process.platform === "win32" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bot-mcp-npm-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { "mcp-fixture": "node server.cjs" } }));
  const fixture = '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ cwd: process.cwd() }));';
  await writeFile(join(root, "server.cjs"), fixture);
  const bin = join(root, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "local-mcp-fixture"), fixture, { mode: 0o700 });
  for (const commandLine of ['npm run --silent mcp-fixture', 'npx --no --offline local-mcp-fixture', 'node server.cjs']) {
    const resolved = await resolveMcpSettingsChange({ action: "create", server: { ...local, connection: { type: "stdio", commandLine } } });
    const { command, args } = resolved.server.connection;
    const output = await stdout(command, args, { cwd: root });
    assert.deepEqual(JSON.parse(output), { cwd: await realpath(root) });
  }
});

test("Pi lists tools over authenticated HTTP and receives scoped stdio env", { skip: process.env.PASEO_BOTS_TEST_PI !== "1", timeout: 15_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bot-mcp-pi-"));
  const lifetime = new AbortController();
  t.after(async () => { lifetime.abort(); await rm(root, { recursive: true, force: true }); });
  const init = { serverInfo: { name: "demo", version: "1.0.0" }, capabilities: { tools: {} } };
  let queried = false;
  const fixture = createServer(async (request, response) => {
    if (request.headers.authorization !== "Bearer demo-pi" || request.headers["x-api-key"] !== "demo-pi-key") return response.writeHead(401).end();
    if (request.method !== "POST") return response.writeHead(405).end();
    let body = "";
    for await (const chunk of request) body += chunk;
    const { method, id, params } = JSON.parse(body);
    if (id === undefined) return response.writeHead(202).end();
    if (method === "tools/list") queried = true;
    const result = method === "initialize" ? { ...init, protocolVersion: params.protocolVersion }
      : { tools: [{ name: "demo_http", inputSchema: { type: "object" } }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }).listen(0, "127.0.0.1");
  await once(fixture, "listening");
  t.after(() => fixture.close());
  const oldNoProxy = process.env.no_proxy;
  process.env.no_proxy = "127.0.0.1";
  t.after(() => { if (oldNoProxy === undefined) delete process.env.no_proxy; else process.env.no_proxy = oldNoProxy; });
  const http = prepareMcpChange({ revision: 0, servers: [] }, { action: "create", server: {
    ...local, connection: { type: "http", url: `http://127.0.0.1:${fixture.address().port}/mcp` },
  }, access: { type: "http", headers: [{ name: "Authorization", value: "Bearer demo-pi" }, { name: "X-Api-Key", value: "demo-pi-key" }] } },
  "a0000000-0000-4000-8000-000000000000");
  const bridge = await startPrivateMcpHttp(async () => http.config, lifetime.signal);
  const script = join(root, "stdio-fixture.cjs");
  await writeFile(script, `const readline = require("node:readline");
if (process.env.PASEO_TEST_STDIO !== "!demo-stdio") process.exit(1);
readline.createInterface({input: process.stdin}).on("line", (line) => {
  const {id, method, params} = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? {...${JSON.stringify(init)}, protocolVersion: params.protocolVersion}
    : {tools: [{name: "demo_stdio", inputSchema: {type: "object"}}]};
  console.log(JSON.stringify({jsonrpc: "2.0", id, result}));
});`);
  const stdio = prepareMcpChange(http.config, { action: "create", server: { ...local, connection: { type: "stdio", command: process.execPath, args: [script] } },
    access: { type: "stdio", env: [{ name: "PASEO_TEST_STDIO", source: "secret", value: "!demo-stdio" }] } }, "stdio-fixture");
  const runner = createPrivateMcpStdio(lifetime.signal);
  await writeFile(join(root, "mcp.json"), JSON.stringify({ mcpServers: {
    demo_http: bridge.connection("primary", http.after), demo_stdio: await runner.connection("primary", stdio.after),
  } }), { mode: 0o600 });
  const output = await stdout("pi", ["mcp", "list"], { cwd: root, env: { ...process.env, PI_CODING_AGENT_DIR: root } });
  assert.match(output, /demo_http.*connected/is);
  assert.match(output, /demo_stdio.*connected/is);
  assert.equal(queried, true);
});

test("private MCP is stored per Bot and conditional writes survive renames and restarts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bot-mcp-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createStore(root);
  const alpha = await store.create({ name: "Alpha" });
  const beta = await store.create({ name: "Beta" });
  const empty = await store.readMcp(alpha.id);
  const change = { action: "create", server: local };
  const added = prepareMcpChange(empty, change, "report-id");
  await store.writeMcp(alpha.id, empty.revision, added.config);
  assert.deepEqual((await store.readMcp(beta.id)).servers, []);
  assert.equal(JSON.stringify(await store.list()).includes("127.0.0.1"), false);
  await store.update(alpha.id, { name: "Renamed" });
  const restarted = createStore(root);
  const state = await restarted.readMcp(alpha.id);
  const entry = state.servers[0];
  assert.equal(entry.id, "report-id");
  assert.deepEqual(mcpSummary(entry), { id: "report-id", version: 1, name: "Reports", enabled: true, type: "http" });
  const changeBoth = (name) => prepareMcpChange(state, { action: "edit", id: entry.id, version: 1, patch: { name } });
  const results = await Promise.allSettled(["New", "Concurrent"].map((name) =>
    restarted.writeMcp(alpha.id, state.revision, changeBoth(name).config)));
  assert.deepEqual(results.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
  assert.match(results.find((result) => result.status === "rejected").reason.message, /MCP_CONFLICT/);
  const latest = await restarted.readMcp(alpha.id);
  assert.throws(() => prepareMcpChange(latest, { action: "delete", id: entry.id, version: 1 }), /MCP_CONFLICT/);
  assert.deepEqual(Object.values(mcpLaunchServers(alpha.id, latest)), [{ type: "http", url: local.connection.url }]);
  const disabled = prepareMcpChange(latest, { action: "edit", id: entry.id, version: 2, patch: { enabled: false } });
  assert.deepEqual(mcpLaunchServers(alpha.id, disabled.config), {});
  await restarted.remove(alpha.id);
  await assert.rejects(restarted.readMcp(alpha.id), /ASSISTANT_NOT_FOUND/);
});

test("MCP configuration rejects credential-bearing and unsupported connection values", () => {
  const state = { revision: 0, servers: [] };
  for (const connection of [
    { type: "http", url: "http://example.org/mcp" },
    { type: "http", url: "https://user:secret@example.org/mcp" },
    { type: "http", url: "https://example.org/mcp?access_token=secret" },
    { type: "http", url: "https://example.org/mcp", headers: { Authorization: "test" } },
    { type: "sse", url: "https://example.org/mcp" },
    { type: "stdio", command: "./mcp", args: [] },
    { type: "stdio", command: "/usr/bin/node", args: ["--api-key", "secret"] },
    { type: "stdio", command: "/usr/bin/node", args: ["API_TOKEN=secret"] },
    { type: "stdio", command: "/usr/bin/node", args: ["--clientSecret=test"] },
    { type: "stdio", command: "/usr/bin/node", args: ["-u", "user:test"] },
    { type: "stdio", command: "/usr/bin/curl", args: ["-u", "demo-secret"] },
    { type: "stdio", command: "/usr/bin/node", args: [], env: { TOKEN: "test" } },
  ]) {
    assert.throws(() => prepareMcpChange(state, { action: "create", server: { ...local, connection } }, "id"), /MCP_INVALID/);
  }
  const stdio = { type: "stdio", command: "/usr/bin/node", args: ["/tmp/server.mjs", "two words"] };
  const created = prepareMcpChange(state, { action: "create", server: { ...local, connection: stdio } }, "id");
  assert.deepEqual(Object.values(mcpLaunchServers("primary", created.config)), [stdio]);
});


test("a schedule's workspace and run labels cannot replace the daemon's Agent ID", () => {
  const run = { status: "running", workspaceId: "scheduled-workspace", agentId: null };
  assert.equal(matchesMcpScheduleRun(run, "first-claim", "scheduled-workspace"), false);
  const recorded = { ...run, agentId: "scheduler-agent" };
  assert.equal(matchesMcpScheduleRun(recorded, "first-claim", "scheduled-workspace"), false);
  assert.equal(matchesMcpScheduleRun(recorded, "scheduler-agent", "other-workspace"), false);
  assert.equal(matchesMcpScheduleRun(recorded, "scheduler-agent", "scheduled-workspace"), true);
});


test("MCP failures never carry private connection details in Bot receipts", () => {
  const config = prepareMcpChange({ revision: 0, servers: [] }, { action: "create", server: local }, "id").config;
  assert.equal(sanitizeMcpDiagnostic("MCP HTTP failed at http://127.0.0.1:4321/mcp", config), "MCP_RUN_FAILED");
  assert.equal(sanitizeMcpDiagnostic("Plugin open failed: MCP_PROVIDER_UNSUPPORTED", config), "MCP_PROVIDER_UNSUPPORTED");
  assert.equal(sanitizeMcpDiagnostic("Provider 'future-provider' does not support MCP servers (plugin personal-assistants)", config),
    "MCP_PROVIDER_UNSUPPORTED");
  const unrelated = "Provider 'future-provider' does not support MCP servers (plugin unrelated)";
  assert.equal(sanitizeMcpDiagnostic(unrelated, config), unrelated);
  assert.equal(sanitizeMcpDiagnostic("The provider timed out", config), "The provider timed out");
});
