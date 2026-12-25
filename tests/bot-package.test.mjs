import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { createBotPackages } from "../server/bot-package.ts";
import { createEventTasks } from "../server/event-tasks.ts";
import { createMemoryStore } from "../server/memory.ts";
import { prepareMcpChange } from "../server/private-mcp.ts";
import { createReviews } from "../server/reviews.ts";
import { createSkills } from "../server/skills.ts";
import { createStarters } from "../server/starters.ts";
import { createStore } from "../server/store.ts";
import { reviewRpc } from "../shared/bots.ts";

const agent = { provider: "future-provider", model: "oak", modeId: "read" };
const scope = ["primary", "host-chat"];
async function setup(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "paseo-package-")));
  const password = process.env.PASEO_BOT_TRANSFER_PASSWORD;
  delete process.env.PASEO_BOT_TRANSFER_PASSWORD;
  t.after(async () => {
    if (password === undefined) delete process.env.PASEO_BOT_TRANSFER_PASSWORD;
    else process.env.PASEO_BOT_TRANSFER_PASSWORD = password;
    await rm(dir, { recursive: true, force: true });
  });
  async function host(name) {
    const root = join(dir, name);
    const store = createStore(root);
    const memories = createMemoryStore(root, store);
    const events = createEventTasks(root);
    const starters = createStarters(root);
    const mail = { id: randomUUID(), address: "demo@example.org", provider: "custom", send: true };
    const packages = createBotPackages({ root, store, memories, events, starters, mailboxes: async () => [mail] });
    const bot = await store.get("primary");
    await mkdir(store.workspace(bot.id), { recursive: true });
    const reviews = createReviews(store, root);
    async function propose(input) {
      const { creation, summary } = await packages.prepare(bot, input);
      const draft = await reviews.propose(...scope, creation);
      return { draft: reviewRpc.output.parse({ drafts: [draft] }).drafts[0], summary };
    }
    return { root, bot, store, memories, events, starters, packages, mail, propose, reviews };
  }
  return { dir, source: await host("from"), target: await host("to"), path: join(dir, "Ally.bot") };
}

const sourceProfile = { profileId: "source-only" };
const manual = { ...agent, thinkingOptionId: "high", options: { careful: true } };

for (const agentConfig of [sourceProfile, manual]) {
  const kind = "profileId" in agentConfig ? "Profile" : "manual settings";
  test(`export leaves the source ${kind} on its host`, async (t) => {
    const { source, path } = await setup(t);
    const bot = await source.store.update("primary", { agentConfig });
    await source.packages.export(bot, { path, include: ["bot"] });
    const data = JSON.parse(Buffer.from(unzipSync(await readFile(path))["manifest.json"]));
    assert.equal("agentConfig" in data.bot.profile, false);
    assert.deepEqual(bot.agentConfig, agentConfig);
    assert.deepEqual((await source.store.get(bot.id)).agentConfig, agentConfig);
  });

  test(`imports legacy ${kind} with host defaults or a local override`, async (t) => {
    const { source, target, path } = await setup(t);
    await source.packages.export(source.bot, { path, include: ["bot"] });
    const data = JSON.parse(Buffer.from(unzipSync(await readFile(path))["manifest.json"]));
    data.bot.profile.agentConfig = agentConfig;
    await writeFile(path, zipSync({ "manifest.json": Buffer.from(JSON.stringify(data)) }));
    const { draft } = await target.propose({ path, name: "Default" });
    assert.equal(draft.after.agentConfig, undefined);
    await target.reviews.resolve(...scope, draft.id, "confirm");
    const { draft: next } = await target.propose({ path, name: "Custom" });
    const local = "profileId" in agentConfig ? { profileId: "destination" } : { provider: "local", model: "elm" };
    await target.reviews.resolve(...scope, next.id, "confirm", [], { ...next.after, agentConfig: local });
    const [, defaults, custom] = await createStore(target.root).list();
    assert.equal(defaults.agentConfig, undefined);
    assert.deepEqual(custom.agentConfig, local);
  });
}

