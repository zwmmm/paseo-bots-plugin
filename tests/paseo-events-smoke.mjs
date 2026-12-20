import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createPaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";

const home = process.env.PASEO_HOME;
assert.ok(home?.includes("/paseo-bot-event-smoke."), "Use the isolated event-task test home");
const { listen } = JSON.parse(execFileSync("paseo", ["daemon", "status", "--home", home, "--json"], { encoding: "utf8" }));
assert.match(listen, /^127\.0\.0\.1:\d+$/);
const client = createHostClient(listen, {
  clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false },
  localCredential: async () => (await readFile(join(home, "local-credential"), "utf8")).trim(),
});
const paseo = createPaseoApi(client);
const invoke = (method, input) => client.invokePluginRpc("personal-assistants", method, input);
const call = async (input, error) => {
  const result = await invoke("assistants", input);
  assert.equal(result.error, error, JSON.stringify({ op: input.op, change: input.change?.action }));
  return result;
};
const token = "EVENT_FIXTURE_" + randomUUID().slice(0, 8);
let bot;
let chat;
let other;
let toolBot;
let runBot;
const reload = () => execFileSync("paseo", ["plugin", "reload", "--home", home, "personal-assistants"], { stdio: "ignore" });
const timeline = async (agent = chat) => (await agent.timeline.refetch({
  direction: "tail", projection: "canonical", limit: 100,
})).entries.map(({ item }) => item);
const reports = async () => (await timeline()).filter((item) => item.type === "plugin" &&
  item.kind === "bot-schedule-result" && item.data.eventTaskId);
