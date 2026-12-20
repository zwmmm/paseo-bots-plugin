import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { readFile, access, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createPaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";
import { execCommand } from "@getpaseo/plugin/server";
import { createOwnerIpcClient } from "../server/schedules.ts";

const daemonStatus = async (...args) =>
  JSON.parse((await execCommand("paseo", ["daemon", "status", ...args, "--json"])).stdout);
const daemonClient = async ({ listen, home, ownerEndpoint }) => (ownerEndpoint ? createOwnerIpcClient : createHostClient)(ownerEndpoint ?? listen, {
  clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false },
  localCredential: ownerEndpoint ? undefined
    : async () => (await readFile(join(home, "local-credential"), "utf8").catch(() => "")).trim() || undefined,
});
const local = await daemonStatus();
const { home } = local;
const client = await daemonClient(local);
const call = (input) => client.invokePluginRpc("personal-assistants", "assistants", input);
const review = (input) => client.invokePluginRpc("personal-assistants", "assistant-reviews", input);
const rpc = async (input) => {
  const result = await call(input);
  assert.equal(result.error, undefined, JSON.stringify(input));
  return result;
};
const cleanup = [];
const tag = "PASEO_TEST_" + randomUUID().slice(0, 8);
const mainChatId = async (id) => (await rpc({ op: "get", id })).bot.agentId;

async function expectSuccessor(botId, expectedId) {
  const deadline = Date.now() + 5_000;
  let actualId;
  do {
    actualId = await mainChatId(botId);
    if (actualId === expectedId) return;
    await delay(50);
  } while (Date.now() < deadline);
  assert.equal(actualId, expectedId, "archive must persist the successor before the next Bot open");
}

async function smokeMissingPeerPlugin() {
  const host = (await createPaseoApi(client).hosts.list()).hosts.find(({ status }) => status === "online");
  assert.ok(host, "Link an online peer without Paseo Bots before running this check");
  const { serverId } = host;
  for (const result of await Promise.all([rpc({ op: "list" }), rpc({ op: "list" })])) {
    assert.ok(result.registeredHostIds.includes(serverId));
    assert.ok(!result.reachableHostIds.includes(serverId));
    assert.deepEqual(result.failedHosts, []);
  }
  const result = await rpc({ op: "list" });
  assert.deepEqual(result.failedHosts, []);
  assert.ok(result.bots.some(({ name, primary }) => name === "Ally" && primary),
    "A peer without Paseo Bots must not prevent the fresh primary from creating its default Bot");
  console.log("PASS A peer without Paseo Bots stays registered without failing list requests or blocking Ally");
}

async function smokeRemoteProfiles(peerHome) {
  const host = await daemonStatus("--home", peerHome);
  const peer = await daemonClient(host);
  const remoteIds = [];
  try {
    await peer.connect();
    const remote = (input) => peer.invokePluginRpc("personal-assistants", "assistants", input);
    const hostId = (await createPaseoApi(peer).hosts.list()).self.serverId;
    const { bot: local } = await rpc({ op: "create", profile: { name: tag + " local" } });
    cleanup.push(local.id);
    await rpc({ op: "open", id: local.id });
    const { bot: observer } = await remote({ op: "create", profile: { name: tag + " observer" } });
    remoteIds.push(observer.id);
    assert.ok((await remote({ op: "open", id: observer.id })).agent.id);
    const files = (ownerHome, id, name) => join(ownerHome, "plugin-data", "personal-assistants", "bots", id, "workspace", name + ".bot");
    const name = tag + " peer";
    const { bot: target } = await rpc({ op: "create", hostId, profile: { name } });
    remoteIds.push(target.id);
    await assert.rejects(access(files(peerHome, observer.id, name)), { code: "ENOENT" });
    await assert.rejects(access(files(home, local.id, name)), { code: "ENOENT" });
    assert.ok(!(await rpc({ op: "list", local: true })).bots.some(({ id }) => id === target.id));
    const catalog = await rpc({ op: "agent-options", hostId, id: target.id });
    assert.ok(catalog.agentOptions.providers.length);
    const renamed = name + " renamed";
    await rpc({ op: "update", hostId, id: target.id, profile: { name: renamed } });
    await assert.rejects(access(files(peerHome, observer.id, name)), { code: "ENOENT" });
    await assert.rejects(access(files(peerHome, observer.id, renamed)), { code: "ENOENT" });
    await assert.rejects(access(files(home, local.id, renamed)), { code: "ENOENT" });
    await rpc({ op: "delete", hostId, id: target.id });
    remoteIds.pop();
    await assert.rejects(access(files(peerHome, observer.id, renamed)), { code: "ENOENT" });
    console.log("PASS 经真实 RPC 查询远端能力及更新 Bot，两端均未生成 Bot 引用文件");
  } finally {
    for (const id of remoteIds.reverse()) await peer.invokePluginRpc("personal-assistants", "assistants", { op: "delete", id });
    await peer.close();
  }
}