test("moves the five default sections between hosts after confirmation without launching anything", async (t) => {
  const { source, target, dir, path } = await setup(t);
  const profile = { name: "Oak", role: "Check releases", delegationNote: "Review builds.", color: "#8367ca", portrait: "bun",
    agentConfig: { ...agent, options: { careful: true } }, memoryEnabled: false, defaultMailboxId: source.mail.id };
  await source.store.bind("primary", "private-chat");
  const bot = await source.store.update("primary", profile);
  await source.starters.save("bot:primary", 0, [{ name: "Check", content: "Review the latest build." }]);
  const workspace = source.store.workspace(bot.id);
  await writeFile(join(workspace, "private.txt"), "unrelated workspace data");
  const writer = createSkills(workspace);
  for (const id of ["check", "paused"]) await writer.commitWrite({ id, description: "Check", body: "Inspect." }, "user", true);
  const resource = join(workspace, ".agents", "skills", "paused", "fixture");
  await writeFile(resource, Buffer.from([0, 255, 31]));
  await chmod(resource, 0o700);
  await writer.commitManagement({ action: "toggle", id: "paused", enabled: false });
  const { entry } = await source.memories.upsert(bot.id, { category: "rules", l2: "Use short summaries.", tags: ["review"], pinned: true });
  const { entry: old } = await source.memories.upsert(bot.id, { category: "events", l2: "Old event" });
  await source.memories.forget(bot.id, { target: old.id, revision: old.revision });
  const task = { trigger: { source: "webhook", event: "request" }, agent, prompt: "Check the build." };
  const original = await source.events.change(bot.id, { action: "create_event_task", task });
  await source.events.change(bot.id, { action: "create_event_task", task: { ...task, trigger: {
    source: "email", event: "message_received", connectionId: source.mail.id, folder: "INBOX", filters: [],
  } } });
  const changes = [
    { server: { name: "Docs", enabled: true, connection: { type: "http", url: "https://example.org/mcp" } },
      access: { type: "http", headers: [{ name: "Authorization", value: "private-header" }] } },
    { server: { name: "Tool", enabled: false, connection: { type: "stdio", command: process.execPath, args: ["subcommand"] } },
      access: { type: "stdio", env: [{ name: "VALUETEST", source: "value", value: "test" },
        { name: "KEY", source: "secret", value: "private-secret" }, { name: "PORT", source: "host", variable: "LOCAL_PORT" }] } },
  ];
  for (const change of changes) {
    const before = await source.store.readMcp(bot.id);
    const { config } = prepareMcpChange(before, { action: "create", ...change }, randomUUID());
    await source.store.writeMcp(bot.id, before.revision, config);
  }
  await assert.rejects(source.packages.export(bot, { path }), /BOT_PACKAGE_PASSWORD_REQUIRED/);
  process.env.PASEO_BOT_TRANSFER_PASSWORD = "local transfer fixture";
  const result = await source.packages.export(bot, { path });
  assert.deepEqual(result.include, ["bot", "skills", "mcp", "events", "memory"]);
  assert.equal(result.encrypted, true);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const otherPath = join(dir, "Copy.BOT");
  await copyFile(path, otherPath);
  process.env.PASEO_BOT_TRANSFER_PASSWORD = "incorrect";
  await assert.rejects(target.propose({ path: otherPath }), /BOT_PACKAGE_DECRYPT_FAILED/);
  process.env.PASEO_BOT_TRANSFER_PASSWORD = "local transfer fixture";
  const damaged = await readFile(otherPath);
  damaged[damaged.length - 1] ^= 1;
  await writeFile(otherPath, damaged);
  await assert.rejects(target.propose({ path: otherPath }), /BOT_PACKAGE_DECRYPT_FAILED/);
  await copyFile(path, otherPath);
  const { draft, summary } = await target.propose({ path: otherPath });
  assert.doesNotMatch(JSON.stringify([draft, result, summary]), /private-|short summaries|local transfer fixture/);
  assert.deepEqual(draft.packagedSkills, [{ id: "check", enabled: true }, { id: "paused", enabled: false }]);
  assert.doesNotMatch(JSON.stringify(draft), /Inspect\./);
  assert.equal((await target.store.list()).length, 1);
  await target.reviews.resolve(...scope, draft.id, "confirm");
  const [primary, restored] = await target.store.list();
  assert.equal(primary.name, "Ally");
  assert.equal(restored.primary, false);
  assert.notEqual(restored.id, bot.id);
  assert.equal(restored.agentId, null);
  assert.deepEqual(restored.history, []);
  for (const [key, value] of Object.entries({ ...profile, agentConfig: undefined, defaultMailboxId: target.mail.id })) assert.deepEqual(restored[key], value);
  assert.equal((await target.starters.get("bot:" + restored.id)).items[0].content, "Review the latest build.");
  const cwd = target.store.workspace(restored.id);
  assert.deepEqual(await createSkills(cwd).list(), await writer.list());
  assert.equal((await readdir(cwd)).includes("private.txt"), false);
  await createSkills(cwd).commitManagement({ action: "toggle", id: "paused", enabled: true });
  const copied = join(cwd, ".agents", "skills", "paused", "fixture");
  assert.deepEqual(await readFile(copied), Buffer.from([0, 255, 31]));
  assert.ok((await stat(copied)).mode & 0o100);
  assert.deepEqual(await target.memories.listEntries(restored.id, { includeArchived: true }),
    await source.memories.listEntries(bot.id, { includeArchived: true }));
  assert.equal((await target.memories.search(restored.id, { query: "summaries" })).results[0].uri, entry.uri);
  const { servers } = await target.store.readMcp(restored.id);
  assert.equal(servers.length, 2);
  for (const [i, server] of servers.entries()) {
    assert.equal(server.enabled, false);
    assert.deepEqual(server.access, changes[i].access);
    assert.deepEqual(server.connection, changes[i].server.connection);
    assert.notEqual(server.id, (await source.store.readMcp(bot.id)).servers[i].id);
  }
  assert.equal("privateMcp" in restored, false);
  const [webhook, mail] = await target.events.list(restored.id);
  assert.deepEqual(webhook, { ...task, enabled: false, id: webhook.id, revision: 1 });
  assert.equal(mail.trigger.connectionId, target.mail.id);
  assert.equal(mail.enabled, false);
  assert.notEqual(webhook.id, original.id);
  assert.notEqual((await target.events.connection(restored.id, webhook.id)).secret, (await source.events.connection(bot.id, original.id)).secret);
  assert.deepEqual(await target.events.pending(), []);
});

