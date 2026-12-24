import { unavailable, permission } from "../server/team-routing.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { discussion, dispatch, publish, stop, decide } from "../server/team-routing.ts";
import { validateTeam } from "../shared/teams.ts";

const members = ["a", "b", "c"].map((id) => ({ id, name: id, color: "#83CBAC", portrait: "square" }));
const draft = { name: " Test ", members: ["a", "b"], instructions: " Check " };
test("Team profile validates the full local roster and whitespace", () => {
  assert.deepEqual(validateTeam(draft, members), { ...draft, name: "Test", instructions: "Check" });
  for (const change of [
    { members: [] },
    { members: ["a"] },
    { name: " " },
    { instructions: " " },
    { members: ["a", "a"] },
    { members: ["remote"] },
  ])
    assert.throws(() => validateTeam({ ...draft, ...change }, members));
});
test("a linked host lists and restores a Team on its owner without changing local Teams", async (t) => {
  const { installTeams } = await import("../server/teams.ts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "team-hosts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const handlers = new Map();
  for (const host of ["home", "office"]) {
    installTeams({ handle(contract, fn) {
      handlers.set(host, input => fn(contract.input.parse(input), { paseo: {} }));
    } }, {
      root: Promise.resolve(join(root, host)), list: async () => members, signal: AbortSignal.abort(),
      self: async () => host, forward: (id, method, input) => handlers.get(id)(input),
    });
  }
  const home = handlers.get("home"), office = handlers.get("office");
  const { team } = await office({ op: "save", profile: draft });
  const { team: archived } = await office({ op: "archive", id: team.id, version: team.version });
  const target = { hostId: "office", id: team.id };
  assert.deepEqual((await home({ op: "list", hostId: "office" })).teams, [archived]);
  assert.equal((await home({ op: "restore", ...target, version: team.version })).error, "teamStale");
  const restored = await home({ op: "restore", ...target, version: archived.version });
  assert.equal(restored.team.id, team.id);
  assert.equal((await office({ op: "list" })).teams[0].archivedAt, undefined);
  assert.deepEqual((await home({ op: "list" })).teams, []);
  assert.equal((await home({ op: "list", hostId: "missing" })).error, "teamUnavailable");
});
test("dispatch needs two available Bots even when only one receives work", () => {
  const d = discussion("team", "main");
  const work = [{ member: "a", task: "Review" }];
  assert.throws(() => dispatch(d, work, members.slice(0, 1)), /teamMembersRequired/);
  assert.equal(d.queue.length, 0);
  assert.equal(dispatch(d, work, members.slice(0, 2)).length, 1);
});
function setup() {
  const d = discussion("team", "main");
  dispatch(
    d,
    members.map(({ id }) => ({ member: id, task: "Check " + id })),
    members,
  );
  const send = (from, action, other = {}) =>
    publish(d, members, from, "turn", { taskId: d.tasks.find((x) => x.owner === from)?.id, action, text: "@b", ...other });
  return { d, send };
}
test("only last completion schedules one decision, even across reload", () => {
  const { d, send } = setup();
  send("a", "comment");
  send("a", "complete");
  send("b", "complete");
  assert.equal(d.wakes.length, 0);
  send("c", "complete");
  assert.equal(d.wakes.length, 1);
  const saved = JSON.parse(JSON.stringify(d));
  decide(saved);
  assert.equal(saved.wakes.length, 1);
  assert.throws(() => send("c", "complete"));
});
test("question is separate from delivery, only the target may answer", () => {
  const { d, send } = setup();
  const q = send("a", "ask", { target: "b" });
  assert.throws(() => send("c", "reply", { reference: q.id }));
  send("b", "reply", { reference: q.id });
  assert.equal(d.tasks[0].state, "working");
  assert.equal(d.wakes.length, 0);
  assert.throws(() => send("b", "reply", { reference: q.id }));
  assert.throws(() => send("b", "complete", { taskId: d.tasks[0].id }));
  assert.throws(() => send("a", "ask", { target: "outside" }));
});
test("handoff preserves the task, the fourth request pauses and stop freezes late output", () => {
  const { d, send } = setup();
  const taskId = d.tasks[0].id;
  for (const [from, target] of [
    ["a", "b"],
    ["b", "a"],
    ["a", "b"],
    ["b", "a"],
  ])
    send(from, "handoff", { taskId, target });
  assert.equal(d.tasks.length, 3);
  assert.equal(d.tasks[0].owner, "b");
  assert.equal(d.tasks[0].state, "limit");
  assert.equal(d.wakes.length, 1);
  stop(d);
  assert.throws(() => send("c", "complete"));
  assert.equal(d.queue.filter((x) => x.state === "pending").length, 0);
});
test("an early answer cancels the queued question before another turn starts", () => {
  const { d, send } = setup();
  const question = send("a", "ask", { target: "b" });
  send("b", "reply", { reference: question.id });
  assert.equal(d.queue.filter((x) => x.to === "b" && x.from === "a" && x.state === "pending").length, 0);
});
test("a summary is a separate native turn boundary with no duplicate member body", () => {
  const { d, send } = setup();
  for (const id of ["a", "b", "c"]) send(id, "complete");
  assert.ok(d.posts.every((p) => !p.wake));
  assert.equal(d.wakes[0].keys[0], "1:summary");
});
test("repeated tool calls in one turn deliver a single question", () => {
  const { d, send } = setup();
  const q = send("a", "ask", { target: "b" });
  assert.equal(send("a", "ask", { target: "b" }).id, q.id);
  assert.equal(d.posts.length, 1);
});
test("removal during a pending question returns the task and cancels the delivery", async () => {
  const { unavailable } = await import("../server/team-routing.ts");
  const { d, send } = setup();
  send("a", "ask", { target: "b" });
  unavailable(d, "b");
  assert.equal(d.tasks[0].state, "failed");
  assert.equal(d.tasks[1].state, "failed");
  assert.equal(d.tasks[2].state, "working");
  assert.equal(d.wakes.length, 1);
  assert.deepEqual(d.questions, {});
});
test("stopped sessions ignore turn callbacks and new work cannot revive a stopped delivery", () => {
  const { d, send } = setup();
  send("a", "ask", { target: "b" });
  stop(d);
  dispatch(d, [{ member: "a", task: "Fresh" }], members);
  assert.throws(() => send("a", "complete"));
  assert.equal(d.queue.filter((q) => q.state === "pending").length, 1);
});
test("separate native tabs get the current Team prompt exactly once for any provider", async (t) => {
  const { installTeams } = await import("../server/teams.ts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "teams-"));
  const life = new AbortController();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { writeJson } = await import("../server/json-file.ts");
  const sessions = [discussion("first", "one"), discussion("first", "two"), discussion("second", "other")];
  const teams = [
    { ...draft, id: "first", workspace: "w", instructions: "Red team", version: 1 },
    { ...draft, id: "second", workspace: "w2", instructions: "Blue team", version: 1 },
  ];
  await writeJson(join(root, "teams.json"), { teams, sessions, drafts: [] });
  const api = installTeams({ handle() {} }, { root: Promise.resolve(root), list: async () => members, signal: life.signal,
    memory: async id => ({ tools: [{ name: "bot_mem_read" }], prompt: "Memory for " + id }) });
  for (const [agentId, provider] of [
    ["one", "claude"],
    ["two", "future-provider"],
  ]) {
    const request = {
      agentId,
      provider,
      workspaceId: "w",
      labels: {},
      background: false,
      cwd: join(root, "bots", "teams", "first"),
      reason: "resume",
      tools: [],
      appendSystemPrompt: ["base"],
    };
    await api.prepare(request, {}, [], { name: "bot_starters" });
    await api.prepare(request, {}, [], { name: "bot_starters" });
    assert.equal(request.appendSystemPrompt.length, 2);
    assert.match(request.appendSystemPrompt[1], /Red team/);
    assert.match(request.appendSystemPrompt[1], /Memory for first/);
    assert.doesNotMatch(request.appendSystemPrompt[1], /Blue team/);
    assert.deepEqual(
      request.tools.map((t) => t.name),
      ["team_history", "team_dispatch", "bot_starters", "bot_mem_read"],
    );
  }
});
test("restart preserves queued work, isolates missing receipts and never infers success from a turn ending", async () => {
  const { reconcile } = await import("../server/team-routing.ts");
  const { d } = setup();
  const [a, b, c] = d.queue;
  a.state = b.state = c.state = "sending";
  reconcile(d, a.id, "queued");
  reconcile(d, b.id, "missing");
  reconcile(d, c.id, "finished");
  assert.deepEqual(
    d.queue.map((q) => q.state),
    ["accepted", "unknown", "done"],
  );
  assert.deepEqual(
    d.tasks.map((t) => t.state),
    ["working", "uncertain", "decision"],
  );
  assert.equal(d.wakes.length, 1);
  assert.equal(d.wakes[0].keys.length, 2);
});
test("draft confirmation checks origin, version and member availability, and retries return one team", async (t) => {
  const { installTeams } = await import("../server/teams.ts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "teams-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let rpc,
    allowed = true,
    roster = members;
  const api = installTeams(
    {
      handle(_, fn) {
        rpc = (input) => fn(input, { paseo: {} });
      },
    },
    { root: Promise.resolve(root), list: async () => roster, canDraft: async () => allowed, signal: AbortSignal.abort() },
  );
  const { draft: first } = await api.propose({}, "a", "source", draft);
  const request = { op: "confirm", id: first.id, main: "source", version: 1 };
  assert.ok((await rpc({ ...request, main: "other" })).error);
  assert.equal((await rpc({ op: "list" })).teams.length, 0);
  allowed = false;
  assert.ok((await rpc(request)).error);
  allowed = true;
  roster = members.slice(1);
  assert.ok((await rpc(request)).error);
  roster = members;
  const { draft: updated } = await api.propose({}, "a", "source", { version: 1, instructions: "new rules" });
  assert.equal(updated.id, first.id);
  assert.equal(updated.name, first.name);
  assert.equal((await rpc(request)).error, "teamStale");
  const results = await Promise.all([rpc({ ...request, version: 2 }), rpc({ ...request, version: 2 })]);
  assert.equal(results[0].team.id, results[1].team.id);
  const single = { ...draft, name: "Solo", members: ["a"] };
  const { draft: solo } = await api.propose({}, "a", "source", single);
  assert.equal((await rpc({ op: "confirm", main: "source", id: solo.id, version: solo.version })).error, "teamMembersRequired");
  const edit = { op: "save", profile: single, id: results[0].team.id, version: 1, confirmed: true };
  assert.equal((await rpc(edit)).error, "teamMembersRequired");
  assert.deepEqual((await rpc({ op: "list" })).teams[0].members, ["a", "b"]);
  assert.equal((await rpc({ op: "list" })).teams.length, 1);
});
test("missing respondent never invalidates the asking member's own session", async () => {
  const { unavailable } = await import("../server/team-routing.ts");
  const { d, send } = setup();
  send("a", "ask", { target: "b" });
  unavailable(d, "b", "lost");
  assert.equal(d.tasks[0].state, "failed");
  assert.equal(d.tasks[1].state, "lost");
});
test("native user input cannot consume an accepted delivery or unknown receipt", async () => {
  const { finishDelivery } = await import("../server/team-routing.ts");
  const { d } = setup(),
    q = d.queue[0];
  q.state = "accepted";
  d.children.a = "child";
  finishDelivery(d, "child", "manual", ["other-message"]);
  assert.equal(q.state, "accepted");
  finishDelivery(d, "child", "delivery", [q.id]);
  assert.equal(q.turn, "delivery");
  assert.equal(q.state, "done");
});
test("removing a Bot withdraws its already accepted request and preserves unrelated deliveries", () => {
  const { d } = setup();
  d.queue[0].state = "accepted";
  unavailable(d, "a");
  assert.equal(d.queue[0].state, "stopped");
  assert.equal(d.queue[1].state, "pending");
});
test("independent pending permissions remain visible until each resolution", () => {
  const { d } = setup();
  permission(d, "child", "first", "first action");
  permission(d, "child", "second", "second action");
  permission(d, "child", "first");
  assert.deepEqual(d.approvals.child, { second: "second action" });
  permission(d, "child", "second");
  assert.deepEqual(d.approvals, {});
});
test("a reconciled receipt clears uncertainty and retires obsolete pending decisions", async () => {
  const { reconcile } = await import("../server/team-routing.ts");
  const { d } = setup();
  const q = d.queue[0];
  q.state = "sending";
  reconcile(d, q.id, "missing");
  reconcile(d, q.id, "queued");
  assert.equal(d.tasks[0].state, "working");
  assert.equal(d.wakes.filter((w) => w.state === "pending").length, 0);
  reconcile(d, q.id, "finished", "turn");
  assert.equal(d.tasks[0].state, "decision");
});
test("an interrupted turn followed by archival requires explicit reconstruction", () => {
  const { d } = setup();
  d.tasks[0].state = "failed";
  d.tasks[0].reason = "teamUnfinished";
  unavailable(d, "a", "lost");
  assert.equal(d.tasks[0].state, "lost");
});
test("an outstanding question cannot spend the handoff budget", () => {
  const { d, send } = setup();
  send("a", "ask", { target: "b" });
  assert.throws(() => send("a", "handoff", { target: "c" }), /teamPending/);
  assert.equal(d.tasks[0].requests.length, 1);
});

test("Team profiles retain an independent model selection and support reverting to host defaults", () => {
  for (const agentConfig of [{ provider: "other", model: "org/model" }, { profileId: "work" }, null]) {
    assert.deepEqual(validateTeam({ ...draft, agentConfig }, members).agentConfig, agentConfig);
  }
});

test("only the first public message replaces the matching member's pending bubble", () => {
  const { d, send } = setup();
  const [first, second] = d.queue;
  first.state = second.state = "accepted";
  const question = send("a", "ask", { target: "b" });
  assert.equal(first.postId, question.id);
  assert.equal(question.sent, true);
  assert.equal(send("a", "comment", { text: "More context" }).sent, undefined);
  assert.equal(first.postId, question.id);
  const delivery = d.queue.at(-1);
  delivery.state = "sending";
  const reply = send("b", "reply", { reference: question.id });
  assert.equal(delivery.postId, reply.id);
  assert.equal(second.postId, undefined);
  const done = send("b", "complete");
  assert.equal(second.postId, done.id);
  assert.equal(d.wakes.length, 0);
});

test("member rows stay outside a running main turn and are appended just once in dispatch order", async () => {
  const { pendingRows } = await import("../server/team-routing.ts");
  const { d, send } = setup();
  d.turns.main = "dispatch";
  assert.deepEqual(pendingRows(d), []);
  d.queue[0].state = "accepted";
  send("a", "comment");
  const result = send("a", "complete");
  delete d.turns.main;
  assert.deepEqual(pendingRows(d).map(row => row.id), [...d.queue.map(q => q.id), result.id]);
  d.displayed.push(...d.queue.map(q => q.id));
  result.sent = true;
  assert.deepEqual(pendingRows(d), []);
});

test("Team settings validate provider choices before saving and keep them out of agent proposals", async t => {
  const { installTeams } = await import("../server/teams.ts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "team-model-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let rpc;
  const api = installTeams({ handle(route, handler) {
    rpc = (input, paseo) => handler(route.input.parse(input), { paseo });
  } }, { root: Promise.resolve(root), list: async () => members });
  const paseo = { providers: {
    listAvailable: async () => ({ providers: [{ provider: "future-provider", available: true }] }),
    listModels: async () => ({ models: [{ id: "org/model" }] }),
  } };
  const agentConfig = { provider: "future-provider", model: "org/model" };
  assert.equal(api.proposal.parse({ ...draft, agentConfig }).agentConfig, undefined);
  const { team } = await rpc({ op: "save", profile: { ...draft, agentConfig } }, paseo);
  assert.deepEqual(team.agentConfig, agentConfig);
  const update = config => rpc({ op: "save", id: team.id, version: team.version, profile: { ...draft, agentConfig: config } }, paseo);
  assert.equal((await update({ provider: "unavailable" })).error, "BOT_PROVIDER_UNAVAILABLE");
  assert.equal((await update({ ...agentConfig, model: "missing" })).error, "BOT_MODEL_UNAVAILABLE");
  assert.deepEqual((await rpc({ op: "list" }, paseo)).teams[0].agentConfig, agentConfig);
  assert.equal((await update(null)).team.agentConfig, null);
});

test("Team history is incremental, scoped to the receiving agent and committed only on success", async t => {
  const { installTeams } = await import("../server/teams.ts");
  const { writeJson } = await import("../server/json-file.ts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "team-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const team = { ...draft, id: "team", workspace: "w", version: 1, memoryEnabled: false };
  const d = discussion(team.id, "main");
  d.children = { a: "writer", b: "reader" };
  const [task] = dispatch(d, [{ member: "a", task: "Review" }], members);
  await writeJson(join(root, "teams.json"), { teams: [team], sessions: [d], drafts: [] });
  let rpc;
  const api = installTeams({ handle(_, fn) { rpc = input => fn(input, { paseo: {} }); } }, {
    root: Promise.resolve(root), list: async () => members, signal: AbortSignal.abort(),
  });
  async function open(id, provider) {
    const member = id === "main" ? null : id === "writer" ? "a" : "b";
    const cwd = join(root, "bots", "teams", team.id, ...(member ? ["main", member] : []));
    const agent = { id, cwd, provider, background: !!member, workspaceId: "w" };
    const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent }) }) } };
    const request = { ...agent, agentId: id, labels: {}, tools: [] };
    await api.prepare(request, paseo, [], { name: "bot_starters" });
    return async (input = {}) => JSON.parse((await request.tools.find(x => x.name === "team_history")
      .execute(input, { agent, paseo })).text);
  }
  const main = await open("main", "future-provider");
  const writer = await open("writer", "claude");
  const reader = await open("reader", "future-provider");
  await api.before({}, "main", "one");
  assert.deepEqual(await main(), { unchanged: true });
  assert.deepEqual(await writer(), { unchanged: true });
  const post = text => api.event({}, "writer", live => publish(live, members, "a", text,
    { taskId: task.id, action: "comment", text }));
  await post("First");
  assert.deepEqual(await writer(), { unchanged: true });
  const results = await Promise.all([main(), main()]);
  assert.deepEqual(results.flatMap(r => r.posts ?? []).map(p => p.text), ["First"]);
  assert.equal((await reader()).posts.length, 1);
  await api.after({}, "main", "one", { kind: "failed", error: { message: "interrupted" } });
  await api.before({}, "main", "two");
  assert.deepEqual((await main()).posts.map(p => p.text), ["First"]);
  await post("Second");
  assert.deepEqual((await main()).posts.map(p => p.text), ["Second"]);
  await api.after({}, "main", "two", { kind: "completed" });
  await api.before({}, "main", "three");
  assert.deepEqual(await main({ after: 0 }), { unchanged: true });
  await api.event({}, "main", live => {
    live.tasks[0].state = "failed";
    decide(live);
    live.wakes[0].state = "accepted";
  });
  const exception = await main();
  assert.deepEqual(exception.posts, []);
  assert.equal(exception.tasks[0].state, "failed");
  assert.deepEqual(await main(), { unchanged: true });
  await api.event({}, "writer", live => {
    live.tasks[0].state = "working";
    live.wakes[0].state = "done";
    for (let i = 0; i < 31; i++) publish(live, members, "a", "batch",
      { taskId: task.id, action: "comment", text: String(i) });
  });
  assert.deepEqual(await main({ after: 33 }), { unchanged: true });
  const first = await main();
  assert.deepEqual([first.posts.length, first.posts[0].seq, first.more], [30, 3, true]);
  const last = await main({ after: 32 });
  assert.deepEqual([last.posts.length, last.posts[0].seq, last.more], [1, 33, false]);
  assert.deepEqual(await main(), { unchanged: true });
  await api.event({}, "main", live => {
    live.tasks[0].state = "failed";
    live.seen.reader = live.posts.length;
    delete live.reading.reader;
  });
  assert.deepEqual(await rpc({ op: "retry", id: task.id, main: "main", version: 0, target: "b" }), {});
  await api.event({}, "reader", live => { live.queue.at(-1).state = "accepted"; });
  const transfer = await reader();
  assert.equal(transfer.tasks?.[0].owner, "b");
  assert.deepEqual(transfer.posts, []);
  assert.deepEqual(await reader(), { unchanged: true });
});