async function smokeArchive() {
  const provider = process.env.PASEO_BOTS_TEST_PROVIDER ?? (await rpc({ op: "agent-options" })).agentOptions.providers[0];
  const { agentOptions } = await rpc({ op: "agent-options", config: { provider } });
  const agent = { provider, model: agentOptions.models.find(({ isDefault }) => isDefault)?.id ?? agentOptions.models[0].id };
  const { bot } = await rpc({ op: "create", profile: { name: tag + " archive", agentConfig: { provider } } });
  cleanup.push(bot.id);
  const tasks = (change) => rpc({ op: "tasks", id: bot.id, change });
  for (const name of ["active", "paused"]) {
    await tasks({ action: "save", name, prompt: "Test fixture.", cron: "27 4 1 1 *", timezone: "UTC", agent });
  }
  const statuses = async () => Object.fromEntries((await tasks({ action: "list" })).tasks.map(({ name, status }) => [name, status]));
  const paused = (await tasks({ action: "list" })).tasks.find(({ name }) => name === "paused");
  await tasks({ action: "pause", id: paused.id });
  await tasks({ action: "create_event_task", task: { trigger: { source: "paseo", event: "turn_finished" }, agent, prompt: "Test fixture." } });
  const eventEnabled = async () => (await tasks({ action: "list", kind: "event_trigger" })).eventTriggers.map(({ enabled }) => enabled);
  const targets = async () => (await client.invokePluginRpc("personal-assistants", "bot-delegation-targets", { query: tag })).items.map(({ id }) => id);
  const listed = async () => (await rpc({ op: "list" })).bots.find(({ id }) => id === bot.id);
  assert.deepEqual(await targets(), [bot.id]);

  assert.equal((await rpc({ op: "archive", id: bot.id })).pausedTaskCount, 2);
  assert.ok((await listed()).archivedAt);
  assert.deepEqual(await statuses(), { active: "paused", paused: "paused" });
  assert.deepEqual(await eventEnabled(), [false]);
  assert.deepEqual(await targets(), []);

  assert.equal((await rpc({ op: "restore", id: bot.id })).unresumedTaskCount, 0);
  assert.equal((await listed()).archivedAt, undefined);
  assert.deepEqual(await statuses(), { active: "active", paused: "paused" });
  assert.deepEqual(await eventEnabled(), [true]);
  assert.deepEqual(await targets(), [bot.id]);
  console.log("PASS Archiving pauses active tasks and hides the delegation target; restoring resumes only those tasks");
}

try {
  await client.connect();
  if (process.argv.includes("--missing-peer-plugin")) {
    await smokeMissingPeerPlugin();
  } else if (process.argv.includes("--archive")) {
    await smokeArchive();
  } else if (process.env.PASEO_BOTS_PEER_HOME) {
    await smokeRemoteProfiles(process.env.PASEO_BOTS_PEER_HOME);
  } else await smokeBasics();
} finally {
  try {
    for (const id of cleanup.reverse()) await rpc({ op: "delete", id });
  } finally {
    await client.close();
  }
}

