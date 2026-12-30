import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, extname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { createEventTasks, EVENT_RUN_KEY } from "../server/event-tasks.ts";
import { EXTRACTOR_METADATA_KEY } from "../server/memory-extractor.ts";
import { createScheduleReportStore } from "../server/schedule-reports.ts";
import { createStore } from "../server/store.ts";
import { BOT_METADATA_KEY, SCHEDULE_RESULT_KIND } from "../shared/bots.ts";
import { DELEGATION_BOT_KEY, DELEGATION_TASK_KEY } from "../shared/delegation.ts";
import { TEAM } from "../shared/teams.ts";

const repo = new URL("../", import.meta.url).href;
const loader = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "@getpaseo/plugin/server" && context.parentURL?.startsWith(repo) && context.parentURL.endsWith(".ts")) {
    return nextResolve(new URL("./fixtures/agent-tools.mjs", import.meta.url).href, context);
  }
  return nextResolve(context.parentURL?.startsWith(repo) && !context.parentURL.includes("/node_modules/") &&
    specifier.startsWith(".") && !extname(specifier) ? specifier + ".ts" : specifier, context);
} });
let contribute;
try {
  ({ default: contribute } = await import("../index.server.ts"));
} finally {
  loader.deregister();
}

test("Bot result cards belong to the main chat, not the chat that produced them", async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "paseo-result-cards-")));
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });

  const data = join(home, "plugin-data", "personal-assistants");
  const botsRoot = join(data, "bots");
  await mkdir(botsRoot, { recursive: true });
  await writeFile(join(home, "local-credential"), "test-credential");
  const bin = join(home, "bin");
  await mkdir(bin, { recursive: true });

  const runtime = {
    agents: new Map(), workspaces: new Map(), timelines: new Map(), appendError: new Map(),
    deleted: new Set(), pageSize: new Map(), unreadablePage: new Map(), refetches: new Map(), schedules: [], runs: new Map(),
    seq: 1, clock: Date.UTC(2026, 0, 1), hooks: undefined,
  };

  const daemonServer = createServer();
  const daemon = new WebSocketServer({ server: daemonServer, path: "/ws" });
  daemon.on("connection", (ws) => ws.on("message", (frame) => {
    const parsed = JSON.parse(frame);
    if (parsed.type === "hello") {
      ws.send(JSON.stringify({ type: "session", message: { type: "status", payload: { status: "server_info", serverId: "fixture" } } }));
      return;
    }
    const message = parsed.message ?? parsed;
    if (message.type === "schedule/list") {
      ws.send(JSON.stringify({ type: "session", message: { type: "schedule/list/response",
        payload: { requestId: message.requestId, schedules: runtime.schedules, error: null } } }));
    } else if (message.type === "schedule/logs") {
      ws.send(JSON.stringify({ type: "session", message: { type: "schedule/logs/response",
        payload: { requestId: message.requestId, runs: runtime.runs.get(message.scheduleId) ?? [], error: null } } }));
    }
  }));
  daemonServer.listen(0, "127.0.0.1");
  await once(daemonServer, "listening");
  t.after(async () => {
    for (const socket of daemon.clients) socket.terminate();
    await new Promise((resolve) => daemon.close(resolve));
    await new Promise((resolve) => daemonServer.close(resolve));
  });
  const status = JSON.stringify({ listen: "127.0.0.1:" + daemonServer.address().port });
  const shim = join(bin, process.platform === "win32" ? "paseo.cmd" : "paseo");
  await writeFile(shim, process.platform === "win32" ? "@echo " + status + "\r\n"
    : "#!/bin/sh\nprintf '%s\\n' '" + status + "'\n", { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = bin + delimiter + previousPath;
  t.after(() => { process.env.PATH = previousPath; });

  const timelines = (id) => {
    if (!runtime.timelines.has(id)) runtime.timelines.set(id, []);
    return runtime.timelines.get(id);
  };
  const timelineHandle = (id) => ({
    async append(item) {
      if (runtime.deleted.has(id)) throw new Error("Unknown agent '" + id + "' requestType=agent.timeline.append.request");
      const failure = runtime.appendError.get(id)?.(item);
      if (failure) throw failure;
      timelines(id).push({ item, timestamp: new Date(runtime.clock++).toISOString(), seqEnd: runtime.seq++ });
    },
    async refetch(options = {}) {
      if (runtime.deleted.has(id)) throw new Error("Agent not found: " + id);
      // Card lookups read whole pages. Limited reads belong to other features, such as conversation starters.
      if (!options.limit) runtime.refetches.set(id, (runtime.refetches.get(id) ?? 0) + 1);
      const entries = timelines(id);
      if (options.projection === "projected") {
        const ordered = [...entries].sort((a, b) => a.seqEnd - b.seqEnd);
        return { entries: options.limit ? ordered.slice(-options.limit) : ordered, hasOlder: false };
      }
      const size = runtime.pageSize.get(id) ?? Infinity;
      const end = options.cursor?.end ?? entries.length;
      if (Math.floor((entries.length - end) / size) === runtime.unreadablePage.get(id)) throw new Error("Page unavailable");
      const start = Math.max(0, end - size);
      return { entries: entries.slice(start, end).map(({ item }) => ({ item })), hasOlder: start > 0, startCursor: { end: start } };
    },
  });
  const agentHandle = (id) => ({
    id,
    address: { serverId: "self", agentId: id },
    async refresh() {
      if (runtime.deleted.has(id)) throw new Error("Agent not found: " + id);
      return { agent: runtime.agents.get(id) };
    },
    async setMetadata(patch) {
      const agent = runtime.agents.get(id);
      if (!agent) return;
      agent.metadata = { ...agent.metadata };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined) delete agent.metadata[key];
        else agent.metadata[key] = value;
      }
    },
    async commands() { return { commands: [] }; },
    async archive() {},
    timeline: timelineHandle(id),
  });
  const workspaceHandle = (id) => ({
    id,
    async refresh() { return runtime.workspaces.get(id) ?? null; },
    async setTitle(title) {
      const workspace = runtime.workspaces.get(id);
      if (workspace) workspace.title = title;
      return workspace;
    },
    agents: { create: (input) => createWorkspaceAgent(id, input) },
  });
  const createWorkspaceAgent = async (workspaceId, input) => {
    const workspace = runtime.workspaces.get(workspaceId);
    const id = input.agentId;
    const agent = {
      id, cwd: workspace.workspaceDirectory, workspaceId, background: Boolean(input.background),
      parentAgentId: null, labels: input.labels ?? {}, metadata: input.metadata ?? {},
      status: "idle", provider: input.config?.provider ?? "codex", title: input.title ?? null,
      createdAt: new Date(runtime.clock++).toISOString(),
    };
    runtime.agents.set(id, agent);
    runtime.timelines.set(id, []);
    const hook = runtime.hooks?.get("agent.create.after");
    if (hook) await hook({ agent }, { paseo });
    return { id, address: { serverId: "self", agentId: id } };
  };
  const paseo = {
    hosts: { list: async () => ({ self: { serverId: "self", label: "Self" }, hosts: [] }) },
    providers: {
      listAvailable: async () => ({ providers: [{ provider: "codex", available: true }] }),
      listModels: async () => ({ models: [{ id: "model", isDefault: true }] }),
      listModes: async () => ({ modes: [] }),
    },
    projects: { list: async () => ({ projects: [{ projectId: "project", projectRootPath: botsRoot }] }) },
    workspaces: {
      list: async () => ({ entries: [...runtime.workspaces.values()], pageInfo: { nextCursor: null } }),
      ref: (id) => workspaceHandle(id),
      create: async ({ source }) => {
        const id = "wks-" + randomUUID();
        runtime.workspaces.set(id, { id, projectId: "project", background: true, title: "Bot",
          projectRootPath: botsRoot, workspaceDirectory: source.path });
        return workspaceHandle(id);
      },
    },
    agents: {
      list: async () => ({ entries: [...runtime.agents.values()].map((agent) => ({ agent })), pageInfo: { nextCursor: null } }),
      ref: (id) => agentHandle(id),
    },
  };

  function startPlugin() {
    const hooks = new Map();
    const handlers = new Map();
    const dispose = contribute({
      registerSettings: ({ id, schema }) => ({
        read: async () => id === "global-context"
          ? { status: "ready", values: schema.parse({}) }
          : { status: "ready", values: schema.parse({}) },
      }),
      addHook: (name, handler) => { hooks.set(name, handler); return () => hooks.delete(name); },
      handle: (contract, handler) => { handlers.set(contract.name, handler); return () => handlers.delete(contract.name); },
    });
    runtime.hooks = hooks;
    const rpc = (input) => handlers.get("assistants")(input, { paseo });
    return { hooks, handlers, dispose, rpc };
  }
  let plugin = startPlugin();
  t.after(async () => { await plugin.dispose(); });
  const store = createStore(data, false);
  const reports = createScheduleReportStore(data);
  await plugin.rpc({ op: "list", local: true });

  function addWorkspace(botId) {
    const id = "wks-" + botId;
    const cwd = join(botsRoot, botId, "workspace");
    runtime.workspaces.set(id, { id, projectId: "project", background: true, title: "Bot",
      projectRootPath: botsRoot, workspaceDirectory: cwd });
    return { id, cwd };
  }
  function addAgent(id, workspace, overrides = {}) {
    const agent = {
      id, cwd: workspace.cwd, workspaceId: workspace.id, background: false, parentAgentId: null,
      labels: {}, metadata: {}, status: "idle", provider: "codex",
      createdAt: new Date(runtime.clock++).toISOString(), ...overrides,
    };
    runtime.agents.set(id, agent);
    runtime.timelines.set(id, []);
    return agent;
  }
  async function completedRun(botId, runId, turnId = "turn-" + runId, text = "Report " + runId) {
    const runnerId = "runner-" + runId;
    const runner = {
      id: runnerId, cwd: botsRoot, workspaceId: null, background: true, parentAgentId: null, labels: {},
      metadata: { "personal-assistants.schedule-run": { botId, runId } },
    };
    runtime.agents.set(runnerId, runner);
    runtime.timelines.set(runnerId, [{ item: { type: "assistant_message", text }, turnId,
      timestamp: new Date(runtime.clock++).toISOString(), seqEnd: runtime.seq++ }]);
    await plugin.hooks.get("agent.turn.after")({ agent: runner, turnId, outcome: { kind: "completed" } }, { paseo });
    return runnerId;
  }
  function cardEntries(agentId) {
    return timelines(agentId).map(({ item }) => item)
      .filter((item) => item.type === "plugin" && item.kind === SCHEDULE_RESULT_KIND);
  }
  function finishedSchedule(run) {
    const at = new Date(runtime.clock++).toISOString();
    const id = "schedule-" + run.id;
    runtime.schedules.push({ id, name: "Recovered", prompt: "Report", cadence: { type: "cron", expression: "0 0 1 1 *", timezone: "UTC" },
      target: { type: "new-agent", config: { provider: "codex", cwd: botsRoot } }, status: "active", createdAt: at, updatedAt: at,
      nextRunAt: null, lastRunAt: null, pausedAt: null, expiresAt: null, maxRuns: null });
    runtime.runs.set(id, [{ scheduledFor: at, startedAt: at, endedAt: at, agentId: null, output: null, error: null, ...run }]);
    return id;
  }
  async function until(check, description) {
    for (const end = Date.now() + 3_000; Date.now() < end; await delay(10)) if (await check()) return;
    throw new Error("Timed out waiting for " + description);
  }
  const botList = async () => (await plugin.rpc({ op: "list", local: true })).bots;

  await t.test("delivery to an archived main chat keeps the card and unread badge for the next main chat", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Archived delivery" } });
    const workspace = addWorkspace(bot.id);
    addAgent("old-main", workspace, { archivedAt: new Date(runtime.clock).toISOString(),
      metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "old-main", false);
    runtime.appendError.set("old-main", () => new Error(
      "Unknown agent 'old-main' requestType=agent.timeline.append.request code=handler_error"));

    await completedRun(bot.id, "run-archived");
    assert.deepEqual(cardEntries("old-main"), []);
    const pending = await reports.read(bot.id);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].id, "schedule:run-archived");
    assert.equal(pending[0].agentId, "old-main");
    assert.equal(pending[0].undelivered, true);
    assert.deepEqual(pending[0].data, { state: "completed", text: "Report run-archived",
      runAgentId: "runner-run-archived" });
    assert.equal((await botList()).find(({ id }) => id === bot.id).unread.agentId, "old-main");

    const next = addAgent("next-main", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.equal((await store.get(bot.id)).agentId, "next-main");
    assert.deepEqual(cardEntries("next-main").map(({ id }) => id), ["schedule:run-archived"]);
    assert.deepEqual(cardEntries("old-main"), []);
    const saved = await reports.read(bot.id);
    assert.equal(saved[0].agentId, "next-main");
    assert.equal(saved[0].undelivered, undefined);
    assert.equal((await botList()).find(({ id }) => id === bot.id).unread.agentId, "next-main");
  });

  await t.test("a crash between saving a card and appending it restores it once after restart", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Crash recovery" } });
    const workspace = addWorkspace(bot.id);
    addAgent("live-main", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "live-main", false);
    let fail = true;
    runtime.appendError.set("live-main", () => fail ? new Error("Temporary append error") : undefined);

    await assert.rejects(completedRun(bot.id, "run-crash"), /Temporary append error/);
    assert.equal((await reports.read(bot.id))[0].undelivered, true);
    assert.deepEqual(cardEntries("live-main"), []);

    fail = false;
    await plugin.dispose();
    plugin = startPlugin();
    await plugin.rpc({ op: "open", id: bot.id });
    assert.deepEqual(cardEntries("live-main").map(({ id }) => id), ["schedule:run-crash"]);
    assert.equal((await reports.read(bot.id))[0].undelivered, undefined);
    await plugin.rpc({ op: "open", id: bot.id });
    assert.equal(cardEntries("live-main").length, 1);
  });

  await t.test("a crash between appending a card and clearing its marker does not duplicate it", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Appended before crash" } });
    const workspace = addWorkspace(bot.id);
    addAgent("appended-main", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "appended-main", false);
    const report = { id: "schedule:run-appended", agentId: "appended-main", at: "2026-01-01T00:00:00.000Z",
      undelivered: true, data: { name: null, state: "completed", text: "Shown", botId: bot.id } };
    timelines("appended-main").push({ item: { type: "plugin", kind: SCHEDULE_RESULT_KIND, version: 1,
      id: report.id, data: report.data }, timestamp: report.at, seqEnd: runtime.seq++ });
    await reports.write(bot.id, [report]);
    await plugin.dispose();
    plugin = startPlugin();
    await plugin.rpc({ op: "list", local: true });
    await until(async () => !(await reports.read(bot.id))[0].undelivered, "the marker to clear");
    assert.equal(cardEntries("appended-main").length, 1);
  });

  await t.test("a run that finished while the plugin was down reaches the next main chat", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Recovered while archived" } });
    const { bot: live } = await plugin.rpc({ op: "create", profile: { name: "Recovered while live" } });
    const workspace = addWorkspace(bot.id);
    addAgent("recovery-old", workspace, { archivedAt: new Date(runtime.clock).toISOString(),
      metadata: { [BOT_METADATA_KEY]: bot.id } });
    addAgent("recovery-live", addWorkspace(live.id), { metadata: { [BOT_METADATA_KEY]: live.id } });
    await store.bind(bot.id, "recovery-old", false);
    await store.bind(live.id, "recovery-live", false);
    runtime.appendError.set("recovery-old", () => new Error(
      "Unknown agent 'recovery-old' requestType=agent.timeline.append.request"));
    await plugin.dispose();
    await store.setSchedule(bot.id, finishedSchedule({ id: "run-missed", status: "failed", error: "Provider unavailable" }), true);
    await store.setSchedule(live.id, finishedSchedule({ id: "run-live", status: "failed", error: "Provider unavailable" }), true);
    plugin = startPlugin();
    await plugin.rpc({ op: "list", local: true });
    await until(async () => (await botList()).find(({ id }) => id === bot.id).unread, "the unread badge");
    assert.equal((await reports.read(bot.id))[0].undelivered, true);
    assert.deepEqual(cardEntries("recovery-old"), []);
    await until(async () => (await reports.read(live.id))[0]?.undelivered === undefined && cardEntries("recovery-live").length, "the live card");
    assert.equal((await botList()).find(({ id }) => id === live.id).unread, undefined);

    const next = addAgent("recovery-new", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.deepEqual(cardEntries("recovery-new").map(({ id }) => id), ["schedule:run-missed"]);
    assert.equal((await reports.read(bot.id))[0].undelivered, undefined);
  });

  await t.test("a deleted main chat keeps its cards for the next main chat", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Deleted main" } });
    const workspace = addWorkspace(bot.id);
    addAgent("deleted-main", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "deleted-main", false);
    runtime.agents.delete("deleted-main");
    runtime.deleted.add("deleted-main");
    await completedRun(bot.id, "run-deleted");
    assert.equal((await reports.read(bot.id))[0].undelivered, true);
    assert.equal((await botList()).find(({ id }) => id === bot.id).unread.agentId, "deleted-main");

    const next = addAgent("after-delete", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.equal((await store.get(bot.id)).agentId, "after-delete");
    assert.deepEqual(cardEntries("after-delete").map(({ id }) => id), ["schedule:run-deleted"]);
  });

  await t.test("several pending cards append to the new main chat oldest first and exactly once", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Pending order" } });
    const workspace = addWorkspace(bot.id);
    addAgent("pending-old", workspace, { archivedAt: new Date(runtime.clock).toISOString(),
      metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "pending-old", false);
    runtime.appendError.set("pending-old", () => new Error("Unknown agent 'pending-old' requestType=agent.timeline.append.request"));
    await completedRun(bot.id, "run-first");
    await delay(5);
    await completedRun(bot.id, "run-second");
    await reports.write(bot.id, (await reports.read(bot.id)).reverse());

    const next = addAgent("pending-new", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.equal((await store.get(bot.id)).agentId, "pending-new");
    assert.deepEqual(cardEntries("pending-new").map(({ id }) => id), ["schedule:run-first", "schedule:run-second"]);
    await Promise.all([plugin.rpc({ op: "open", id: bot.id }), plugin.rpc({ op: "open", id: bot.id })]);
    assert.deepEqual(cardEntries("pending-new").map(({ id }) => id), ["schedule:run-first", "schedule:run-second"]);
    assert.deepEqual((await reports.read(bot.id)).map(({ undelivered, agentId }) => [undelivered, agentId]),
      [[undefined, "pending-new"], [undefined, "pending-new"]]);
  });

  await t.test("many pending cards scan each timeline once", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Batched lookup" } });
    const workspace = addWorkspace(bot.id);
    const tags = { [BOT_METADATA_KEY]: bot.id };
    const archivedAt = new Date(runtime.clock).toISOString();
    const chats = ["batch-older", "batch-old", "batch-new"];
    addAgent("batch-older", workspace, { archivedAt, metadata: tags });
    addAgent("batch-old", workspace, { archivedAt, metadata: tags });
    const next = addAgent("batch-new", workspace, { metadata: tags });
    await store.bind(bot.id, "batch-old", false);
    for (const id of chats) {
      runtime.pageSize.set(id, 10);
      for (let i = 0; i < 50; i++) timelines(id).push({ item: { type: "assistant_message", text: "Message " + i } });
    }
    const pending = Array.from({ length: 30 }, (_, i) => ({ id: "schedule:batch-" + i, agentId: chats[i % 2],
      at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), undelivered: true,
      data: { name: null, state: "completed", text: "Report " + i, botId: bot.id } }));
    await reports.write(bot.id, pending);
    runtime.refetches.clear();
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.deepEqual(cardEntries("batch-new").map(({ id }) => id), pending.map(({ id }) => id));
    assert.ok((await reports.read(bot.id)).every(({ undelivered, agentId }) => !undelivered && agentId === "batch-new"));
    assert.deepEqual(chats.map((id) => runtime.refetches.get(id)), [5, 5, 5]);
  });

  await t.test("a previous chat that becomes unreadable partway keeps the cards already found there", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Partly readable" } });
    const workspace = addWorkspace(bot.id);
    const tags = { [BOT_METADATA_KEY]: bot.id };
    addAgent("partial-old", workspace, { archivedAt: new Date(runtime.clock).toISOString(), metadata: tags });
    await store.bind(bot.id, "partial-old", false);
    const [shown, missing] = ["shown", "missing"].map((name, i) => ({ id: "schedule:partial-" + name, agentId: "partial-old",
      at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), undelivered: true,
      data: { name: null, state: "completed", text: name, botId: bot.id } }));
    timelines("partial-old").push({ item: { type: "assistant_message", text: "Older page" } },
      { item: { type: "plugin", kind: SCHEDULE_RESULT_KIND, version: 1, id: shown.id, data: shown.data } });
    runtime.pageSize.set("partial-old", 1);
    runtime.unreadablePage.set("partial-old", 1);
    await reports.write(bot.id, [shown, missing]);
    const next = addAgent("partial-new", workspace, { metadata: tags });
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.deepEqual(cardEntries("partial-new").map(({ id }) => id), [missing.id]);
    assert.deepEqual((await reports.read(bot.id)).map(({ undelivered, agentId }) => [undelivered, agentId]),
      [[undefined, "partial-old"], [undefined, "partial-new"]]);
  });

  await t.test("a card appended just before a crash is not copied when that chat is replaced", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Lost confirmation" } });
    const workspace = addWorkspace(bot.id);
    const tags = { [BOT_METADATA_KEY]: bot.id };
    addAgent("lost-old", workspace, { archivedAt: new Date(runtime.clock).toISOString(), metadata: tags });
    await store.bind(bot.id, "lost-old", false);
    const report = { id: "schedule:run-lost", agentId: "lost-old", at: "2026-01-01T00:00:00.000Z",
      undelivered: true, data: { name: null, state: "completed", text: "Shown", botId: bot.id } };
    await reports.write(bot.id, [report]);
    const main = addAgent("lost-new", workspace, { metadata: tags });
    runtime.appendError.set("lost-new", (item) => {
      if (item.id !== report.id) return;
      timelines("lost-new").push({ item });
      return new Error("Connection lost");
    });
    await plugin.hooks.get("agent.create.after")({ agent: main }, { paseo });
    assert.deepEqual(await reports.read(bot.id), [{ ...report, agentId: "lost-new" }]);
    main.archivedAt = new Date(runtime.clock++).toISOString();
    const next = addAgent("lost-next", workspace, { metadata: tags });
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.equal((await store.get(bot.id)).agentId, "lost-next");
    assert.equal(cardEntries("lost-new").length, 1);
    assert.deepEqual(cardEntries("lost-next"), []);
    assert.equal((await reports.read(bot.id))[0].undelivered, undefined);
  });

  await t.test("a main chat archived during delivery leaves the remaining cards untouched and marks the Bot unread", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Archived during delivery" } });
    const workspace = addWorkspace(bot.id);
    const tags = { [BOT_METADATA_KEY]: bot.id };
    addAgent("midway-old", workspace, { archivedAt: new Date(runtime.clock).toISOString(), metadata: tags });
    await store.bind(bot.id, "midway-old", false);
    const pending = ["first", "second", "third"].map((name, i) => ({ id: "schedule:midway-" + name, agentId: "midway-old",
      at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), undelivered: true,
      data: { name: null, state: "completed", text: name, botId: bot.id } }));
    await reports.write(bot.id, pending);
    const main = addAgent("midway-new", workspace, { metadata: tags });
    const attempts = [];
    runtime.appendError.set("midway-new", (item) => {
      if (item.kind !== SCHEDULE_RESULT_KIND) return;
      attempts.push(item.id);
      if (item.id === pending[0].id) return;
      main.archivedAt = new Date(runtime.clock++).toISOString();
      return new Error("Unknown agent 'midway-new' requestType=agent.timeline.append.request");
    });
    await plugin.hooks.get("agent.create.after")({ agent: main }, { paseo });
    assert.deepEqual(attempts, pending.slice(0, 2).map(({ id }) => id));
    assert.deepEqual((await reports.read(bot.id)).map(({ undelivered, agentId }) => [undelivered, agentId]),
      [[undefined, "midway-new"], [true, "midway-new"], [true, "midway-old"]]);
    assert.equal((await botList()).find(({ id }) => id === bot.id).unread.agentId, "midway-new");
    const next = addAgent("midway-next", workspace, { metadata: tags });
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.deepEqual(cardEntries("midway-next").map(({ id }) => id), pending.slice(1).map(({ id }) => id));
  });

  await t.test("a live main chat that rejects an event card does not show unread", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Unloaded main" } });
    addAgent("unloaded-main", addWorkspace(bot.id), { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "unloaded-main", false);
    runtime.appendError.set("unloaded-main", () => new Error(
      "Unknown agent 'unloaded-main' requestType=agent.timeline.append.request"));
    const tasks = createEventTasks(data);
    await tasks.dispatch(bot.id, "Review the release", { provider: "codex", model: "model" }, { title: "Review" });
    const run = (await tasks.pending()).find(({ botId }) => botId === bot.id);
    await tasks.claim(run.id, "unloaded-main");
    await tasks.finish(run.id, "failed", { failure: "Provider unavailable" });
    assert.deepEqual(await plugin.handlers.get("assistant-event-report")({ id: run.id }, { paseo }), { delivered: false });
    assert.equal((await botList()).find(({ id }) => id === bot.id).unread, undefined);
    await tasks.reported(run.id);
  });

  for (const [kind, result] of [["event", "failed"], ["dispatch", "permission"]]) {
    const badge = result === "failed" ? { failed: true } : { failed: false, permission: true };
    await t.test("a waiting " + kind + " card marks the Bot unread once and again when the next main chat gets it", async () => {
      const { bot } = await plugin.rpc({ op: "create", profile: { name: "Waiting " + kind } });
      const [old, main] = [kind + "-old", kind + "-new"];
      const workspace = addWorkspace(bot.id);
      const tags = { [BOT_METADATA_KEY]: bot.id };
      addAgent(old, workspace, { archivedAt: new Date(runtime.clock).toISOString(), metadata: tags });
      await store.bind(bot.id, old, false);
      const tasks = createEventTasks(data);
      const agent = { provider: "codex", model: "model" };
      if (kind === "dispatch") {
        await tasks.dispatch(bot.id, "Review the release", agent, { title: "Review" });
      } else {
        await tasks.change(bot.id, { action: "create_event_task",
          task: { trigger: { source: "paseo", event: "turn_finished" }, agent, prompt: "Write a report" } });
        await tasks.local(bot.id, old, "turn");
      }
      const run = (await tasks.pending()).find(({ botId }) => botId === bot.id);
      await tasks.claim(run.id, old);
      await tasks.finish(run.id, result);
      const report = () => plugin.handlers.get("assistant-event-report")({ id: run.id }, { paseo });
      const unread = async () => (await botList()).find(({ id }) => id === bot.id).unread;
      let notified = 0;
      const subscription = new AbortController();
      plugin.handlers.get("assistant-changes")({}, { signal: subscription.signal, push: async () => { notified++; } });

      assert.deepEqual(await report(), { delivered: false });
      const waiting = await unread();
      assert.deepEqual(waiting, { ...badge, agentId: old, id: waiting?.id });
      assert.equal(notified, 1);
      assert.deepEqual(await report(), { delivered: false });
      assert.deepEqual(await unread(), waiting, "a retry must not replace the badge");
      assert.equal(notified, 1, "a retry must not notify clients again");
      subscription.abort();

      await plugin.rpc({ op: "viewed", id: bot.id, agentId: old, resultId: waiting.id });
      assert.deepEqual(await report(), { delivered: false });
      await plugin.dispose();
      plugin = startPlugin();
      assert.deepEqual(await report(), { delivered: false });
      assert.equal(await unread(), undefined, "a viewed badge must stay cleared across retries and a restart");
      assert.deepEqual(cardEntries(old), []);

      const next = addAgent(main, workspace, { metadata: tags });
      await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
      assert.deepEqual(await report(), { delivered: true });
      assert.deepEqual(await report(), { delivered: true });
      assert.deepEqual(cardEntries(main).map(({ id }) => id), ["event:" + run.id]);
      assert.deepEqual(await unread(), { ...badge, id: "event:" + run.id, agentId: main });
      await tasks.reported(run.id);
    });
  }

  await t.test("a card already present in the previous chat is not copied into the new main chat", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Already appended" } });
    const workspace = addWorkspace(bot.id);
    addAgent("present-old", workspace, { archivedAt: new Date(runtime.clock).toISOString(),
      metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "present-old", false);
    const report = { id: "schedule:run-present", agentId: "present-old", at: "2026-01-01T00:00:00.000Z",
      undelivered: true, data: { name: null, state: "completed", text: "Kept", botId: bot.id } };
    timelines("present-old").push({ item: { type: "plugin", kind: SCHEDULE_RESULT_KIND, version: 1,
      id: report.id, data: report.data }, timestamp: report.at, seqEnd: runtime.seq++ });
    await reports.write(bot.id, [report]);
    const next = addAgent("present-new", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await plugin.hooks.get("agent.create.after")({ agent: next }, { paseo });
    assert.deepEqual(cardEntries("present-new"), []);
    const saved = await reports.read(bot.id);
    assert.equal(saved[0].agentId, "present-old");
    assert.equal(saved[0].undelivered, undefined);
  });

  await t.test("archiving the main chat hands pending cards to the successor", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Archive succession" } });
    const workspace = addWorkspace(bot.id);
    const old = addAgent("succession-old", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "succession-old", false);
    runtime.appendError.set("succession-old", () => new Error(
      "Unknown agent 'succession-old' requestType=agent.timeline.append.request"));
    old.archivedAt = new Date(runtime.clock++).toISOString();
    await completedRun(bot.id, "run-succession");
    const successor = addAgent("succession-new", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await plugin.hooks.get("agent.archive.after")({ agent: old, archivedAt: old.archivedAt }, { paseo });
    assert.equal((await store.get(bot.id)).agentId, successor.id);
    assert.deepEqual(cardEntries("succession-new").map(({ id }) => id), ["schedule:run-succession"]);
  });

  await t.test("a new tab cannot take over while the main chat is alive", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Live main" } });
    const workspace = addWorkspace(bot.id);
    addAgent("live-owner", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "live-owner", false);
    const tab = addAgent("live-tab", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await plugin.hooks.get("agent.create.after")({ agent: tab }, { paseo });
    const saved = await store.get(bot.id);
    assert.equal(saved.agentId, "live-owner");
    assert.deepEqual(saved.history, []);
  });

  await t.test("ineligible session types never become the main chat", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Ineligible sessions" } });
    const workspace = addWorkspace(bot.id);
    const tags = { [BOT_METADATA_KEY]: bot.id };
    const agents = [
      addAgent("bg-agent", workspace, { background: true, metadata: tags }),
      addAgent("delegated-agent", workspace, { metadata: { ...tags, [DELEGATION_TASK_KEY]: "task", [DELEGATION_BOT_KEY]: bot.id } }),
      addAgent("scheduled-agent", workspace, { labels: { "paseo.schedule-run": "run" }, metadata: tags }),
      addAgent("event-agent", workspace, { metadata: { ...tags, [EVENT_RUN_KEY]: "event-agent" } }),
      addAgent("extractor-agent", workspace, { metadata: { ...tags, [EXTRACTOR_METADATA_KEY]: "extract" } }),
      addAgent("team-agent", workspace, { metadata: { ...tags, [TEAM]: "team" } }),
      addAgent("child-agent", workspace, { parentAgentId: "parent", metadata: tags }),
      addAgent("hub-agent", workspace, { metadata: { ...tags, "personal-assistants.unverified-hub-launch": true } }),
    ];
    for (const agent of agents) await plugin.hooks.get("agent.create.after")({ agent }, { paseo });
    const saved = await store.get(bot.id);
    assert.equal(saved.agentId, null);
    assert.deepEqual(saved.history, []);
    for (const agent of agents) assert.deepEqual(cardEntries(agent.id), []);
  });

  await t.test("a plugin-created main chat does not deadlock its own create hook", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Created by plugin" } });
    const opened = await Promise.race([
      plugin.rpc({ op: "open", id: bot.id }),
      delay(2_000).then(() => { throw new Error("open deadlocked while its create hook waited on serialized"); }),
    ]);
    assert.equal(opened.error, undefined);
    const saved = await store.get(bot.id);
    assert.equal(saved.agentId, opened.agent.id);
    assert.deepEqual(saved.history, []);
  });

  await t.test("old report files without an undelivered marker are not replayed into a new chat", async () => {
    const { bot } = await plugin.rpc({ op: "create", profile: { name: "Legacy report file" } });
    const workspace = addWorkspace(bot.id);
    addAgent("legacy-old", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    addAgent("legacy-new", workspace, { metadata: { [BOT_METADATA_KEY]: bot.id } });
    await store.bind(bot.id, "legacy-old", false);
    await store.bind(bot.id, "legacy-new", false);
    const legacy = { id: "schedule:legacy-run", agentId: "legacy-old", at: "2025-12-01T00:00:00.000Z",
      data: { name: null, state: "completed", text: "Old saved card", botId: bot.id } };
    await reports.write(bot.id, [legacy]);
    await plugin.rpc({ op: "open", id: bot.id });
    assert.deepEqual(cardEntries("legacy-new"), []);
    assert.deepEqual(await reports.read(bot.id), [legacy]);
  });
});
