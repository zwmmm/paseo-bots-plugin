import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createPeerBotList } from "../server/aggregate.ts";
import { createHostCache } from "../server/host-cache.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the host cache updates archived Teams even when no Bot changes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bot-host-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cache = createHostCache(root);
  const team = { id: "4958df5c-8696-4e3b-ad71-f56ef45d52fc", name: "Studio", members: ["primary", "other"] };
  await cache.put("office", [], [team]);
  const archived = { ...team, archivedAt: "2026-12-14T00:00:00.000Z" };
  await cache.put("office", [], [{ ...archived, instructions: "Private", firstTask: "Private" }]);
  assert.deepEqual((await createHostCache(root).get("office")).teamPreviews, [archived]);
  await cache.put("office", [], []);
  assert.deepEqual((await cache.get("office")).teamPreviews, []);
});

test("an unavailable plugin shares concurrent probes and is retried after ten minutes", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const list = t.mock.fn(async () => {
    if (now < 600_000) return null;
    return ["peer bot"];
  });
  const peers = createPeerBotList(list);
  assert.deepEqual(await Promise.all([peers.get("peer"), peers.get("peer")]), [null, null]);
  now = 599_999;
  assert.equal(await peers.get("peer"), null);
  assert.equal(list.mock.callCount(), 1);
  now = 600_000;
  assert.deepEqual(await peers.get("peer"), ["peer bot"]);
  assert.equal(list.mock.callCount(), 2);
});

test("a host observed offline is probed when it comes back", async (t) => {
  const list = t.mock.fn(async () => null);
  const peers = createPeerBotList(list);
  assert.equal(await peers.get("peer"), null);
  peers.retainOnlineHosts(new Set(["peer"]));
  assert.equal(await peers.get("peer"), null);
  assert.equal(list.mock.callCount(), 1);
  peers.retainOnlineHosts(new Set());
  assert.equal(await peers.get("peer"), null);
  assert.equal(list.mock.callCount(), 2);
});

test("other errors escape and the next list can retry immediately", async (t) => {
  const error = new Error("Peer disconnected");
  const list = t.mock.fn(async () => { throw error; });
  const peers = createPeerBotList(list);
  await assert.rejects(peers.get("peer"), error);
  await assert.rejects(peers.get("peer"), error);
  assert.equal(list.mock.callCount(), 2);
});

test("mergeHostBots tags every bot with its host and orders the current host first", async () => {
  const { mergeHostBots } = await import("../server/aggregate.ts");
  const bot = (name) => ({ id: name, name });
  const merged = mergeHostBots([
    { hostId: "remote-b", hostLabel: "Server", bots: [bot("ServerBot")] },
    { hostId: "self", hostLabel: "MacBook", bots: [bot("LocalBot")] },
    { hostId: "remote-a", hostLabel: "Home", bots: [bot("HomeBot")] },
  ], "self");
  assert.deepEqual(merged.map((b) => b.name), ["LocalBot", "HomeBot", "ServerBot"]);
  assert.deepEqual(merged.map((b) => [b.hostId, b.hostLabel]), [
    ["self", "MacBook"], ["remote-a", "Home"], ["remote-b", "Server"],
  ]);
});

test("mergeHostBots sorts remaining hosts by label when the current host is absent", async () => {
  const { mergeHostBots } = await import("../server/aggregate.ts");
  const bot = (name) => ({ id: name, name });
  const merged = mergeHostBots([
    { hostId: "z", hostLabel: "Zed", bots: [bot("zBot")] },
    { hostId: "a", hostLabel: "Alpha", bots: [bot("aBot")] },
  ], "self");
  assert.deepEqual(merged.map((b) => b.name), ["aBot", "zBot"]);
});

test("mergeHostBots drops nothing from an empty host entry", async () => {
  const { mergeHostBots } = await import("../server/aggregate.ts");
  const merged = mergeHostBots([
    { hostId: "self", hostLabel: "MacBook", bots: [{ id: "s1", name: "LocalBot" }] },
    { hostId: "offline", hostLabel: "Home", bots: [] },
  ], "self");
  assert.deepEqual(merged.map((b) => b.name), ["LocalBot"]);
});

test("mergeHostBots preserves the offline flag on cached bots", async () => {
  const { mergeHostBots } = await import("../server/aggregate.ts");
  const merged = mergeHostBots([
    { hostId: "self", hostLabel: "MacBook", bots: [{ id: "s1", name: "LocalBot" }] },
    { hostId: "offline", hostLabel: "Home", bots: [{ id: "r1", name: "HomeBot", offline: true }] },
  ], "self");
  assert.deepEqual(merged.map((b) => [b.name, b.offline]), [["LocalBot", undefined], ["HomeBot", true]]);
});