test("only active deliveries signal a handoff or a summary when there are no unread posts", async () => {
  const { historyOffset } = await import("../server/team-routing.ts");
  const { d, send } = setup();
  d.children = { a: "writer", b: "reader" };
  d.queue[0].state = "accepted";
  assert.equal(historyOffset(d, "writer"), undefined);
  send("a", "handoff", { target: "b" });
  d.seen.reader = 1;
  assert.equal(historyOffset(d, "reader"), undefined);
  d.queue.at(-1).state = "sending";
  assert.equal(historyOffset(d, "reader"), 1);
  d.reading.reader = 1;
  assert.equal(historyOffset(d, "reader"), undefined);
  d.seen.main = 1;
  d.wakes.push({ id: "notify", keys: ["1:summary"], state: "accepted" });
  assert.equal(historyOffset(d, "main"), 1);
  d.wakes[0].state = "done";
  assert.equal(historyOffset(d, "main"), undefined);
});

test("batch summaries wait for open questions and survive other batches being retried", () => {
  const d = discussion("team", "main");
  const [first, second] = dispatch(d, members.slice(0, 2).map(({ id }) => ({ member: id, task: id })), members);
  const [third] = dispatch(d, [{ member: "c", task: "Check" }], members);
  first.state = second.state = "complete";
  third.state = "failed";
  d.questions.q = second.id;
  decide(d);
  assert.deepEqual(d.wakes[0].keys, [`2:${third.id}:failed:0`]);
  delete d.questions.q;
  decide(d);
  assert.deepEqual(d.wakes[0].keys, [`2:${third.id}:failed:0`, "1:summary"]);
  third.state = "working";
  decide(d);
  assert.deepEqual(d.wakes[0].keys, ["1:summary"]);
  d.wakes[0].state = "done";
  third.state = "complete";
  decide(d);
  assert.deepEqual(d.wakes.map(w => w.keys), [["1:summary"], ["2:summary"]]);
});

test("a repeated question is delivered once per target and a comment once per turn", () => {
  const { d, send } = setup();
  const ask = target => send("a", "ask", { target });
  const question = ask("b");
  assert.equal(ask("b").id, question.id);
  assert.notEqual(ask("c").id, question.id);
  assert.equal(send("a", "comment").id, send("a", "comment").id);
  assert.equal(d.posts.length, 3);
  assert.equal(d.queue.filter(q => q.question).length, 2);
});