async function until(read, label, timeout = 90_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(500);
  }
  assert.fail(label);
}
const tasks = (change, error, id = bot.id) => call({ op: "tasks", id, change }, error);
const list = async () => (await tasks({ action: "list", kind: "event_trigger" })).eventTriggers;
const result = (task, state) => until(async () => {
  const match = (await reports()).find(({ data }) => data.eventTaskId === task.id);
  if (match) assert.equal(match.data.state, state);
  return match;
}, "Missing " + state + " event receipt for " + task.trigger.source);
async function connection(task) {
  const connection = (await tasks({ action: "event_connection", id: task.id })).eventConnection;
  assert.match(connection.localOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
  return { ...connection, url: connection.localOrigin + new URL(connection.url).pathname };
}
async function webhook(task, key, valid = true) {
  const { url, secret } = await connection(task);
  return fetch(url, { method: "POST", body: "UNTRUSTED_EXTERNAL_EVENT_" + token, headers: {
    Authorization: "Bearer " + (valid ? secret : "invalid"), "Idempotency-Key": key,
  } });
}

try {
  await client.connect();
  const { agentOptions } = await call({ op: "agent-options", config: { provider: "codex" } });
  const models = agentOptions.models.filter((model) => model.thinkingOptions?.some(({ id }) => id === "low"));
  assert.ok(models.length >= 2);
  const chosen = models.find(({ id }) => id === "lite/gpt-6.2-sol") ?? models[0];
  const agent = { provider: "codex", model: chosen.id, modeId: "auto", thinkingOptionId: "low" };
  const chatAgent = { ...agent, model: models.find(({ id }) => id !== chosen.id).id };
  bot = (await call({ op: "create", profile: { name: "事件任务演示", role: "Your demo role marker is " + token,
    memoryEnabled: false, agentConfig: chatAgent } })).bot;
  other = (await call({ op: "create", profile: { name: "事件隔离演示", memoryEnabled: false } })).bot;
  const create = async (trigger, prompt = "Reply only with your demo role marker. Do not call tools.", config = agent) =>
    (await tasks({ action: "create_event_task", task: { trigger, prompt, agent: config } })).savedEventTask;

  const pr = await create({ source: "github", event: "pull_request", repository: "demo/repo" });
  chat = paseo.agents.ref((await call({ op: "get", id: bot.id })).bot.agentId);
  assert.ok(chat.id);
  assert.equal((await chat.refresh()).agent.model, chatAgent.model);
  assert.equal((await list())[0].receivedAt, undefined);
  await tasks({ action: "event_connection", id: pr.id }, "TASK_NOT_FOUND", other.id);

  const githubConnection = await connection(pr);
  function github({ event = "pull_request", action = "opened", repo = "Demo/Repo", valid = true, key = "demo-pr-opened" } = {}) {
    const body = JSON.stringify({ action, repository: { full_name: repo }, pull_request: { id: 42, number: 7, body: "UNTRUSTED_" + token } });
    const signature = createHmac("sha256", valid ? githubConnection.secret : "invalid").update(body).digest("hex");
    return fetch(githubConnection.url, { method: "POST", body, headers: {
      "Content-Type": "application/json", "X-GitHub-Event": event, "X-GitHub-Delivery": key, "X-Hub-Signature-256": "sha256=" + signature,
    } });
  }
  assert.equal((await github({ valid: false })).status, 401);
  assert.equal((await github({ event: "issues" })).status, 204);
  assert.equal((await github({ action: "closed" })).status, 204);
  assert.equal((await github({ repo: "other/repo" })).status, 204);
  assert.equal((await github()).status, 202);
  reload();
  const prReport = await result(pr, "completed");
  assert.equal((await github()).status, 204);
  assert.equal((await connection(pr)).url, githubConnection.url);
  assert.equal((await reports()).filter(({ data }) => data.eventTaskId === pr.id).length, 1);
  const runner = paseo.agents.ref(prReport.data.runAgentId);
  const runnerState = (await runner.refresh()).agent;
  assert.equal(runnerState.model, agent.model);
  assert.equal(runnerState.currentModeId, agent.modeId);
  assert.equal(runnerState.background, true);
  const entries = await timeline(runner);
  assert.ok(JSON.stringify(entries).includes("https://github.com/demo/repo/pull/7"));
  assert.ok(entries.some((item) => item.type === "assistant_message" && item.text.includes(token)));
  assert.ok(!JSON.stringify(entries).includes("UNTRUSTED_"));
  assert.ok(prReport.data.text.includes(token));
  assert.ok((await list()).find(({ id }) => id === pr.id).receivedAt);
  console.log("PASS 隔离宿主在聊天未打开时接收签名 PR、选择任务模型、加载角色、重载后恢复且只回执一次");

  const generic = await create({ source: "webhook", event: "request" });
  const paused = (await tasks({ action: "pause_event_task", id: generic.id, revision: generic.revision })).savedEventTask;
  assert.equal((await webhook(generic, "paused")).status, 204);
  assert.equal((await webhook(generic, "bad-token", false)).status, 401);
  const updated = (await tasks({ action: "resume_event_task", id: generic.id, revision: paused.revision })).savedEventTask;
  assert.equal((await webhook(generic, "first")).status, 202);
  assert.equal((await webhook(generic, "first")).status, 204);
  await result(updated, "completed");
  console.log("PASS Webhook 鉴权、暂停、恢复与相同 Idempotency-Key 重试");

  const local = await create({ source: "paseo", event: "turn_finished" });
  await chat.send("Reply only with the word ready. Do not call tools.");
  await result(local, "completed");
  await delay(3_000);
  assert.equal((await reports()).filter(({ data }) => data.eventTaskId === local.id).length, 1);
  console.log("PASS Paseo 交互回合触发一次，后台事件运行结束不会再次触发");

  await tasks({ action: "pause_event_task", id: local.id, revision: local.revision });
  await tasks({ action: "update_event_task", id: pr.id, revision: pr.revision, task: {
    trigger: pr.trigger, prompt: pr.prompt, agent: { ...agent, model: "missing-fixture-model" },
  } }, "BOT_MODEL_UNAVAILABLE");
  console.log("PASS 保存时拒绝不可用模型并保留任务配置");

  // The fixture provider exercises the official MCP and lifecycle surfaces
  // deterministically without relying on a model to choose the expected tools.
  runBot = bot;
  const fixtureAgent = { provider: "eventfixture", model: "fixture-b", modeId: "ask" };
  toolBot = (await call({ op: "create", profile: { name: "事件审核与权限演示", memoryEnabled: false,
    agentConfig: fixtureAgent } })).bot;
  bot = toolBot;
  chat = paseo.agents.ref((await call({ op: "open", id: bot.id })).agent.id);
  const fixturePrompt = (changes) => chat.send("fixture tools " + JSON.stringify(changes));
  const reviewScope = { botId: bot.id, agentId: chat.id };
  const findDraft = () => until(async () => {
    const review = await invoke("assistant-reviews", { ...reviewScope, op: "list" });
    return review.drafts.find(({ kind }) => kind === "event-task.change");
  }, "Missing event task proposal");
  const requested = { trigger: { source: "github", events: ["issues.opened", "pull_request.opened"], repository: "demo/issues" },
    agent: fixtureAgent, prompt: "Report the pending issues." };
  await fixturePrompt([
    { action: "list_event_sources" }, { action: "list_event_models", provider: fixtureAgent.provider },
    { action: "permission_modes", provider: fixtureAgent.provider }, { action: "list", kind: "event_trigger" },
    { action: "create_event_task", task: requested },
  ]);
  const proposal = await findDraft();
  assert.equal((await list()).some(({ id }) => id === proposal.taskId), false);
  const approved = await invoke("assistant-reviews", { ...reviewScope, op: "confirm", id: proposal.id });
  assert.equal(approved.error, undefined);
  assert.deepEqual(approved.anchor.receipts.at(-1).eventTask,
    { botId: bot.id, taskId: proposal.taskId, source: "github", waiting: true });
  const issue = (await list()).find(({ id }) => id === proposal.taskId);
  assert.deepEqual(issue.trigger.events, requested.trigger.events);
  const issueConnection = await connection(issue);
  const body = JSON.stringify({ action: "opened", repository: { full_name: "demo/issues" }, issue: { id: 1234, number: 8 } });
  const signature = createHmac("sha256", issueConnection.secret).update(body).digest("hex");
  const response = await fetch(issueConnection.url, { method: "POST", body, headers: {
    "X-Hub-Signature-256": "sha256=" + signature, "X-GitHub-Event": "issues", "X-GitHub-Delivery": randomUUID(),
  } });
  assert.equal(response.status, 202);
  const issueReport = await result(issue, "completed");
  assert.ok(JSON.stringify(await timeline(paseo.agents.ref(issueReport.data.runAgentId)))
    .includes("https://github.com/demo/issues/issues/8"));
  const changedTask = { ...requested, trigger: { ...requested.trigger, events: [...requested.trigger.events, "push"] },
    prompt: "Updated instructions." };
  await fixturePrompt([{ action: "update_event_task", id: issue.id, revision: issue.revision, task: changedTask }]);
  const edit = await findDraft();
  assert.equal((await list()).find(({ id }) => id === issue.id).prompt, requested.prompt);
  assert.equal((await invoke("assistant-reviews", { ...reviewScope, op: "confirm", id: edit.id })).error, undefined);
  assert.equal((await list()).find(({ id }) => id === issue.id).prompt, changedTask.prompt);
  assert.deepEqual((await list()).find(({ id }) => id === issue.id).trigger.events, changedTask.trigger.events);
  assert.equal((await connection(issue)).url, issueConnection.url);
  console.log("PASS 官方宿主 MCP 查询和变更，创建与编辑审核，签名 Issue 投递及接入回执");

  const failure = await create({ source: "webhook", event: "request" }, "fixture failure", fixtureAgent);
  const permission = await create({ source: "webhook", event: "request" }, "fixture permission", fixtureAgent);
  assert.equal((await webhook(failure, "fail")).status, 202);
  assert.ok((await result(failure, "failed")).data.runAgentId);
  assert.equal((await webhook(permission, "ask")).status, 202);
  const stopped = (await result(permission, "permission")).data;
  assert.deepEqual([stopped.botId, stopped.eventTaskId, stopped.permissionStopped], [bot.id, permission.id, true]);
  const stoppedState = await paseo.agents.ref(stopped.runAgentId).refresh();
  assert.notEqual(stoppedState.agent.status, "running");
  const revised = (await tasks({ action: "update_event_task", id: permission.id, revision: permission.revision,
    task: { trigger: permission.trigger, prompt: permission.prompt, agent: { ...fixtureAgent, modeId: "read" } } })).savedEventTask;
  assert.equal((await webhook(revised, "read")).status, 202);
  await until(async () => (await reports()).find(({ data }) =>
    data.eventTaskId === revised.id && data.state === "completed"), "Missing result with revised permissions");
  assert.equal((await paseo.agents.ref(stopped.runAgentId).refresh()).agent.currentModeId, "ask");
  console.log("PASS 原生失败、停止授权运行，调整权限只影响下一次执行");
} finally {
  if (process.env.KEEP_EVENT_DEMO !== "1") {
    for (const fixture of new Set([bot, other, toolBot, runBot])) if (fixture) await call({ op: "delete", id: fixture.id }).catch(() => {});
  }
  await client.close();
}
