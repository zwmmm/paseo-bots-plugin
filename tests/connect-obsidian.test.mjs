import { test } from "node:test";
import assert from "node:assert/strict";
import { mockObsidianNetwork } from "./fixtures/obsidian-mcp.mjs";
import { connectObsidian, obsidianProvider, readObsidian, writeObsidian } from "../server/connect-obsidian.ts";
import { connectApps } from "../shared/connect.ts";

test("Obsidian verifies host authentication and uses conditional writes for Markdown notes", async (t) => {
  const { server, tool, verify } = mockObsidianNetwork(t);
  const env = process.env.no_proxy;
  process.env.no_proxy = "127.0.0.1";
  t.after(() => {
    if (env === undefined) delete process.env.no_proxy;
    else process.env.no_proxy = env;
  });

  const headers = { authorization: "Bearer test-secret" };
  const signal = new AbortController().signal;
  const status = (authenticated, version = "5.6.0") => ({ authenticated, service: "Obsidian Local REST API", versions: { self: version } });
  server.intercept({ path: "/", headers }).reply(200, status(false));
  await assert.rejects(connectObsidian("test-secret", signal), /OBSIDIAN_AUTH/);
  server.intercept({ path: "/", headers }).reply(200, status(true, "5.5.2"));
  await assert.rejects(connectObsidian("test-secret", signal), /OBSIDIAN_VERSION/);
  server.intercept({ path: "/", headers }).reply(200, status(true));
  const credential = await connectObsidian("test-secret", signal);
  await assert.rejects(readObsidian(credential, "../private.md", signal), /OBSIDIAN_PATH/);
  await assert.rejects(readObsidian(credential, ".obsidian/config.md", signal), /OBSIDIAN_PATH/);
  server.intercept({ path: "/", headers }).reply(200, status(true));
  const path = "Project notes/2026.12/log book.md";
  tool("test-secret", "vault_read", { path }, { body: { path, content: "old body", version: "v1" } });
  assert.deepEqual(await readObsidian(credential, path, signal), { path, markdown: "old body", version: "v1" });

  const matchingNote = { filename: "log book.md", score: -1, matches: [{ context: "project log" }] };
  server.intercept({ method: "POST", path: "/search/simple/?query=project&contextLength=100&maxResults=20&maxMatchesPerFile=5", headers })
    .reply(200, [matchingNote, { filename: ".obsidian/private.md", score: -1, matches: [] }]);
  const tools = await obsidianProvider.tools(connectApps.obsidian, credential, { root: "", signal });
  assert.deepEqual(tools.map(({ name }) => name), ["search_obsidian_notes", "read_obsidian_note"]);
  assert.deepEqual(await obsidianProvider.read(connectApps.obsidian, credential, "search_obsidian_notes", { query: "project" }, { root: "", signal }), [matchingNote]);

  server.intercept({ path: "/", headers }).reply(200, status(true));
  tool("test-secret", "vault_write", { path: "new.md", content: "# New", ifNoneMatch: "*" }, { body: { message: "OK", version: "v2" } });
  assert.equal(await writeObsidian(credential, { operation: "create", path: "new.md", markdown: "# New" }, signal), "done");

  server.intercept({ path: "/", headers }).reply(200, status(true));
  tool("test-secret", "vault_append", { path, content: "appendix", ifMatch: "v1" }, { isError: true, body: "If-Match named v1, but the file is now at version v2." });
  assert.equal(await writeObsidian(credential, { operation: "append", path, markdown: "appendix", version: "v1" }, signal), "conflict");

  server.intercept({ path: "/", headers }).reply(200, status(true));
  tool("test-secret", "vault_write", { path, content: "replacement", ifMatch: "v1" }, new Error("socket closed"));
  assert.equal(await writeObsidian(credential, { operation: "replace", path, markdown: "replacement", version: "v1" }, signal), "unknown");
  verify();

  const proxy = process.env.http_proxy;
  process.env.no_proxy = "example.test";
  process.env.http_proxy = "http://127.0.0.1:1";
  try {
    await assert.rejects(connectObsidian("test-secret", signal), /OBSIDIAN_PROXY/);
  } finally {
    if (proxy === undefined) delete process.env.http_proxy;
    else process.env.http_proxy = proxy;
  }
});