test("a partial ZIP contains only requested data and imports as a new named Bot", async (t) => {
  const { source, target } = await setup(t);
  const bot = await source.store.update("primary", { role: "Confidential role" });
  await source.memories.upsert(bot.id, { category: "rules", l2: "Use Spanish." });
  const saved = await source.packages.export(bot, { include: ["memory"] });
  assert.match(saved.path, /\.bot$/);
  const zip = unzipSync(await readFile(saved.path));
  assert.deepEqual(Object.keys(zip), ["manifest.json"]);
  const manifest = JSON.parse(Buffer.from(zip["manifest.json"]));
  assert.deepEqual(Object.keys(manifest).sort(), ["format", "memory", "version"]);
  assert.equal(manifest.memory[0].l2, "Use Spanish.");
  const invalid = { ...manifest, memory: [{ ...manifest.memory[0], uri: "mem://facts/wrong-category" }] };
  const badFile = join(target.root, "..", "invalid.bot");
  await writeFile(badFile, zipSync({ "manifest.json": Buffer.from(JSON.stringify(invalid)) }));
  await assert.rejects(target.propose({ path: badFile }), /BOT_IMPORT_INVALID_PACKAGE/);
  const { draft } = await target.propose({ path: saved.path, name: "New" });
  await target.reviews.resolve(...scope, draft.id, "confirm");
  const created = (await target.store.list()).at(-1);
  assert.equal(created.name, "New");
  assert.equal(created.role, "");
  assert.equal((await target.memories.listEntries(created.id))[0].l2, "Use Spanish.");
  assert.equal((await target.memories.listEntries("primary")).length, 0);
});

