import { strict as assert } from "node:assert";
import { test } from "node:test";

test("host discovery does not save a device order until the first drag, including archived slots", async () => {
  const { createSidebarOrder } = await import("../client/sidebar-order.ts");
  let saved;
  const storage = { read: async () => saved ?? null, write: async value => { saved = value; } };
  const device = createSidebarOrder(storage);
  await device.remember(["Office"]);
  await device.remember(["Home", "Archived", "Office", "Team"]);
  assert.deepEqual(device.get().keys, []);
  await device.move(["Home", "Archived", "Office", "Team"], "Team", "Home");
  await device.remember(["Home", "Office", "Team", "New"]);
  const reopened = createSidebarOrder(storage);
  await reopened.load();
  assert.deepEqual(reopened.get().keys, ["Team", "Home", "Archived", "Office", "New"]);
});

test("preserves a mixed host order across client reload, new cards, and temporary absence", async () => {
  const { botOrderKey, createSidebarOrder, sortSidebarBots } = await import("../client/sidebar-order.ts");
  const local = { hostId: "local", id: "primary", name: "Local" };
  const remote = { hostId: "peer", id: "primary", name: "Remote" };
  const next = { hostId: "local", id: "second", name: "New" };
  let saved;
  const storage = { read: async () => saved ?? null, write: async (value) => { saved = value; } };
  const store = createSidebarOrder(storage);
  const keys = (bots) => bots.map(bot => botOrderKey(bot, "local"));
  const visible = (owner, bots) => sortSidebarBots(bots, "local", owner.get().keys).map(bot => bot.name);
  await store.load();
  await store.remember(keys([local, remote]));
  assert.equal(await store.move(keys([local, remote]), keys([remote])[0], keys([local])[0]), true);
  const reopened = createSidebarOrder(storage);
  await reopened.load();
  assert.deepEqual(visible(reopened, [local, remote]), ["Remote", "Local"]);
  await reopened.remember(keys([local, next]));
  assert.deepEqual(visible(reopened, [local, next]), ["Local", "New"]);
  assert.deepEqual(visible(reopened, [local, next, { ...remote, offline: true }]), ["Remote", "Local", "New"]);
  assert.deepEqual(visible(reopened, [remote, next]), ["Remote", "New"]);
});

test("a failed initial read cannot replace the saved client order", async () => {
  const { createSidebarOrder } = await import("../client/sidebar-order.ts");
  let saved = '["B","A"]';
  let reads = 0;
  const store = createSidebarOrder({
    read: async () => { if (!reads++) throw new Error("temporary read failure"); return saved; },
    write: async value => { saved = value; },
  });
  await store.load();
  await store.remember(["A", "B"]);
  assert.deepEqual(store.get().keys, ["B", "A"]);
  assert.equal(saved, '["B","A"]');
});

test("remembering a new card in a second client view preserves the latest stored order", async () => {
  const { createSidebarOrder } = await import("../client/sidebar-order.ts");
  let saved = '["A","B","C"]';
  const storage = { read: async () => saved, write: async value => { saved = value; } };
  const first = createSidebarOrder(storage);
  const second = createSidebarOrder(storage);
  await Promise.all([first.load(), second.load()]);
  await first.move(["A", "B", "C"], "C", "A");
  await second.remember(["A", "B", "C", "D"]);
  assert.deepEqual(second.get().keys, ["C", "A", "B", "D"]);
  assert.equal(saved, '["C","A","B","D"]');
});
