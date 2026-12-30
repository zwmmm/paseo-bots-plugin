import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, open, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createPaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const scenario = ["live", "deleted"].find((name) => process.argv.includes("--" + name)) ?? "archived";
// Leave the isolated daemon running for manual review, even after a failure.
const keep = process.env.KEEP_RESULT_CARDS_DEMO === "1";
const home = await mkdtemp(join(tmpdir(), "paseo-result-cards-" + scenario + "."));
const stopCommand = "paseo daemon stop --home " + JSON.stringify(home);
const cli = (...args) => execFileSync("paseo", [...args, "--home", home], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
async function waitFor(work, description, timeoutMs = 20_000, interval = 200) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await work();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(interval);
  }
  throw new Error("Timed out waiting for " + description + (lastError ? ": " + lastError.message : ""));
}

let child;
let client;
let address;
let exitCode = 0;
try {
  cli("daemon", "config", "set", "pluginsEnabled", "true");
  const port = await freePort();
  // Print this before starting the detached daemon, so an interrupted run can still be cleaned up.
  if (keep) console.log("The isolated daemon will keep running. Stop it with: " + stopCommand);
  const log = await open(join(home, "daemon.log"), "a");
  child = spawn("paseo", ["daemon", "run", "--home", home], {
    env: { ...process.env, PASEO_LISTEN: "127.0.0.1:" + port, PASEO_RELAY_ENABLED: "false", PASEO_WEB_UI_ENABLED: "true" },
    stdio: ["ignore", log.fd, log.fd], detached: keep,
  });
  await log.close();
  const listen = await waitFor(() => {
    const status = JSON.parse(cli("daemon", "status", "--json"));
    return status.listen || null;
  }, "isolated daemon listening", 15_000);
  assert.equal(listen, "127.0.0.1:" + port);
  address = "http://" + listen;

  cli("plugin", "install", repo, "--json");
  cli("plugin", "install", join(repo, "tests", "fixtures", "event-fixture-provider"), "--json");
  await waitFor(() => {
    const plugins = JSON.parse(cli("plugin", "ls", "--json"));
    return ["personal-assistants", "event-fixture-provider"].every((id) =>
      plugins.some((plugin) => plugin.id === id && plugin.status === "running"));
  }, "plugins running", 15_000);

  client = createHostClient(listen, {
    clientId: randomUUID(), clientType: "cli", reconnect: { enabled: false },
    localCredential: async () => (await readFile(join(home, "local-credential"), "utf8").catch(() => "")).trim(),
  });
  await client.connect();
  const paseo = createPaseoApi(client);
  const call = (input) => client.invokePluginRpc("personal-assistants", "assistants", input);
  const rpc = async (input) => {
    const result = await call(input);
    assert.equal(result.error, undefined, JSON.stringify({ input, result }));
    return result;
  };
  const mainChatId = async (botId) => (await rpc({ op: "get", id: botId })).bot.agentId;
  const readReports = async (botId) => {
    try {
      const all = JSON.parse(await readFile(join(home, "plugin-data", "personal-assistants", "bots", botId, "schedule-reports.json"), "utf8"));
      return all;
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  const cardItems = async (handle) => {
    const page = await handle.timeline.refetch({ direction: "tail", limit: 200, projection: "canonical" });
    assert.equal(page.error, null);
    return page.entries.map(({ item }) => item)
      .filter((item) => item.type === "plugin" && item.kind === "bot-schedule-result");
  };
  const config = { provider: "eventfixture/fixture-a", modeId: "ask" };
  const createBot = async (name) => (await rpc({ op: "create", profile: {
    name, memoryEnabled: false, agentConfig: { provider: "eventfixture", model: "fixture-a", modeId: "ask" },
  } })).bot;

  const bot = await createBot("Result cards " + scenario);
  const opened = await rpc({ op: "open", id: bot.id });
  const main = paseo.agents.ref(opened.agent.id);
  const mainState = (await main.refresh()).agent;
  assert.ok(mainState.workspaceId);
  const workspace = paseo.workspaces.ref(mainState.workspaceId);
  const mainRun = await main.run("Hello", { timeoutMs: 20_000 });
  assert.equal(mainRun.status, "idle");
  const mainSnapshot = (await main.refresh()).agent;
  const tabConfig = { provider: mainSnapshot.provider + "/" + mainSnapshot.model,
    ...(mainSnapshot.modeId && { modeId: mainSnapshot.modeId }) };

  if (scenario === "live") {
    const tab = await workspace.agents.create({ config: tabConfig, title: "Live main tab" });
    const tabRun = await tab.run("Hello from a new tab", { timeoutMs: 20_000 });
    assert.equal(tabRun.status, "idle");
    await delay(1_000);
    assert.equal(await mainChatId(bot.id), main.id, "a new tab must not take over a live main chat");
    assert.equal((await cardItems(tab)).length, 0);
    cli("plugin", "reload", "personal-assistants");
    await waitFor(async () => (await call({ op: "get", id: bot.id })).bot?.agentId === main.id, "live main after reload");
    assert.equal(await mainChatId(bot.id), main.id);
    console.log("PASS live main chat keeps ownership when a new tab with a first message is created; " + home);
  } else {
    if (scenario === "deleted") cli("delete", main.id);
    else await main.archive();
    assert.equal(await mainChatId(bot.id), main.id, "the main chat remains registered until a successor exists");
    const unread = async () => (await rpc({ op: "list", local: true })).bots.find(({ id }) => id === bot.id).unread;
    const view = async ({ agentId, id: resultId }) => {
      await rpc({ op: "viewed", id: bot.id, agentId, resultId });
      assert.equal(await unread(), undefined);
    };
    // Clear the badge of the first turn so later checks can only see badges set by waiting cards.
    await view(await waitFor(unread, "unread indicator for the first turn"));
    const oldCards = async () => scenario === "deleted" ? [] : cardItems(main);
    const tasks = (change) => rpc({ op: "tasks", id: bot.id, change });
    const saved = await tasks({ action: "save", name: "Result card verification", prompt: "fixture markdown",
      cron: "0 0 1 1 *", timezone: "UTC", agent: { provider: "eventfixture", model: "fixture-a", modeId: "ask" } });
    const task = saved.tasks.find(({ name }) => name === "Result card verification");
    assert.ok(task, JSON.stringify(saved));
    await tasks({ action: "run", id: task.id });
    const pending = await waitFor(async () => {
      const reports = await readReports(bot.id);
      return reports.find((report) => report.id.startsWith("schedule:") && report.undelivered) || null;
    }, "finishing schedule report", 30_000);
    assert.equal(pending.agentId, main.id);
    assert.deepEqual(await oldCards(), [], "an archived chat must not receive the card");
    await view(await waitFor(unread, "unread indicator while the schedule card is undelivered"));

    const { savedEventTask } = await tasks({ action: "create_event_task", task: { prompt: "Summarize the event",
      trigger: { source: "webhook", event: "request" }, agent: { provider: "eventfixture", model: "fixture-a", modeId: "ask" } } });
    const { eventConnection } = await tasks({ action: "event_connection", id: savedEventTask.id });
    const sent = await fetch(eventConnection.localOrigin + new URL(eventConnection.url).pathname, { method: "POST", body: "demo",
      headers: { Authorization: "Bearer " + eventConnection.secret, "Idempotency-Key": randomUUID() } });
    assert.equal(sent.status, 202);
    const eventUnread = await waitFor(unread, "unread indicator for the waiting event card", 60_000);
    assert.equal(eventUnread.agentId, main.id);
    const waiting = (await readReports(bot.id)).find(({ id }) => id.startsWith("event:"));
    assert.equal(waiting.eventTargetUnavailable, true);
    await view(eventUnread);
    // The worker retries every 2 seconds. A viewed indicator must stay cleared across several retries.
    await delay(7_000);
    assert.equal(await unread(), undefined, "retries must not bring back a viewed unread indicator");
    assert.deepEqual(await oldCards(), []);

    const tab = await workspace.agents.create({ config: tabConfig, title: "Fresh Bot chat" });
    await waitFor(async () => await mainChatId(bot.id) === tab.id, "new chat registered as main");
    const cards = await waitFor(async () => {
      const items = await cardItems(tab);
      return items.length >= 2 && items;
    }, "schedule and event cards in the new main chat");
    assert.deepEqual(cards.map(({ id }) => id), [pending.id, waiting.id]);
    await waitFor(async () => (await unread())?.id === waiting.id, "unread indicator for the delivered event card");
    assert.equal((await unread()).agentId, tab.id);
    const tabRun = await tab.run("Hello from the new chat", { timeoutMs: 20_000 });
    assert.equal(tabRun.status, "idle");
    assert.match(cards[0].data.text, /Demo summary/);
    const delivered = (await readReports(bot.id)).find(({ id }) => id === pending.id);
    assert.equal(delivered.agentId, tab.id);
    assert.equal(delivered.undelivered, undefined);
    assert.deepEqual(await oldCards(), []);

    cli("plugin", "reload", "personal-assistants");
    await waitFor(async () => {
      const result = await call({ op: "open", id: bot.id });
      return result.error === undefined && result.agent?.id === tab.id;
    }, "reopening after plugin reload", 15_000);
    await delay(500);
    assert.equal(await mainChatId(bot.id), tab.id);
    assert.deepEqual((await cardItems(tab)).map(({ id }) => id), [pending.id, waiting.id], "reload must not duplicate a card");
    assert.deepEqual(await oldCards(), []);
    assert.equal((await readReports(bot.id)).find(({ id }) => id === pending.id).undelivered, undefined);
    console.log("PASS schedule and event cards for " + scenario + " main chat show unread, reach the new main chat once and survive plugin reload; " + home);
  }
} catch (error) {
  exitCode = 1;
  console.error(error);
  console.error("PASEO_HOME=" + home);
} finally {
  await client?.close().catch(() => undefined);
  if (keep && address && child.exitCode === null) {
    child.unref();
    console.log("Isolated Paseo is still running for review: " + address);
    console.log("Stop it with: " + stopCommand);
  } else if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([new Promise((resolve) => child.once("exit", resolve)), delay(5_000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  if (exitCode === 0) console.log("PASEO_HOME=" + home);
}
process.exitCode = exitCode;