test("rejects unsafe exports, unrelated or malformed archives and replacement during review", async (t) => {
  const { source, target, path, dir } = await setup(t);
  const bot = source.bot;
  for (const name of ["../unsafe.bot", "demo.zip", "https://example.org/demo.bot", join(source.root, "bots", "outside.bot")]) {
    await assert.rejects(source.packages.export(bot, { path: name }), /BOT_PACKAGE_PATH/);
  }
  await source.packages.export(bot, { path, include: ["bot"] });
  await assert.rejects(source.packages.export(bot, { path }), /BOT_PACKAGE_EXISTS/);
  const { draft } = await target.propose({ path });
  const other = join(dir, "other.bot");
  await source.packages.export(bot, { path: other, include: ["events"] });
  await copyFile(other, path);
  await assert.rejects(target.reviews.resolve(...scope, draft.id, "confirm"), /BOT_PACKAGE_CHANGED/);
  await target.reviews.resolve(...scope, draft.id, "discard");
  const good = unzipSync(await readFile(path));
  const data = JSON.parse(Buffer.from(good["manifest.json"]));
  for (const patch of [{ format: "foreign" }, { version: 99 }, { bot: { id: "primary" } }, { memory: [{}] }]) {
    await writeFile(path, zipSync({ "manifest.json": Buffer.from(JSON.stringify({ ...data, ...patch })) }));
    await assert.rejects(target.propose({ path }), /BOT_IMPORT_INVALID_PACKAGE/);
  }
  await writeFile(path, zipSync({ ...good, "skills/../../outside": Buffer.from("bad") }));
  await assert.rejects(target.propose({ path }), /BOT_IMPORT_INVALID_PACKAGE/);
  await writeFile(path, "primary\n");
  await assert.rejects(target.propose({ path }), /BOT_IMPORT_INVALID_PACKAGE/);
  assert.deepEqual((await target.store.list()).map(b => b.id), ["primary"]);
  await truncate(path, 34 * 1024 * 1024);
  await assert.rejects(target.propose({ path }), /BOT_PACKAGE_LIMIT/);
  const alias = join(dir, "linked.bot");
  await symlink(other, alias);
  await assert.rejects(target.propose({ path: alias }), /BOT_PACKAGE_PATH/);
  const workspace = source.store.workspace(bot.id);
  await createSkills(workspace).commitWrite({ id: "demo", description: "Demo", body: "Hello" }, "user", true);
  await symlink(path, join(workspace, ".agents", "skills", "demo", "escape"));
  await assert.rejects(source.packages.export(bot, {}), /INVALID_SKILL_RESOURCE/);
});