async function smokePrivateChatSuccession(paseo) {
  const { bot } = await rpc({ op: "create", profile: { name: tag + " private MCP", agentConfig: { provider: "codex" } } });
  cleanup.push(bot.id);
  const mcp = (change) => rpc({ op: "mcp", id: bot.id, change });
  await mcp({ action: "create", server: { name: "Disabled fixture", enabled: false,
    connection: { type: "http", url: "http://127.0.0.1:1/mcp" } } });
  const openChat = async () => (await rpc({ op: "open", id: bot.id })).agent.id;
  const main = paseo.agents.ref(await openChat());
  const { agent } = await main.refresh();
  const workspace = paseo.workspaces.ref(agent.workspaceId);
  const config = { provider: `codex/${agent.model}` };
  const first = await workspace.agents.create({ config, title: tag + " verified tab" });
  const second = await workspace.agents.create({ config, title: tag + " verified fallback" });

  await main.archive();
  await expectSuccessor(bot.id, first.id);
  assert.equal(await openChat(), first.id);

  const unverified = await workspace.agents.create({ config, title: tag + " unverified tab" });
  const legacyTask = await client.scheduleCreate({
    name: tag + " legacy target", prompt: "Check the test fixture.",
    cadence: { type: "cron", expression: "12 4 * * 1", timezone: "Asia/Shanghai" },
    target: { type: "agent", agentId: first.id },
  });
  assert.ok(legacyTask.schedule, legacyTask.error);
  assert.equal((await client.schedulePause({ id: legacyTask.schedule.id })).error, null);
  await client.deleteAgent(first.id);
  assert.equal(await openChat(), second.id, "opening a stale binding must reuse an already verified tab");
  assert.equal(await openChat(), second.id);
  const movedTask = (await client.scheduleList()).schedules.find(({ name, target }) =>
    name === legacyTask.schedule.name && target.type === "agent" && target.agentId === second.id);
  assert.equal(movedTask?.status, "paused", "an eligible task must move with a recovered binding");
  await client.scheduleDelete({ id: movedTask.id });
  await second.archive();
  const fresh = await openChat();
  assert.ok(![main.id, first.id, second.id, unverified.id].includes(fresh), "strict chat must not promote an unverified tab");
  assert.equal(await openChat(), fresh);
  console.log("PASS 私有 MCP 接任已验证会话，失效引用恢复时迁移暂停任务，未验证会话不能接任");

  const oldChat = paseo.agents.ref(fresh);
  const { agent: freshState } = await oldChat.refresh();
  const { config: { agentProfiles = [] } } = await paseo.config.get();
  const profile = {
    id: randomUUID(), name: tag + " retry", provider: freshState.provider, model: freshState.model,
  };
  const setProfiles = (...extra) => paseo.config.patch({ agentProfiles: [...agentProfiles, ...extra] });
  try {
    await setProfiles(profile);
    await rpc({ op: "update", id: bot.id, profile: { agentConfig: { profileId: profile.id } } });
    await oldChat.archive();
    await setProfiles({ ...profile, modeId: "removed-demo-mode" });
    assert.equal((await call({ op: "open", id: bot.id })).error, "BOT_MODE_UNAVAILABLE");
    assert.equal(await mainChatId(bot.id), fresh);
    await rpc({ op: "update", id: bot.id, profile: { agentConfig: { provider: profile.provider, model: profile.model } } });
    const [retry, concurrent] = await Promise.all([openChat(), openChat()]);
    assert.ok(![fresh, unverified.id].includes(retry));
    assert.equal(concurrent, retry);
    assert.equal(await openChat(), retry);
    const { entries } = await paseo.agents.list({ includeBackground: true, page: { limit: 100 } });
    const active = entries.map(({ agent }) => agent).filter((agent) =>
      agent.workspaceId === freshState.workspaceId && !agent.archivedAt && !agent.background);
    assert.deepEqual(active.map(({ id }) => id).sort(), [retry, unverified.id].sort());
  } finally {
    await setProfiles();
  }
  console.log("PASS A stale Profile mode blocks replacement after archive, then changing the configuration allows exactly one new main chat");
}