test("a failed save rolls back private data, avatar, shortcuts and events and can be retried", async (t) => {
  const { source, target, path } = await setup(t);
  const face = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const range = [-10, 10];
  const json = JSON.stringify({ format: "bot-avatar-pack", version: 1, layers: { face }, rig: {
    head: { x: .5, y: .5, rx: .4, ry: .4, depth: .1 }, rest: { yaw: 0, pitch: 0 },
    headYaw: range, headPitch: range, gazeYaw: range, gazePitch: range, reach: 1, overflow: .1,
  } });
  const { id } = await source.store.uploadAvatar({ name: "demo.json", json });
  const bot = await source.store.update("primary", {}, { source: id, tint: "#83CBAC", expected: null });
  await source.starters.save("bot:primary", 0, [{ content: "Ready", name: "Test" }]);
  await source.memories.upsert(bot.id, { category: "facts", l2: "An example." });
  await source.events.change(bot.id, { action: "create_event_task", task: {
    trigger: { source: "paseo", event: "turn_finished" }, agent, prompt: "Summarize." } });
  await source.packages.export(bot, { path });
  const { draft } = await target.propose({ path });
  const blocked = join(target.root, "assistants.json.tmp");
  await mkdir(blocked);
  await assert.rejects(target.reviews.resolve(...scope, draft.id, "confirm"), /BOT_IMPORT_SAVE_FAILED/);
  assert.deepEqual((await target.store.list()).map(b => b.id), ["primary"]);
  assert.deepEqual(await readdir(join(target.root, "bots")), ["primary"]);
  assert.deepEqual(JSON.parse(await readFile(join(target.root, "starters.json"))).configs, {});
  assert.deepEqual(JSON.parse(await readFile(join(target.root, "event-tasks.json"))).tasks, []);
  assert.equal((await target.store.listAvatars()).length, 0);
  await rm(blocked, { recursive: true });
  await target.reviews.resolve(...scope, draft.id, "confirm");
  const copy = (await target.store.list()).at(-1);
  assert.equal(copy.avatar.tint, "#83CBAC");
  assert.notEqual(copy.avatar.source, id);
  assert.equal(await target.store.avatarSource(copy.avatar.source), json);
  assert.equal(await target.store.readAvatar(copy.id, copy.avatar.revision), await source.store.readAvatar(bot.id, bot.avatar.revision));
});

test("retains foreign absolute MCP paths disabled until a local executable is selected", async (t) => {
  const { source, target, path } = await setup(t);
  await source.packages.export(source.bot, { path, include: ["mcp"] });
  const zip = unzipSync(await readFile(path));
  const data = JSON.parse(Buffer.from(zip["manifest.json"]));
  const command = process.platform === "win32" ? "/usr/bin/node" : "C:\\Tools\\node.exe";
  data.mcp.push({ server: { name: "Reports", enabled: true, connection: { type: "stdio", command, args: [] } } });
  await writeFile(path, zipSync({ "manifest.json": Buffer.from(JSON.stringify(data)) }));
  const { draft } = await target.propose({ path });
  await target.reviews.resolve(...scope, draft.id, "confirm");
  const restored = (await target.store.list()).at(-1);
  const config = await target.store.readMcp(restored.id);
  const [item] = config.servers;
  assert.equal(item.enabled, false);
  assert.equal(item.connection.command, command);
  const enable = { action: "edit", id: item.id, version: 1, patch: { enabled: true } };
  assert.throws(() => prepareMcpChange(config, enable), /MCP_INVALID_COMMAND/);
  enable.patch.connection = { ...item.connection, command: process.execPath };
  assert.equal(prepareMcpChange(config, enable).after.enabled, true);
});

test("unmatched mailbox references cannot select a different local account with the same ID", async (t) => {
  const { source, target, path } = await setup(t);
  target.mail.id = source.mail.id;
  target.mail.address = "other@example.org";
  const bot = await source.store.update("primary", { defaultMailboxId: source.mail.id });
  await source.events.change(bot.id, { action: "create_event_task", task: { agent, prompt: "Check mail.", trigger: {
    source: "email", event: "message_received", connectionId: source.mail.id, folder: "INBOX", filters: [],
  } } });
  await source.packages.export(bot, { path });
  const { draft, summary } = await target.propose({ path });
  assert.equal(summary.missingMailboxes, 1);
  await target.reviews.resolve(...scope, draft.id, "confirm");
  const copy = (await target.store.list()).at(-1);
  assert.equal(copy.defaultMailboxId, null);
  assert.notEqual((await target.events.list(copy.id))[0].trigger.connectionId, target.mail.id);
});