async function smokeBasics() {
  const { bot } = await rpc({ op: "create", profile: { name: tag, role: "This is an integration test, only do the explicit requested actions." } });
  cleanup.push(bot.id);
  const { bot: other } = await rpc({ op: "create", profile: { name: tag + " isolation" } });
  cleanup.push(other.id);
  const { bot: renamed } = await rpc({ op: "update", id: bot.id, profile: { name: tag + " renamed" } });
  assert.equal(renamed.name, tag + " renamed");
  const { memories } = await rpc({ op: "memory", id: bot.id, change: { action: "save", category: "facts", l2: tag } });
  assert.equal(memories[0].l2, tag);
  assert.ok(!(await rpc({ op: "get", id: other.id })).memories.some((memory) => memory.l2 === tag));
  const skill = await rpc({ op: "skills", id: bot.id, change: {
    action: "create", id: "verify-local", description: "Test private skill", body: "Say verified.",
  } });
  assert.equal(skill.skills[0].id, "verify-local");
  assert.ok(!(await rpc({ op: "skills", id: other.id, change: { action: "list" } })).skills.some((item) => item.id === "verify-local"));
  console.log("PASS 改名、记忆与专属 Skills 隔离");

  let { agent } = await rpc({ op: "open", id: bot.id });
  assert.ok(agent.id && agent.hostId);
  assert.equal((await rpc({ op: "open", id: bot.id })).agent.id, agent.id);
  const paseo = createPaseoApi(client);
  const snapshot = (await paseo.agents.ref(agent.id).refresh())?.agent;
  assert.ok(snapshot?.workspaceId);
  assert.notEqual(snapshot.background, true, "the native Schedules page must be able to resolve the Bot chat");
  const workspace = await paseo.workspaces.ref(snapshot.workspaceId).refresh();
  assert.equal(workspace?.background, true);
  assert.equal(workspace?.title, "Bot");
  assert.ok(workspace?.projectRootPath);
  assert.equal(await realpath(workspace.projectRootPath), await realpath(join(home, "plugin-data", "personal-assistants", "bots")));
  const visibleWorkspaces = await paseo.workspaces.list({ page: { limit: 200 } });
  assert.ok(!visibleWorkspaces.entries.some((workspace) => workspace.id === snapshot.workspaceId));

  const providerModels = (await paseo.providers.listModels(snapshot.provider, { cwd: snapshot.cwd }))
    .models?.filter((item) => item.isSelectable !== false) ?? [];
  const altModel = providerModels.find((item) => item.id !== snapshot.model);
  const tabConfig = {
    provider: altModel ? `${snapshot.provider}/${altModel.id}`
      : snapshot.model ? `${snapshot.provider}/${snapshot.model}` : snapshot.provider,
  };
  const tabHandle = await paseo.workspaces.ref(snapshot.workspaceId).agents.create({ config: tabConfig });
  const tabSnapshot = (await tabHandle.refresh())?.agent;
  assert.equal(tabSnapshot?.metadata?.["personal-assistants.bot-id"], bot.id);

  const nativeWorkspace = paseo.workspaces.ref(snapshot.workspaceId);
  const laterTab = await nativeWorkspace.agents.create({ config: tabConfig, title: tag + " later tab" });
  const extraTab = await nativeWorkspace.agents.create({ config: tabConfig, title: tag + " non-main tab" });
  const main = paseo.agents.ref(agent.id);
  await main.reload();
  await extraTab.archive();
  assert.equal(await mainChatId(bot.id), main.id);
  await main.archive();
  await expectSuccessor(bot.id, tabHandle.id);
  await main.archive();
  agent = (await rpc({ op: "open", id: bot.id })).agent;
  assert.equal(agent.id, tabHandle.id, "open must reuse the first native tab by creation time");
  assert.equal((await rpc({ op: "open", id: bot.id })).agent.id, tabHandle.id);
  await laterTab.archive();
  assert.equal(await mainChatId(bot.id), tabHandle.id);

  if (altModel) {
    await paseo.agents.ref(agent.id).archive();
    agent = (await rpc({ op: "open", id: bot.id })).agent;
    assert.notEqual(agent.id, tabHandle.id);
    const replacementSnapshot = (await paseo.agents.ref(agent.id).refresh())?.agent;
    assert.equal(replacementSnapshot?.provider, snapshot.provider);
    assert.equal(replacementSnapshot?.model, altModel.id, "replacement session must keep the previous model");
  }

  console.log("PASS 归档主会话立即按原生标签顺序接任，重复归档和打开保持同一主会话");
  console.log("PASS 重载运行资源或归档非主会话保留主会话，无候选时创建并继承模型");

  await smokePrivateChatSuccession(paseo);

  const scheduledAgent = { provider: "codex", modeId: "auto" };
  if (process.argv.includes("--conversation")) {
    const handle = createPaseoApi(client).agents.ref(agent.id);
    const childName = tag + "_CHILD";
    const jobName = tag + "_CHAT_TASK";
    async function runTools(prompt, expected) {
      let result = await handle.run(prompt, { timeoutMs: 120_000 });
      for (let count = 0; result.status === "permission" && count < 8; count++) {
        const pending = result.final?.pendingPermissions ?? [];
        assert.ok(pending.length > 0 && pending.every((permission) =>
          permission.kind === "tool" && (expected.test(permission.name) ||
            (permission.metadata?.serverName === "paseo" && expected.test(permission.description ?? "")))),
        "Unexpected test permission: " + JSON.stringify(pending.map(({ name, kind, title, description }) => ({ name, kind, title, description }))));
        for (const request of pending) {
          await handle.respondToPermission({ requestId: request.id, response: { behavior: "allow" } });
        }
        result = await handle.waitForFinish(120_000);
      }
      assert.equal(result.status, "idle", result.error ?? undefined);
    }
    let child;
    try {
      await runTools(
        "Use the exact tools bot_create, bot_mem_upsert, bot_skills and bot_tasks to perform all four operations now. Only use those four tools: " +
        "1. Propose a new bot with the exact name " + childName + ' and exact role "Collect reports.". Set its color to #7FB8E4. ' +
        "2. Remember the exact fact " + tag + "_CHAT_MEMORY under category facts. " +
        "3. Create a private Skill named conversation-proof with the description Save integration evidence and body Record verified results. " +
        "4. Propose a heartbeat named " + jobName + " every Monday at 09:00 Asia/Shanghai to summarize the past week. " +
        "I choose Codex with agent.modeId auto for this schedule. " +
        "Do not use the built-in create_heartbeat tool. No shell, files, or CLI. Reply when done.",
        /bot_(create|mem_upsert|skills|tasks)/,
      );
      const scope = { botId: bot.id, agentId: agent.id };
      const { drafts } = await review({ ...scope, op: "list" });
      const botDraft = drafts.find((draft) => draft.kind === "bot.create" && draft.after.name === childName);
      const taskDraft = drafts.find((draft) => draft.kind === "task.change" && draft.after?.name === jobName);
      assert.ok(botDraft && taskDraft, "chat tools should propose Bot and schedule drafts");
      assert.ok(!drafts.some((draft) => draft.kind === "skill.create"));
      assert.deepEqual(taskDraft.after.agent, scheduledAgent);
      assert.ok(!(await rpc({ op: "tasks", id: bot.id, change: { action: "list" } })).tasks.some((item) => item.name === jobName));
      assert.equal(botDraft.after.color.toUpperCase(), "#7FB8E4");
      assert.ok(!(await rpc({ op: "list" })).bots.some((item) => item.name === childName));
      assert.ok((await rpc({ op: "skills", id: bot.id, change: { action: "list" } })).skills.some((item) => item.id === "conversation-proof"));
      for (const draft of [botDraft, taskDraft]) {
        assert.equal((await review({ ...scope, op: "confirm", id: draft.id })).error, undefined);
      }
    } finally {
      child = (await rpc({ op: "list" })).bots.find((item) => item.name === childName);
      if (child) cleanup.push(child.id);
    }
    assert.ok(child, "natural language should create a bot");
    assert.ok((await rpc({ op: "get", id: bot.id })).memories.some((item) => item.l2 === tag + "_CHAT_MEMORY"));
    assert.ok((await rpc({ op: "skills", id: bot.id, change: { action: "list" } })).skills.some((item) => item.id === "conversation-proof"));
    const chatTask = (await rpc({ op: "tasks", id: bot.id, change: { action: "list" } })).tasks.find((item) => item.name === jobName);
    assert.ok(chatTask);
    assert.equal(chatTask.cron, "0 9 * * 1");
    assert.deepEqual(chatTask.agent, scheduledAgent);
    await rpc({ op: "tasks", id: bot.id, change: { action: "delete", id: chatTask.id } });
    console.log("PASS 聊天确认创建 Bot 和定时任务，并直接保存 Skill 和记忆");

    await runTools(
      "Only call bot_update and bot_skills. First call bot_update with targetId " + child.id +
      ' and profile.role "Lead with blockers." Then call bot_skills with change.action "edit", id "conversation-proof", ' +
      'description "Save integration evidence", and body "Record the next decision." Only the Bot role change requires a draft.',
      /bot_(update|skills)/,
    );
    const scope = { botId: bot.id, agentId: agent.id };
    const { drafts } = await review({ ...scope, op: "list" });
    const botEdit = drafts.find((draft) => draft.kind === "bot.edit");
    assert.ok(botEdit);
    assert.ok(!drafts.some((draft) => draft.kind === "skill.edit"));
    assert.equal((await rpc({ op: "get", id: child.id })).bot.role, "Collect reports.");
    assert.equal((await review({ ...scope, op: "confirm", id: botEdit.id })).error, undefined);
    assert.equal((await rpc({ op: "get", id: child.id })).bot.role, "Lead with blockers.");
    const getSkill = async () => (await rpc({ op: "skills", id: bot.id, change: { action: "list" } })).skills
      .find((item) => item.id === "conversation-proof");
    assert.equal((await getSkill()).body, "Record the next decision.");

    for (const op of ["discard", "confirm"]) {
      await runTools('Only call bot_skills with change.action "delete" and id "conversation-proof".', /bot_skills/);
      const { drafts } = await review({ ...scope, op: "list" });
      const draft = drafts.find((item) => item.kind === "skill.manage" && item.action === "delete" &&
        item.skills.some(({ id }) => id === "conversation-proof"));
      assert.ok(draft, "each request creates a deletion draft");
      assert.ok(await getSkill(), "the tool must preserve the Skill before confirmation");
      assert.equal((await review({ ...scope, op, id: draft.id })).error, undefined);
      assert.equal(Boolean(await getSkill()), op === "discard");
    }
    console.log("PASS 聊天直接编辑 Skill，每次删除单独审核，放弃后保留，确认后删除");
  }

  const { agentOptions } = await rpc({ op: "agent-options", config: { provider: "codex" } });
  const scheduleModels = agentOptions.models.filter((item) => item.isSelectable !== false);
  const lowModel = scheduleModels.find((item) => item.thinkingOptions?.some(({ id }) => id === "low"));
  const scheduleAgent = lowModel
    ? { ...scheduledAgent, model: lowModel.id, thinkingOptionId: "low" }
    : scheduledAgent;
  const scheduleToken = tag + "_SCHEDULE";
  const task = (await rpc({ op: "tasks", id: bot.id, change: { action: "save",
    prompt: "Reply with " + scheduleToken + " only.", name: tag, cron: "27 4 * * 1", timezone: "Asia/Shanghai", agent: scheduleAgent } })).tasks[0];
  assert.ok(task.id);
  const native = (await client.scheduleInspect({ id: task.id })).schedule;
  assert.equal(native.target.type, "new-agent");
  assert.equal(native.target.config.provider, "codex");
  assert.equal(native.target.config.modeId, scheduledAgent.modeId);
  assert.equal((await rpc({ op: "tasks", id: bot.id, change: { action: "pause", id: task.id } })).tasks[0].status, "paused");
  assert.equal((await rpc({ op: "tasks", id: bot.id, change: { action: "resume", id: task.id } })).tasks[0].status, "active");
  const update = await client.scheduleUpdate({ id: task.id, cadence: { type: "cron", expression: "28 4 * * 1", timezone: "Asia/Shanghai" } });
  assert.equal(update.error, null);
  assert.equal((await rpc({ op: "tasks", id: bot.id, change: { action: "list" } })).tasks[0].cron, "28 4 * * 1");
  console.log("PASS 原生 Heartbeat 创建、启停与宿主修改同步");

  assert.equal((await rpc({ op: "open", id: bot.id })).agent.id, agent.id);
  if (lowModel && scheduleAgent.model) {
    const otherModel = scheduleModels.find((item) => item.id !== lowModel.id && item.thinkingOptions?.some(({ id }) => id === "medium"));
    if (otherModel) {
      await rpc({ op: "update", id: bot.id, profile: { agentConfig: { ...scheduledAgent, model: otherModel.id, thinkingOptionId: "medium" } } });
      const saved = (await client.scheduleInspect({ id: task.id })).schedule.target.config;
      assert.equal(saved.model, scheduleAgent.model);
      assert.equal(saved.thinkingOptionId, scheduleAgent.thinkingOptionId);
      assert.equal(saved.modeId, scheduleAgent.modeId);
      console.log("PASS 修改 Bot 模型后，既有 Heartbeat 保留独立模型、思考级别及权限模式");
    }
  }

  if (process.argv.includes("--conversation")) {
    await rpc({ op: "tasks", id: bot.id, change: { action: "run", id: task.id } });
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const payload = await client.scheduleLogs({ id: task.id });
      const run = payload.runs?.find((item) => item.status === "succeeded");
      if (run) {
        assert.notEqual(run.agentId, agent.id);
        const timeline = await client.fetchAgentTimeline(agent.id, { direction: "tail", limit: 20 });
        const results = timeline.entries.map(({ item }) => item).filter((item) =>
          item.type === "plugin" && item.kind === "bot-schedule-result" && item.id === "schedule:" + run.id);
        if (results.length) {
          assert.equal(results.length, 1);
          assert.equal(results[0].data.state, "completed");
          assert.equal(results[0].data.runAgentId, run.agentId);
          assert.equal(results[0].data.startedAt, run.startedAt);
          assert.ok(results[0].data.text.includes(scheduleToken));
          assert.equal(timeline.entries.filter(({ item }) => item.id !== results[0].id &&
            JSON.stringify(item).includes(scheduleToken)).length, 0);
          console.log("PASS 独立 Agent 执行 Heartbeat，Bot 聊天只收到一份回报，并指向真实运行");
          break;
        }
      }
      const failed = payload.runs?.find((item) => item.error);
      if (failed) throw new Error("Heartbeat failed: " + failed.error);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    assert.ok(Date.now() < deadline, "Heartbeat did not complete before deadline");
  }

}
