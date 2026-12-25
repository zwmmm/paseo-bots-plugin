import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import * as query from "@tanstack/react-query";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const { QueryClient, QueryClientProvider } = query;
const require = createRequire(import.meta.url);
const { createCollectionQuery } = await import(resolve(dirname(require.resolve("@getpaseo/plugin/client")), "query.js"));
let sidebarAgents = [];
let agentStatus = null;
let agentAttentionReason = null;
let focusedComposers = [];
let onAssistantChange;
let sidebarSettings;
let updateBot;
let openBotRequest;
let effects;
const opened = { kind: "agent", id: "agent", hostId: "host", key: '["host","agent"]' };
const pressHandlers = new Map();
const pressStyles = new Map();
const shortcutHandlers = new Map();
const requests = [];
const fixture = { id: "primary", name: "Ally", portrait: "riverStone", color: "#80B9E8", hostId: "host", hostLabel: "Host" };
const hostSummaries = [{ serverId: "host", label: "Host", status: "online" }];
const layouts = { compact: false, platform: "web" };
const theme = { colors: { foreground: "#282828", foregroundMuted: "#555", surface0: "#fff", surface1: "#eee",
  surface2: "#ddd", accent: "#A04933", accentForeground: "#fff" } };
const translator = (key) => key;
const element = (tag) => ({ children, accessibilityLabel, accessibilityState, "aria-selected": selected, "aria-checked": checked, testID }) => createElement(tag, {
  "aria-label": accessibilityLabel, "aria-selected": selected ?? accessibilityState?.selected, "aria-checked": checked, "data-testid": testID,
}, children);
const cache = new QueryClient();
cache.setQueryData(["assistants", "list"], { bots: [fixture] });
const stubs = {
  react: { ...require("react"), useEffect(effect, deps) { if (!focusedComposers.length || deps?.includes(focusedComposers[0])) effects?.push(effect); }, useState(initial) {
    const state = useState(initial);
    if (sidebarSettings && initial === null) return [sidebarSettings.value, (value) => { sidebarSettings.value = value; }];
    return state;
  } },
  "@tanstack/react-query": query,
  "@getpaseo/plugin/client": {
    usePaseo: () => ({}),
    defineTranslations: () => ({ message: translator }),
    useTranslation: () => ({ t: translator, locale: "en" }),
    useRpc: () => async (request) => {
      requests.push(request);
      if (request.op === "update" && updateBot) return updateBot(request);
      if (request.op === "open") {
        if (openBotRequest) return openBotRequest(request);
        const hostId = request.hostId ?? opened.hostId;
        return { agent: { ...opened, hostId, key: JSON.stringify([hostId, opened.id]) } };
      }
      return { bots: [fixture] };
    },
    useAgents: query => createCollectionQuery()(sidebarAgents, query),
    useAgent: (ref, select) => (typeof ref === "string" ? ref : ref.id) === opened.id && agentStatus ? select({
      status: agentStatus, attentionReason: agentAttentionReason, requiresAttention: agentAttentionReason !== null,
    }) : null,
    useComposers: () => focusedComposers,
    useHosts: () => hostSummaries,
    useActionHandler: (action, handler, { enabled }) => {
      if (enabled) shortcutHandlers.set(action, handler);
    },
    useSubscription: (_, __, listener) => {
      onAssistantChange = listener;
      return { status: "live" };
    },
  },
  "@getpaseo/plugin/client/ui": {
    Modal: Object.assign(({ title, children }) => createElement("section", { "aria-label": title }, children), {
      Content: element("div"),
    }),
    ScrollView: element("section"),
    Markdown: element("article"),
    SettingsCard: element("section"),
    SettingsSection: ({ title, children }) => createElement("section", { "aria-label": title }, children),
    SettingsRow: ({ label }) => createElement("span", {}, label),
    SettingsSwitch: ({ label, value }) => createElement("button", { "aria-label": label, "aria-checked": value }),
    TextInput: element("input"),
    Icon: () => null,
    useToast: () => ({ show() {}, error() {} }),
    // The host's kit calls useSidebarItemFrame, which throws in a sidebar view or screen.
    SidebarRow: () => { throw new Error("SidebarRow must render inside a sidebar item"); },
    SidebarSeparator: () => { throw new Error("SidebarSeparator must render inside a sidebar item"); },
  },
  "react-native": { Platform: { OS: "web" }, useWindowDimensions: () => ({ width: 1440, height: 960 }),
    View: element("div"), Text: element("span"), Image: element("img"), ActivityIndicator: element("span"), ScrollView: element("section"),
    Animated: { View: element("div"), Value: class { interpolate() { return "0deg"; } }, ValueXY: class {} },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Pressable: ({ onPress, ...props }) => {
    pressHandlers.set(props.accessibilityLabel, onPress);
    const style = typeof props.style === "function" ? props.style({pressed: false}) : props.style;
    pressStyles.set(props.accessibilityLabel, style);
    return element("button")({ ...props, children: typeof props.children === "function"
      ? props.children({ pressed: false, hovered: false, focused: false }) : props.children });
  } },
};
const sharedModules = new Map();
function loadModule(path, modules = sharedModules) {
  const file = [path, path + ".ts", path + ".tsx"].find((candidate) => ts.sys.fileExists(candidate));
  if (!file) throw new Error("Missing plugin source: " + path);
  if (file.endsWith(".json")) return JSON.parse(readFileSync(file, "utf8"));
  if (modules.has(file)) return modules.get(file).exports;
  const module = { exports: {} };
  modules.set(file, module);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: file,
  });
  const resolveImport = (name) => name.startsWith(".") ? loadModule(resolve(dirname(file), name), modules) : stubs[name] ?? require(name);
  new Function("require", "module", "exports", outputText)(resolveImport, module, module.exports);
  return module.exports;
}

test("registers the assistant list in the default sidebar", () => {
  const contribute = loadModule(resolve(import.meta.dirname, "../index.client")).default;
  const registered = [];
  const client = new Proxy({
    paseo: { hosts: { list: async () => ({ self: { serverId: "registration-test" }, hosts: [] }) } },
    subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
  }, {
    get: (target, name) => name === "addAction" || name === "addKeybinding" ? undefined : target[name] ?? ((contribution) => {
      if (name === "addTimelineRenderer") assert.match(contribution.kind, /^[a-z][a-z0-9-]*$/);
      registered.push([name, contribution.id ?? contribution.kind]);
    }),
  });
  contribute(client);
  assert.deepEqual(registered, [["addSidebarHeaderItem", "assistants"], ["addSettingsScreen", "approvals"],
    ["addScreen", "open-chat"], ["addTimelineRenderer", "bot-starter"], ["addTimelineRenderer", "team-row"], ["addTimelineRenderer", "bot-schedule-result"], ["addTimelineRenderer", "bot-mail-card"], ["addTimelineRenderer", "bot-connect-app"], ["addTimelineRenderer", "bot-minutes-meeting"],
    ["addTimelineRenderer", "bot-minutes-recap"],
    ["addTimelineRenderer", "bot-obsidian-review"], ["addTimelineRenderer", "bot-change-review"], ["addAttachmentSource", "bot-delegation"], ["addComposerItem", "bot-delegation"], ["addTimelineRenderer", "bot-delegation-started"], ["addTimelineTransformer", "bot-delegation-receipt"], ["addTimelineTransformer", "mail-connection-card"],
    ["addTimelineTransformer", "private-mcp-authentication"], ["addTimelineRenderer", "private-mcp-authentication"]]);
});

test("switching Web hosts retains one sidebar, routes actions to the active host and survives owner removal", async (t) => {
  const hosts = ["office", "home"].map(serverId => ({ serverId, label: serverId, status: "online" }));
  const location = { pathname: "/" };
  for (const [name, value] of Object.entries({ location, document: { querySelector: () => null } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  t.mock.method(stubs["@getpaseo/plugin/client"], "useHosts", () => hosts);
  t.mock.method(stubs.react, "useSyncExternalStore", (_, read) => read());
  const sidebars = new Map();
  const opened = [];
  const officeModules = new Map();
  const homeComposer = { agent: { metadata: { "personal-assistants.bot-id": "primary" } } };
  function install(id) {
    const contribute = loadModule(resolve(import.meta.dirname, "../index.client"), id === "office" ? officeModules : new Map()).default;
    return contribute(new Proxy({
      paseo: { hosts: { list: async () => ({ self: { serverId: id }, hosts }) } },
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
      composers: () => id === "home" ? [homeComposer] : [],
      addSidebarHeaderItem({ Component }) { sidebars.set(id, Component); return () => sidebars.delete(id); },
      openSettings(screen) { opened.push([id, screen]); },
    }, { get: (target, name) => target[name] ?? (() => () => {}) }));
  }
  const { connectAssistantHost } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const { cache: shared } = connectAssistantHost({});
  shared.setQueryData(["assistants", "list"], { bots: [
    { ...fixture, hostId: "office" }, { ...fixture, name: "June", hostId: "home" },
  ] });
  t.after(() => shared.clear());
  const removeOffice = install("office");
  const removeHome = install("home");
  t.after(() => { if (sidebars.has("office")) removeOffice(); if (sidebars.has("home")) removeHome(); });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...sidebars.keys()], ["office"]);
  const sidebar = sidebars.get("office");
  for (const id of ["office", "home", "office"]) {
    location.pathname = "/h/" + id + "/workspace/demo";
    const markup = renderToStaticMarkup(createElement(sidebar, {
      theme, layout: layouts, host: { id: "office", label: "office" }, currentScreen: null,
    }));
    assert.match(markup, /Ally.*June/);
    if (id === "home") assert.match(markup, /aria-label="June" aria-selected="true"/);
    pressHandlers.get("openPluginSettings")();
  }
  assert.deepEqual(opened, [["office", "approvals"], ["home", "approvals"], ["office", "approvals"]]);
  const { MailSettingsLink } = loadModule(resolve(import.meta.dirname, "../client/mail-settings"), officeModules);
  pressHandlers.clear();
  renderToStaticMarkup(createElement(MailSettingsLink, { theme, t: translator, hostId: "home" }));
  pressHandlers.get("mailOpenSettings")();
  assert.deepEqual(opened.at(-1), ["home", "approvals"]);
  removeOffice();
  assert.deepEqual([...sidebars.keys()], ["home"]);
  removeHome();
  assert.equal(sidebars.size, 0);
});

test("a new Team and its stop action use the focused installation even without a Team ID", async () => {
  const { SidebarClient } = loadModule(resolve(import.meta.dirname, "../client/sidebar-host"));
  const { useTeamCall } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const calls = [];
  const home = { rpc: async (contract, input) => { calls.push([contract.name, input]); return {}; } };
  let run;
  function Probe() {
    run = useTeamCall();
    return null;
  }
  renderToStaticMarkup(createElement(SidebarClient.Provider, { value: home }, createElement(Probe)));
  const profile = { name: "Garden", members: ["june", "sage"], instructions: "Plan the garden." };
  await run("home", { op: "save", profile });
  await run("home", { op: "stop", main: "garden-chat" });
  assert.deepEqual(calls, [
    ["teams", { op: "save", profile }], ["teams", { op: "stop", main: "garden-chat" }],
  ]);
});

test("registers and disposes native shortcut actions and editable bindings", () => {
  const contribute = loadModule(resolve(import.meta.dirname, "../index.client")).default;
  const actions = new Set();
  const bindings = new Map();
  const dispose = contribute(new Proxy({
    paseo: { hosts: { list: async () => ({ self: { serverId: "shortcut-test" }, hosts: [] }) } },
    subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
    addAction({ id, context, run }) {
      assert.equal(context, "global");
      assert.equal(run, undefined);
      actions.add(id);
      return () => actions.delete(id);
    },
    addKeybinding({ action, combo }) {
      assert.ok(actions.has(action));
      bindings.set(combo, action);
      return () => bindings.delete(combo);
    },
  }, { get: (target, name) => target[name] ?? (() => () => {}) }));
  assert.deepEqual([...bindings.keys()], ["Alt+K", "Alt+J", "Alt+B 1", "Alt+B 2", "Alt+B 3",
    "Alt+B 4", "Alt+B 5", "Alt+B 6", "Alt+B 7", "Alt+B 8", "Alt+B 9"]);
  assert.equal(new Set(bindings.values()).size, 11);
  dispose();
  assert.equal(bindings.size, 0);
  assert.equal(actions.size, 0);
});

function renderSidebar(options = {}, client = cache) {
  const { AssistantSidebar } = loadModule(resolve(import.meta.dirname, "../client/sidebar"));
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(AssistantSidebar, {
      theme, layout: layouts, host: { id: "host", label: "Host" }, currentScreen: null, openScreen() {}, ...options,
    }),
  ));
}

test("renders the Bot grid inline inside the default sidebar item", () => {
  assert.match(renderSidebar(), /Ally/);
});

test("a Team reply opens its own member session from the author control", async () => {
  const { TeamRow } = loadModule(resolve(import.meta.dirname, "../client/teams"));
  const sdk = stubs["@getpaseo/plugin/client"];
  const original = sdk.useRpc;
  const client = new QueryClient();
  const calls = [];
  const visits = [];
  const post = { id: "reply", author: fixture, agentId: "child-a", at: 100, text: "Reviewed.", role: "Review" };
  const quote = { id: "question", author: { ...fixture, name: "Research" }, agentId: "child-b", text: "Ready?" };
  client.setQueryData(["team-row", "host", "main", "reply"], { post, quote });
  sdk.useRpc = () => async input => {
    calls.push(input);
    return { main: input.target };
  };
  try {
    pressHandlers.clear();
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(TeamRow, { host: { id: "host" }, theme, agentId: "main", item: { data: { kind: "post", id: "reply" } },
        navigate: id => visits.push(id) })));
    assert.match(markup, /<button aria-label="Ally · teamDetails">.*<span>Ally<\/span>.*?<\/button>/);
    assert.match(markup, /Research.*Ready\?/);
    assert.equal(markup.split("Reviewed.").length, 2);
    await pressHandlers.get("Ally · teamDetails")();
    assert.deepEqual(calls, [{ op: "child", main: "main", id: "reply", target: "child-a" }]);
    assert.deepEqual(visits, ["child-a"]);
  } finally {
    sdk.useRpc = original;
    pressHandlers.clear();
    client.clear();
  }
});

test("a Team reply previews a multiline question on one line and keeps the full accessible quote", () => {
  const { TeamRow } = loadModule(resolve(import.meta.dirname, "../client/teams"));
  const client = new QueryClient();
  const post = { id: "reply", author: fixture, at: 100, text: "青竹926" };
  const quote = { id: "question", author: { ...fixture, name: "小保安" }, text: "小博士，\n请核对代号。" };
  client.setQueryData(["team-row", "host", "main", "reply"], { post, quote });
  try {
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(TeamRow, { host: { id: "host" }, theme, agentId: "main", item: { data: { kind: "post", id: "reply" } } })));
    assert.match(markup, /小保安[\s\S]*小博士， 请核对代号。.*<\/button>.*<article>青竹926<\/article>/);
    assert.ok(pressHandlers.has("小保安 · teamQuote · 小博士，\n请核对代号。"));
  } finally {
    pressHandlers.clear();
    client.clear();
  }
});

test("selecting a Team quote highlights the original and respects reduced motion", () => {
  const { TeamRow } = loadModule(resolve(import.meta.dirname, "../client/teams"));
  const client = new QueryClient();
  const post = { id: "reply", author: fixture, at: 100, text: "Reviewed." };
  const quote = { id: "question", author: { ...fixture, name: "Research" }, text: "Ready?" };
  client.setQueryData(["team-row", "host", "main", "reply"], { post, quote });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  const scrolls = [];
  const highlights = [];
  let reduced = false;
  try {
    pressHandlers.clear();
    renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(TeamRow, { host: { id: "host" }, theme, agentId: "main", item: { data: { kind: "post", id: "reply" } } })));
    Object.defineProperty(globalThis, "document", { configurable: true, value: {
      getElementById: id => id === "team-question" ? {
        ownerDocument: { defaultView: { matchMedia: () => ({ matches: reduced }) } },
        scrollIntoView: options => scrolls.push(options),
        animate: frames => highlights.push(frames),
      } : null,
    } });
    const selectQuote = pressHandlers.get("Research · teamQuote · Ready?");
    selectQuote();
    reduced = true;
    selectQuote();
    assert.deepEqual(scrolls, [{ block: "center", behavior: "smooth" }, { block: "center", behavior: "instant" }]);
    assert.equal(highlights.length, 2);
  } finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else delete globalThis.document;
    pressHandlers.clear();
    client.clear();
  }
});

test("a Team question keeps a single inline mention with its Markdown body", () => {
  const { TeamRow } = loadModule(resolve(import.meta.dirname, "../client/teams"));
  const client = new QueryClient();
  for (const text of ["Check **permissions**?", "@Research Check **permissions**?"]) {
    const post = { id: "ask", author: fixture, at: 100, text, target: { ...fixture, name: "Research" } };
    client.setQueryData(["team-row", "host", "main", "ask"], { post });
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(TeamRow, { host: { id: "host" }, theme, agentId: "main", item: { data: { kind: "post", id: "ask" } } })));
    assert.match(markup, /<article>[^<]*@Research[^<]*Check \*\*permissions\*\*\?<\/article>/);
    assert.equal(markup.split("@Research").length, 2);
  }
  client.clear();
});

test("a sidebar without a snapshot keeps loading after the first list request fails", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
  await assert.rejects(client.fetchQuery({ queryKey: ["assistants", "list"], queryFn: async () => {
    throw new Error("connection closed");
  } }), /connection closed/);
  const markup = renderSidebar({}, client);
  assert.match(markup, /aria-label="loading"/);
  assert.doesNotMatch(markup, /failed|retry/);
});

test("a background host failure leaves cached assistants visible without a list error", () => {
  const client = new QueryClient();
  client.setQueryData(["assistants", "list"], {
    bots: [{ ...fixture, offline: true }], failedHosts: [{ id: "host", label: "Host" }],
  });
  const markup = renderSidebar({}, client);
  assert.match(markup, /Ally/);
  assert.doesNotMatch(markup, /hostListFailed|retry|aria-label="loading"/);
});

test("switching the sidebar host keeps both rosters and archives and opens the owning Team chat", async () => {
  const { fetchAssistantList, connectAssistantHost } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const client = new QueryClient();
  const archivedAt = "2026-12-14T00:00:00.000Z";
  const home = { serverId: "home", label: "Home", status: "online" };
  const hosts = [...hostSummaries, home];
  const calls = new Map([
    ["host", async () => ({ bots: [fixture, { ...fixture, id: "old", name: "Atlas", archivedAt }] })],
    ["home", async () => ({ bots: [{ ...fixture, name: "June", hostId: "home" },
      { ...fixture, hostId: "home", id: "old", name: "Orion", archivedAt }] })],
  ]);
  const studio = { id: "shared", name: "Studio", members: ["primary", "old"] };
  client.setQueryData(["teams", "host"], { teams: [studio, { ...studio, id: "past", name: "Alumni", archivedAt }] });
  client.setQueryData(["teams", "home"], { teams: [{ ...studio, name: "Garden" }] });
  const owner = connectAssistantHost({
    paseo: { hosts: { list: async () => ({ self: { serverId: "host" } }) } },
    rpc: async (contract, input) => contract.name === "teams" && input.op === "open" && input.id === "shared"
      ? { main: "studio-chat" } : { error: "teamInvalid" },
  });
  const visits = [];
  try {
    for (const directory of [hosts, [...hosts].reverse()]) {
      const list = await fetchAssistantList(calls, directory);
      client.setQueryData(["assistants", "list"], list);
      pressHandlers.clear();
      const markup = renderSidebar({ host: { id: directory[0].serverId }, openScreen: event => visits.push(event.params) }, client);
      assert.match(markup, /June.*Ally.*Garden.*Studio/);
      assert.match(markup, /archivedBots \(3\)/);
      assert.doesNotMatch(markup, /Atlas|Orion|Alumni/);
    }
    pressHandlers.get("teamLabel")();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(visits, [{ agentId: "studio-chat", serverId: "host" }]);
    client.setQueryData(["teams", "host"], { teams: [] });
    const cleared = renderSidebar({ host: { id: "home" } }, client);
    assert.doesNotMatch(cleared, /Studio/);
    assert.match(cleared, /archivedBots \(2\)/);
  } finally {
    owner.disconnect();
    client.clear();
  }
});

test("a fresh device can see a linked host's offline Teams and archived Bots until the owner responds", async () => {
  const { fetchAssistantList } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const client = new QueryClient();
  const archivedAt = "2026-12-14T00:00:00.000Z";
  const peer = { hostId: "peer", offline: true };
  const studio = { ...peer, id: "studio", name: "Studio", members: ["primary"] };
  const cached = {
    registeredHostIds: ["host", "peer"], reachableHostIds: ["host"],
    bots: [fixture, { ...fixture, ...peer, name: "Atlas", archivedAt }],
    teamPreviews: [studio, { ...studio, id: "past", name: "Alumni", archivedAt }],
  };
  const key = ["assistants", "list"];
  const calls = new Map([["host", async () => cached]]);
  const offline = await fetchAssistantList(calls, hostSummaries);
  client.setQueryData(key, offline);
  const markup = renderSidebar({}, client);
  assert.match(markup, /Studio · offline/);
  assert.match(markup, /archivedBots \(2\)/);
  assert.doesNotMatch(markup, /Atlas|Alumni|Studio · settings/);
  calls.set("peer", async () => ({ bots: [] }));
  client.setQueryData(key, await fetchAssistantList(calls, hostSummaries, offline));
  client.setQueryData(["teams", "peer"], { teams: [] });
  assert.doesNotMatch(renderSidebar({}, client), /Studio|archivedBots/);
  client.clear();
});

test("opening a chat reuses a fresh sidebar list and still refreshes after a change", async () => {
  const { useAssistantList } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const client = new QueryClient();
  const queryKey = ["assistants", "list"];
  client.setQueryData(queryKey, { bots: [fixture] });
  function Chat() {
    const list = useAssistantList({ call: async () => ({ bots: [fixture] }) }, "host", hostSummaries);
    return list.isFetching ? "fetching" : list.data.bots[0].name;
  }
  const open = () => renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Chat)));
  assert.equal(open(), "Ally");
  await client.invalidateQueries({ queryKey });
  assert.equal(open(), "fetching");
  client.clear();
});

test("a fresh sidebar cache restores the last successful list from local storage", () => {
  const { connectAssistantHost } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const stored = new Map();
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  } });
  const { cache: firstSession, disconnect } = connectAssistantHost({});
  const key = ["assistants", "list"];
  try {
    firstSession.setQueryData(key, {
      bots: [{ ...fixture, primary: true, agentId: null, role: "Private instructions", running: true }],
      registeredHostIds: ["host"],
    });
    const markup = renderSidebar({}, new QueryClient());
    assert.match(markup, /aria-label="Ally"/);
    assert.doesNotMatch(markup, /aria-label="loading"|paseo-bot-status-running/);
    assert.doesNotMatch([...stored.values()].join(), /Private instructions/);
    assert.doesNotMatch(renderSidebar({ host: { id: "another-host", label: "Other" } }, new QueryClient()), /Ally/);

    const [listKey, saved] = [...stored][0];
    const incomplete = JSON.parse(saved);
    delete incomplete.bots[0].archivedAt;
    stored.set(listKey, JSON.stringify(incomplete));
    assert.doesNotMatch(renderSidebar({}, new QueryClient()), /aria-label="Ally"/);

    const archivedAt = "2026-12-14T00:00:00.000Z";
    const ally = { ...fixture, primary: true, agentId: null };
    const river = { ...ally, id: "458a22d5-d844-4572-a61d-3fd4b0b7728b", primary: false, name: "River" };
    const retired = { ...river, id: "558c20ac-b48d-44a7-9048-586408cc3b9e", name: "Retired", archivedAt };
    const studio = { id: "4958df5c-8696-4e3b-ad71-f56ef45d52fc", name: "Studio", version: 1,
      members: [ally.id, river.id], instructions: "Private rules", firstTask: "Private request" };
    const teamKey = ["teams", "host"];
    firstSession.setQueryData(teamKey, {
      teams: [studio, { ...studio, id: "91ca87cb-17af-4b46-b442-ddfc68c395f4", name: "PastTeam", archivedAt }],
      sessions: [{ team: studio.id, main: "Private chat", running: true, tasks: [], approvals: {} }],
    });
    firstSession.setQueryData(key, { bots: [ally, river, retired], registeredHostIds: ["host", "peer"] });
    const warm = renderSidebar({}, new QueryClient());
    assert.match(warm, /Studio/);
    assert.match(warm, /aria-label="teamLabel"/);
    assert.match(warm, /archivedBots \(2\)/);
    assert.doesNotMatch(warm, /Retired|PastTeam|paseo-bot-status-running/);
    assert.doesNotMatch([...stored.values()].join(), /Private/);
    const linked = renderSidebar({ host: { id: "peer", label: "Peer" } }, new QueryClient());
    assert.match(linked, /Studio · offline/);
    assert.match(linked, /archivedBots \(2\)/);
    firstSession.setQueryData(key, { bots: [], registeredHostIds: ["peer"] });
    assert.doesNotMatch(renderSidebar({ host: { id: "peer", label: "Peer" } }, new QueryClient()), /Studio/);
    firstSession.setQueryData(key, { bots: [ally, river, retired], registeredHostIds: ["host"] });
    firstSession.setQueryData(teamKey, { teams: [] });
    const cleared = renderSidebar({}, new QueryClient());
    assert.doesNotMatch(cleared, /Studio/);
    assert.match(cleared, /archivedBots \(1\)/);

    firstSession.setQueryData(key, { bots: [], registeredHostIds: ["host"] });
    const empty = renderSidebar({}, new QueryClient());
    assert.doesNotMatch(empty, /Ally|aria-label="loading"/);
  } finally {
    disconnect();
    firstSession.removeQueries({ queryKey: key });
    firstSession.removeQueries({ queryKey: ["teams", "host"] });
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  }
});

test("uses the selected Bot's host alias when two hosts share a machine name and Bot ID", () => {
  const key = ["assistants", "list"];
  sidebarSettings = { value: null };
  const remote = { ...fixture, name: "Remote Ally", portrait: "pudding", hostId: "remote" };
  const details = ["assistants", remote.id, "details", remote.hostId];
  hostSummaries.push({ serverId: "remote", label: "公司", status: "online" });
  try {
    cache.setQueryData(key, { bots: [fixture, remote] });
    cache.setQueryData(details, { bot: remote });
    renderSidebar({ layout: { compact: true, platform: "ios" } });
    pressHandlers.get("Remote Ally · settings")();
    const markup = renderSidebar();
    assert.match(markup, /aria-label="Remote Ally · 公司"/);
    assert.match(markup, /aria-label="pudding" aria-selected="true"/);
  } finally {
    sidebarSettings = undefined;
    hostSummaries.pop();
    cache.removeQueries({ queryKey: details });
    cache.setQueryData(key, { bots: [fixture] });
  }
});

test("shows running, then unread completion, then no badge after viewing", () => {
  const key = ["assistants", "list"];
  const bot = { ...fixture, agentId: opened.id, unread: { id: "turn", failed: false } };
  try {
    cache.setQueryData(key, { bots: [bot] });
    agentStatus = "running";
    assert.match(renderSidebar(), /paseo-bot-status-running/);
    assert.doesNotMatch(renderSidebar(), /paseo-bot-status-finished/);
    agentStatus = "idle";
    assert.match(renderSidebar(), /paseo-bot-status-finished/);
    cache.setQueryData(key, { bots: [{ ...bot, unread: undefined }] });
    assert.doesNotMatch(renderSidebar(), /paseo-bot-status-/);
  } finally {
    cache.setQueryData(key, { bots: [fixture] });
    agentStatus = null;
  }
});

test("running Bots look around unless motion is reduced or a review needs attention", () => {
  const key = ["assistants", "list"];
  const { Animated } = stubs["react-native"];
  const original = Animated.View;
  const matchMedia = globalThis.matchMedia;
  let gaze;
  Animated.View = (props) => {
    for (const transform of props.style?.transform ?? []) {
      if (transform.translateX) gaze = transform.translateX;
    }
    return original(props);
  };
  try {
    cache.setQueryData(key, { bots: [{ ...fixture, agentId: opened.id }] });
    agentStatus = "running";
    assert.match(renderSidebar(), /paseo-bot-status-running-ring/);
    assert.ok(gaze);
    gaze = undefined;
    renderSidebar({ reviewScopes: new Map([[opened.id, { draftIds: ["approval"] }]]) });
    assert.equal(gaze, undefined);
    globalThis.matchMedia = (query) => ({ matches: query === "(prefers-reduced-motion: reduce)" });
    assert.match(renderSidebar(), /paseo-bot-status-running-ring/);
    assert.equal(gaze, undefined);
  } finally {
    Animated.View = original;
    globalThis.matchMedia = matchMedia;
    agentStatus = null;
    cache.setQueryData(key, { bots: [fixture] });
  }
});

test("a mobile Bot with a review waiting shows the pending light until the last draft is resolved", () => {
  const key = ["assistants", "list"];
  try {
    cache.setQueryData(key, { bots: [{ ...fixture, agentId: opened.id }] });
    agentStatus = "running";
    const layout = { compact: true, platform: "ios" };
    const reviewScopes = new Map([[opened.id, { draftIds: ["draft-one"] }]]);
    const waiting = renderSidebar({ layout, reviewScopes });
    assert.match(waiting, /aria-label="botPendingReview"[^>]*data-testid="paseo-bot-status-pending"/);
    assert.doesNotMatch(waiting, /paseo-bot-status-running/);
    assert.match(renderSidebar({ layout, reviewScopes: new Map() }), /paseo-bot-status-running-ring/);
    agentAttentionReason = "permission";
    assert.match(renderSidebar({ layout }), /aria-label="botPendingReview"[^>]*data-testid="paseo-bot-status-pending"/);
  } finally {
    cache.setQueryData(key, { bots: [fixture] });
    agentStatus = null;
    agentAttentionReason = null;
  }
});

test("a Bot row requests native chat navigation by agent reference", async () => {
  const events = [];
  const previousRequests = requests.length;
  renderSidebar({ openScreen: (request) => events.push(request) });
  pressHandlers.get("Ally")();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests.slice(previousRequests), [{ op: "open", id: fixture.id, hostId: "host" }, { op: "list", knownHostIds: ["host"] }]);
  assert.deepEqual(events, [{ screenId: "open-chat", params: { agentId: "agent", serverId: "host" } }]);
});

test("opening a Bot prioritizes choices, unread results, running tabs and then tab order", async () => {
  const agent = (id, patch = {}) => ({
    id, hostId: "host", workspaceId: "w", status: "idle", createdAt: id, background: false,
    metadata: { "personal-assistants.bot-id": fixture.id }, labels: {}, attentionReason: null, requiresAttention: false,
    ref: { ...opened, id, key: JSON.stringify(["host", id]) }, ...patch,
  });
  const tabs = ["second", opened.id, "third"].map(agentId => ({ panelId: "paseo/agent", params: { agentId } }));
  const composerClient = { workspaceLayout: () => ({ get: () => ({ tabs }) }) };
  const running = { status: "running" };
  const permission = { requiresAttention: true, attentionReason: "permission" };
  const unread = { requiresAttention: true, attentionReason: "finished" };
  async function check(second, third, expected, extra = {}, hidden = [agent("hidden", permission)]) {
    sidebarAgents = [agent(opened.id), agent("second", second), agent("third", third),
      ...hidden, agent("worker", { ...permission, background: true })];
    const events = [];
    renderSidebar({ composerClient, openScreen: event => events.push(event.params.agentId), ...extra });
    pressHandlers.get("Ally")();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, [expected]);
  }
  try {
    await check({}, running, "third");
    await check(unread, running, "second");
    await check(unread, permission, "third");
    openBotRequest = () => ({ agent: opened, waitingAgentIds: ["third"] });
    await check(unread, running, "third");
    openBotRequest = undefined;
    await check(unread, running, "third", { reviewScopes: new Map([["third", { draftIds: ["pending"] }]]) });
    await check(running, running, "second");
    await check({}, {}, "second");
    await check(running, { ...permission, workspaceId: "other" }, "second");
    await check({}, { ...permission, background: true }, "second");
    sidebarAgents = [agent(opened.id), agent("second"), agent("third")];
    const focused = { agent: { metadata: { "personal-assistants.bot-id": fixture.id } } };
    focusedComposers = [focused];
    effects = [];
    renderSidebar({ composerClient: { ...composerClient, composers: ({ agentId }) => agentId === "third" ? [focused] : [] } });
    const cleanups = effects.map(effect => effect());
    effects = undefined;
    focusedComposers = [];
    for (const cleanup of cleanups) cleanup?.();
    await check(permission, {}, "third");
    await check(permission, { status: "closed" }, "second");
    tabs.splice(0, tabs.length, { panelId: "paseo/new_tab", params: {} }, { panelId: "paseo/files", params: {} });
    await check({}, running, "third", {}, []);
  } finally {
    effects = undefined;
    focusedComposers = [];
    sidebarAgents = [];
    openBotRequest = undefined;
  }
});

test("the sidebar restores the focused Bot tab when a detached conversation and a main chat coexist", async () => {
  const workspaceId = "studio";
  const main = { id: opened.id, ref: opened, hostId: "host", workspaceId, provider: "claude", status: "idle",
    background: false, labels: {}, metadata: { "personal-assistants.bot-id": fixture.id } };
  const detached = { ...main, id: "story", provider: "custom-provider", ref: { ...opened, id: "story", key: '["host","story"]' },
    metadata: { "personal-assistants.delegated-bot-id": fixture.id,
      "personal-assistants.delegation-task-id": "9fc95501-8d4a-42f7-a83b-1ab4aa330b81" } };
  const tabs = [main, detached].map(({ id }) => ({ id: "agent_" + id, panelId: "paseo/agent", params: { agentId: id } }));
  const layout = { tabs, focusedTabId: "agent_story" };
  const composerClient = { workspaceLayout: () => ({ get: () => layout }) };
  const events = [];
  async function select(expected) {
    renderSidebar({ composerClient, openScreen: event => events.push(event.params.agentId) });
    pressHandlers.get("Ally")();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events.splice(0), [expected]);
  }
  try {
    sidebarAgents = [main, detached];
    await select(detached.id);
    const focused = { agent: detached };
    focusedComposers = [focused];
    effects = [];
    renderSidebar({ composerClient: { ...composerClient, composers: ({ agentId }) => agentId === detached.id ? [focused] : [] } });
    for (const effect of effects) effect()?.();
    effects = undefined;
    focusedComposers = [];
    layout.focusedTabId = null;
    await select(detached.id);
    layout.focusedTabId = "agent_agent";
    await select(main.id);
    layout.focusedTabId = "agent_story";
    sidebarAgents = [main, { ...detached, metadata: { "personal-assistants.delegated-bot-id": fixture.id } }];
    await select(detached.id);
    sidebarAgents = [main, { ...detached, metadata: { ...detached.metadata, "personal-assistants.bot-id": "other" } }];
    await select(main.id);
    sidebarAgents = [main, { ...detached, labels: { "paseo.parent-agent-id": "source", "paseo.parent-server-id": "other" } }];
    await select(main.id);
    sidebarAgents = [main, { ...detached, status: "closed" }];
    await select(detached.id);
    sidebarAgents = [{ ...main, status: "closed" }, detached];
    await select(detached.id);
    sidebarAgents = [main, { ...detached, background: true }];
    await select(main.id);
    sidebarAgents = [main, { ...detached, metadata: { ...detached.metadata, "personal-assistants.delegated-bot-id": "other" } }];
    await select(main.id);
    sidebarAgents = [main];
    await select(main.id);
  } finally {
    effects = undefined;
    focusedComposers = [];
    sidebarAgents = [];
  }
});

test("sidebar focus follows a workspace route commit after the destination chat is already focused", () => {
  const { readFocusedAgentKey, subscribeToAgentFocus } = loadModule(resolve(import.meta.dirname, "../client/bot-shortcuts"));
  const location = { pathname: "/h/host/workspace/source" };
  const navigation = new EventTarget();
  const document = new EventTarget();
  document.defaultView = { navigation };
  const pane = (agentId) => ({
    querySelectorAll: () => [{ getAttribute: () => "workspace-tab-agent_" + agentId }],
  });
  const source = pane("old-agent");
  const destination = pane("new-agent");
  const workspaces = new Map([
    ['[data-testid="workspace-deck-entry-host:source"]', source],
    ['[data-testid="workspace-deck-entry-remote:destination"]', destination],
  ]);
  for (const workspace of workspaces.values()) workspace.contains = (element) => element === workspace;
  document.querySelector = (selector) => workspaces.get(selector);
  document.activeElement = { closest: () => source };
  const globals = { location, document };
  const previous = Object.fromEntries(Object.keys(globals).map((name) => [
    name, Object.getOwnPropertyDescriptor(globalThis, name),
  ]));
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  const focusedKeys = [];
  const unsubscribe = subscribeToAgentFocus(() => focusedKeys.push(readFocusedAgentKey()));
  try {
    document.activeElement = { closest: () => destination };
    document.dispatchEvent(new Event("focusin"));
    assert.deepEqual(focusedKeys, ['["host","old-agent"]']);

    location.pathname = "/h/remote/workspace/destination";
    navigation.dispatchEvent(new Event("currententrychange"));
    assert.deepEqual(focusedKeys, ['["host","old-agent"]', '["remote","new-agent"]']);

    destination.querySelectorAll = () => [];
    const client = { workspaceLayout: () => ({ get: () => ({
      focusedTabId: "tab", tabs: [{ id: "tab", panelId: "paseo/agent", params: { agentId: "compact" } }],
    }) }) };
    assert.equal(readFocusedAgentKey(client, "host"), undefined);
    assert.equal(readFocusedAgentKey(client, "remote"), '["remote","compact"]');

    location.pathname = "/h/remote/open-project";
    navigation.dispatchEvent(new Event("currententrychange"));
    assert.equal(focusedKeys.at(-1), undefined);

    unsubscribe();
    location.pathname = "/h/host/workspace/source";
    navigation.dispatchEvent(new Event("currententrychange"));
    assert.equal(focusedKeys.at(-1), undefined);
  } finally {
    unsubscribe();
    for (const name of Object.keys(globals)) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else delete globalThis[name];
    }
  }
});

test("a failed shortcut leaves the focused Bot selected and supersedes an earlier pending open", async () => {
  await loadModule(resolve(import.meta.dirname, "../client/data")).sidebarOrder.load();
  const key = ["assistants", "list"];
  const previous = cache.getQueryData(key);
  const bots = [
    { ...fixture, agentId: "current-agent" },
    { ...fixture, id: "slow", name: "Slow Bot" },
    { ...fixture, id: "unavailable", name: "Unavailable Bot" },
  ];
  const navigation = [];
  const props = { shortcutsEnabled: true, openScreen: (request) => navigation.push(request) };
  let finishOpen;
  try {
    cache.setQueryData(key, { bots });
    focusedComposers = [{ agent: { metadata: { "personal-assistants.bot-id": fixture.id } } }];
    openBotRequest = ({ id }) => id === "slow"
      ? new Promise((resolve) => { finishOpen = resolve; })
      : Promise.reject(new Error("Connection closed"));
    renderSidebar(props);
    shortcutHandlers.get("bot.position.2")();
    shortcutHandlers.get("bot.position.3")();
    finishOpen({ agent: opened });
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(navigation, []);
    assert.match(renderSidebar(props), /aria-label="Ally" aria-selected="true"/);
  } finally {
    openBotRequest = undefined;
    focusedComposers = [];
    shortcutHandlers.clear();
    cache.setQueryData(key, previous);
  }
});

test("Bot shortcuts use sidebar positions, the focused host, and the row's open path", async () => {
  await loadModule(resolve(import.meta.dirname, "../client/data")).sidebarOrder.load();
  const key = ["assistants", "list"];
  const remote = { ...fixture, name: "Remote Ally", hostId: "remote" };
  const disconnected = { ...fixture, id: "disconnected", name: "Disconnected", hostId: "disconnected" };
  const cached = { ...fixture, id: "cached", name: "Cached", offline: true };
  const calls = [];
  hostSummaries.push({ serverId: "remote", label: "Remote", status: "online" },
    { serverId: "disconnected", label: "Disconnected", status: "offline" });
  async function press(action) {
    shortcutHandlers.clear();
    renderSidebar({ shortcutsEnabled: true, openScreen: (input) => calls.push(input) });
    const before = requests.length;
    const handler = shortcutHandlers.get(action);
    assert.ok(handler, action);
    handler({ action });
    await new Promise((resolve) => setImmediate(resolve));
    return requests.slice(before).filter(({ op }) => op === "open").map(({ hostId, id }) => [hostId, id]);
  }
  try {
    cache.setQueryData(key, { bots: [fixture, disconnected, cached, remote].map((bot) => ({ ...bot, agentId: opened.id })) });
    assert.deepEqual(await press("bot.previous"), [["remote", "primary"]]);
    assert.deepEqual(await press("bot.next"), [["host", "primary"]]);
    focusedComposers = [{ agent: { metadata: {
      "personal-assistants.bot-id": fixture.id, "personal-assistants.bot-host-id": "host",
    } } }];
    assert.deepEqual(await press("bot.next"), [["remote", "primary"]]);
    focusedComposers[0].agent.metadata["personal-assistants.bot-host-id"] = "remote";
    assert.deepEqual(await press("bot.next"), [["host", "primary"]]);
    assert.deepEqual(await press("bot.previous"), [["host", "primary"]]);
    assert.deepEqual(await press("bot.position.2"), []);
    assert.deepEqual(await press("bot.position.3"), []);
    assert.deepEqual(await press("bot.position.9"), []);
    assert.deepEqual(await press("bot.position.4"), [["remote", "primary"]]);
    assert.equal(calls.length, 6);
    assert.deepEqual(calls.at(-1), { screenId: "open-chat", params: { agentId: "agent", serverId: "remote" } });
    cache.setQueryData(key, { bots: [{ ...remote, agentId: opened.id }] });
    shortcutHandlers.clear();
    renderSidebar({ shortcutsEnabled: true });
    assert.equal(shortcutHandlers.has("bot.next"), false);
    assert.equal(shortcutHandlers.has("bot.previous"), false);
    assert.equal(shortcutHandlers.has("bot.position.1"), true);
    shortcutHandlers.clear();
    sidebarSettings = { value: { title: "Settings" } };
    renderSidebar({ shortcutsEnabled: true });
    assert.equal(shortcutHandlers.size, 0);
    sidebarSettings = undefined;
    cache.setQueryData(key, { bots: [cached, disconnected] });
    renderSidebar({ shortcutsEnabled: true });
    assert.equal(shortcutHandlers.size, 0);
  } finally {
    sidebarSettings = undefined;
    focusedComposers = [];
    hostSummaries.splice(-2);
    shortcutHandlers.clear();
    cache.setQueryData(key, { bots: [fixture] });
  }
});


test("a weekly task shows its selected days and saves its timezone without converting a legacy task", async () => {
  const { Collection } = loadModule(resolve(import.meta.dirname, "../client/collection"));
  const task = { id: "weekly", prompt: "List items", cron: "0 9 * * 1,5", timezone: "Asia/Shanghai", status: "active" };
  const changes = [];
  sidebarSettings = { value: task };
  try {
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: cache }, createElement(Collection, {
      theme, id: fixture.id, tab: "tasks", locale: "en-US", details: {},
      data: { t: translator, change: async (input) => { changes.push(input.change); return {}; }, setError() {} },
    })));
    assert.match(markup, /scheduleContentGroup.*scheduleTimingGroup.*repeatWeekly.*aria-label="time".*weekday/);
    assert.deepEqual([...markup.matchAll(/aria-checked="true"><span>([^<]+)/g)].map((match) => match[1]), ["Mon", "Fri"]);
    assert.match(markup, /reviewTimezone.*Asia\/Shanghai.*eventExecutionGroup.*scheduleIndependent.*aria-label="save"/);
    pressHandlers.get("save")();
    await Promise.resolve();
    assert.equal(sidebarSettings.value, null);
    assert.deepEqual(changes, [{ action: "save", id: task.id, prompt: task.prompt, name: undefined,
      cron: task.cron, timezone: task.timezone, agent: undefined }]);
  } finally {
    sidebarSettings = undefined;
  }
});

test("wide desktop reveals settings on interaction and compact or touch clients keep settings visible", () => {
  const settings = "Ally · settings";
  renderSidebar();
  assert.equal(pressStyles.get(settings).opacity, 0);
  assert.equal(typeof pressHandlers.get("teamAdd"), "function");
  try {
    focusedComposers = [{ agent: { metadata: { "personal-assistants.bot-id": fixture.id } } }];
    renderSidebar();
    assert.equal(pressStyles.get(settings).opacity, 0);
  } finally {
    focusedComposers = [];
  }
  renderSidebar({ layout: { compact: true, platform: "web" } });
  assert.equal(pressStyles.get(settings).opacity, 1);
  for (const platform of ["ios", "android"]) {
    renderSidebar({ layout: { compact: true, platform } });
    assert.equal(pressStyles.get(settings).opacity, 1);
  }
  const previousMatchMedia = globalThis.matchMedia;
  try {
    globalThis.matchMedia = (query) => ({ matches: query === "(hover: none) and (pointer: coarse)" });
    renderSidebar();
    assert.equal(pressStyles.get(settings).opacity, 1);
  } finally {
    if (previousMatchMedia) globalThis.matchMedia = previousMatchMedia;
    else delete globalThis.matchMedia;
  }
});

test("the grid renders every Bot without expansion controls", () => {
  const key = ["assistants", "list"];
  const extra = Array.from({ length: 11 }, (_, index) => ({
    ...fixture, id: "bot-" + index, name: "Bot " + (index + 2),
  }));
  try {
    cache.setQueryData(key, { bots: [fixture, ...extra] });
    const markup = renderSidebar();
    assert.match(markup, /aria-label="Ally"/);
    for (const bot of extra) assert.ok(markup.includes(`aria-label="${bot.name}"`), bot.name);
    assert.doesNotMatch(markup, /aria-label="(?:expandBots|collapseBots)"/);
  } finally {
    cache.setQueryData(key, { bots: [fixture] });
  }
});

test("archived Bots leave the grid and shortcuts and wait behind the header icon", async () => {
  await loadModule(resolve(import.meta.dirname, "../client/data")).sidebarOrder.load();
  const key = ["assistants", "list"];
  const archived = { ...fixture, id: "event", name: "Event", archivedAt: "2026-12-14T00:00:00.000Z" };
  const next = { ...fixture, id: "next", name: "Next" };
  const calls = [];
  try {
    cache.setQueryData(key, { bots: [fixture, archived, next] });
    shortcutHandlers.clear();
    const markup = renderSidebar({ shortcutsEnabled: true, openScreen: (input) => calls.push(input) });
    assert.match(markup, /aria-label="archivedBots \(1\)"/);
    assert.ok(markup.indexOf("archivedBots (1)") < markup.indexOf('aria-label="teamAdd"'));
    assert.doesNotMatch(markup, /aria-label="Event/);
    assert.doesNotMatch(markup, /data-testid="paseo-bots-archived-unread"/);
    const before = requests.length;
    shortcutHandlers.get("bot.position.2")({ action: "bot.position.2" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(requests.slice(before).filter(({ op }) => op === "open").map(({ id }) => id), ["next"]);

    cache.setQueryData(key, { bots: [fixture, { ...archived, unread: { id: "result", failed: false } }] });
    assert.match(renderSidebar(), /data-testid="paseo-bots-archived-unread"/);
    cache.setQueryData(key, { bots: [fixture] });
    assert.doesNotMatch(renderSidebar(), /archivedBots/);
  } finally {
    shortcutHandlers.clear();
    cache.setQueryData(key, { bots: [fixture] });
  }
});

test("a client that first sees a Bot archived still keeps its slot for restoring", async () => {
  const { sidebarOrder } = loadModule(resolve(import.meta.dirname, "../client/data"));
  await sidebarOrder.load();
  const key = ["assistants", "list"];
  const { remember } = sidebarOrder;
  const saved = [];
  sidebarOrder.remember = async (keys) => { saved.push(keys.map((value) => JSON.parse(value)[1])); };
  effects = [];
  try {
    cache.setQueryData(key, { bots: [{ ...fixture, id: "event", archivedAt: "2026-12-14T00:00:00.000Z" }, { ...fixture, id: "next" }] });
    renderSidebar();
    for (const effect of effects) if (String(effect).includes("remember")) effect();
    assert.deepEqual(saved, [["event", "next"]]);
  } finally {
    effects = undefined;
    sidebarOrder.remember = remember;
    cache.setQueryData(key, { bots: [fixture] });
  }
});

test("archiving and restoring update the list before the refresh finishes", async () => {
  const { useAssistantData } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const key = ["assistants", "list"];
  const client = new QueryClient();
  client.setQueryData(key, { bots: [fixture, { ...fixture, hostId: "remote" }] });
  client.invalidateQueries = () => new Promise(() => {});
  let change;
  function Probe() {
    ({ change } = useAssistantData());
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
  const archivedHosts = () => client.getQueryData(key).bots.filter(({ archivedAt }) => archivedAt).map(({ hostId }) => hostId);
  await change({ op: "archive", id: fixture.id, hostId: "host" });
  assert.deepEqual(archivedHosts(), ["host"]);
  await change({ op: "restore", id: fixture.id, hostId: "host" });
  assert.deepEqual(archivedHosts(), []);
});

test("a focused remote assistant selects only its own row when host-local IDs match", () => {
  const key = ["assistants", "list"];
  cache.setQueryData(key, { bots: [fixture, { ...fixture, hostId: "remote", name: "Remote Ally" }] });
  try {
    focusedComposers = [{ agent: { metadata: {
      "personal-assistants.bot-id": "primary", "personal-assistants.bot-host-id": "remote",
    } } }];
    const markup = renderSidebar();
    assert.match(markup, /aria-label="Remote Ally" aria-selected="true"/);
    assert.match(markup, /aria-label="Ally" aria-selected="false"/);
  } finally {
    focusedComposers = [];
    cache.setQueryData(key, { bots: [fixture] });
  }
});

test("settings expose eight avatar presets and highlight the selected one", () => {
  const { AssistantSettings } = loadModule(resolve(import.meta.dirname, "../client/settings"));
  const { profile } = loadModule(resolve(import.meta.dirname, "../shared/bots"));
  const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: cache },
    createElement(AssistantSettings, { theme, onClose() {}, hosts: hostSummaries, currentHostId: "host", currentHostLabel: "Host" }),
  ));
  for (const portrait of ["bean", "square", "cushion", "bun", "diamond", "arch", "riverStone", "pudding"]) {
    assert.ok(markup.includes(`aria-label="${portrait}"`), portrait);
    assert.equal(profile.parse({ name: "Ally", portrait }).portrait, portrait);
  }
  for (const portrait of ["capsule", "sprout", "pebble"]) {
    assert.ok(!markup.includes(`aria-label="${portrait}"`), portrait);
  }
  assert.equal(pressStyles.get("bean").borderColor, theme.colors.accent);
  assert.equal(pressStyles.get("square").borderColor, "transparent");
});

test("settings distinguish an offline host from a missing Bot and offer retry", async () => {
  const { AssistantSettings } = loadModule(resolve(import.meta.dirname, "../client/settings"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  const queryKey = ["assistants", fixture.id, "details", "remote"];
  const render = (status) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AssistantSettings, {
    theme, id: fixture.id, hostId: "remote", currentHostId: "host", currentHostLabel: "Host",
    hosts: [{ serverId: "remote", label: "Remote", status }], live: false, onClose() {},
  })));
  await assert.rejects(client.fetchQuery({ queryKey, queryFn: async () => { throw new Error("connection closed"); } }));
  assert.match(render("offline"), /hostUnavailable.*aria-label="retry"/);
  await assert.rejects(client.fetchQuery({ queryKey, queryFn: async () => { throw new Error("ASSISTANT_NOT_FOUND"); } }));
  assert.match(render("online"), /stale.*aria-label="retry"/);
});

test("General shows the host scope before approvals, keeps memory separate and counts legacy context", () => {
  const { BotPluginSettings } = loadModule(resolve(import.meta.dirname, "../client/approval-settings"));
  const sdk = stubs["@getpaseo/plugin/client"];
  let memoryExtractorModel;
  sdk.useSettings = ({ id }) => ({ status: "ready", values: id === "approvals"
    ? { approveSkillChanges: false, approveTaskChanges: true, approveMcpChanges: true, autoExtractMemories: false, memoryExtractorModel }
    : { instructions: "Notes" } });
  try {
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: cache },
      createElement(BotPluginSettings, { theme, layout: layouts, host: { id: "host" } })));
    assert.match(markup, /5 \/ 4000/);
    assert.match(markup, /memoryExtractorModel.*hostDefault/);
    memoryExtractorModel = { profileId: "work" };
    const profiles = new QueryClient();
    profiles.setQueryData(["bot-agent-providers", "host", undefined], {
      availableProviders: ["future"], profiles: [{ id: "work", name: "Work", provider: "future", model: "org/model" }],
    });
    const withProfiles = renderToStaticMarkup(createElement(QueryClientProvider, { client: profiles },
      createElement(BotPluginSettings, { theme, layout: layouts, host: { id: "host" } })));
    assert.match(withProfiles, /memoryExtractorModel.*Work/);
    assert.match(markup, /approvalScope.*approveTaskChanges.*approveMcpChanges.*aria-label="memory".*autoExtractMemories" aria-checked="false"/);
    assert.doesNotMatch(markup, /approveSkillChanges|reviewConfirmed/);
  } finally {
    delete sdk.useSettings;
  }
});

test("queued model changes survive settings reload without overwriting concurrent edits", () => {
  const { queuedSettingsPatch } = loadModule(resolve(import.meta.dirname, "../client/approval-settings"));
  const pending = { memoryExtractorModel: { provider: "future", model: "large" } };
  const changes = { memoryExtractorModel: { profileId: "work" } };
  const latest = { memoryExtractorModel: { model: "large", provider: "future" } };
  assert.deepEqual(queuedSettingsPatch(latest, pending, changes), changes);
  assert.deepEqual(queuedSettingsPatch({ memoryExtractorModel: null }, pending, changes), {});
});

test("profile saves complete while their queries are still refreshing", async () => {
  const { useAssistantData } = loadModule(resolve(import.meta.dirname, "../client/data"));
  for (const input of [
    { op: "create", profile: { name: "New Bot" } },
    { op: "update", id: fixture.id, profile: { name: "Updated Bot" } },
  ]) {
    const client = new QueryClient();
    const refresh = Promise.withResolvers();
    const started = Promise.withResolvers();
    client.invalidateQueries = () => {
      started.resolve();
      return refresh.promise;
    };
    let change;
    function Probe() {
      ({ change } = useAssistantData());
      return null;
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
    const saved = change(input);
    try {
      await started.promise;
      const result = await Promise.race([saved, new Promise((resolve) => setImmediate(resolve, "refresh still pending"))]);
      assert.deepEqual(result, { bots: [fixture] }, input.op);
    } finally {
      refresh.resolve();
      await saved;
    }
  }
});

test("the sidebar previews a pending Bot edit and keeps only confirmed changes", async () => {
  const { useAssistantData } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const client = new QueryClient();
  const key = ["assistants", "list"];
  const peer = { ...fixture, hostId: "remote", name: "Remote Ally" };
  client.setQueryData(key, { bots: [fixture, peer] });
  let change;
  function Probe() {
    ({ change } = useAssistantData(true));
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
  for (const result of [{ error: "ASSISTANT_BUSY" }, { bot: { ...fixture, name: "Saved Bot" } }]) {
    const request = Promise.withResolvers();
    const started = Promise.withResolvers();
    updateBot = () => {
      started.resolve();
      return request.promise;
    };
    const saved = change({ op: "update", id: fixture.id, hostId: fixture.hostId, profile: { name: "Draft Bot" } });
    try {
      await started.promise;
      client.setQueryData(key, { bots: [fixture, peer] });
      const pending = renderSidebar({}, client);
      assert.match(pending, /aria-label="Draft Bot"/);
      assert.match(pending, /aria-label="Remote Ally"/);
      assert.equal(client.getQueryData(key).bots[0].name, "Ally");
      request.resolve(result);
      await saved;
      const settled = renderSidebar({}, client);
      assert.doesNotMatch(settled, /aria-label="Draft Bot"/);
      assert.ok(settled.includes(`aria-label="${result.bot?.name ?? "Ally"}"`));
    } finally {
      request.resolve(result);
      await saved;
      updateBot = undefined;
    }
  }
});


test("the sidebar selects the bot whose native chat is focused", () => {
  const key = ["assistants", "list"];
  const second = { ...fixture, id: "second", name: "Launch Desk", agentId: "launch-agent" };
  cache.setQueryData(key, { bots: [{ ...fixture, agentId: "main-agent" }, second] });
  try {
    focusedComposers = [{ agent: { metadata: { "personal-assistants.bot-id": fixture.id } } }];
    assert.match(renderSidebar(), /aria-label="Ally" aria-selected="true"/);

    focusedComposers = [{ agent: { metadata: { "personal-assistants.bot-id": second.id } } }];
    const otherBot = renderSidebar();
    assert.match(otherBot, /aria-label="Launch Desk" aria-selected="true"/);
    assert.match(otherBot, /aria-label="Ally" aria-selected="false"/);

    focusedComposers = [{ agent: { metadata: {} } }];
    assert.doesNotMatch(renderSidebar(), /aria-selected="true"/);

    const tabWaiting = { ...fixture, agentId: "main-agent", waiting: true };
    cache.setQueryData(key, { bots: [tabWaiting, second] });
    assert.match(renderSidebar(), /aria-label="botPendingReview"[^>]*data-testid="paseo-bot-status-pending"/);

    cache.setQueryData(key, { bots: [{ ...fixture, agentId: "main-agent" }, second] });
    const tabReviewScopes = new Map([["new-tab-agent", { botId: fixture.id, draftIds: ["draft-tab"] }]]);
    assert.match(renderSidebar({ reviewScopes: tabReviewScopes }), /aria-label="botPendingReview"[^>]*data-testid="paseo-bot-status-pending"/);
  } finally {
    focusedComposers = [];
    cache.setQueryData(key, { bots: [fixture] });
  }
});

test("a Bot archived on another host leaves the grid without waiting for the polling interval", async () => {
  const { connectAssistantHost, useAssistantChanges } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const listeners = new Set();
  let bot = { ...fixture, hostId: "peer", name: "Atlas" };
  hostSummaries.push({ serverId: "peer", label: "Peer", status: "online" });
  const peer = connectAssistantHost({
    paseo: { hosts: { list: async () => ({ self: { serverId: "peer" } }) } },
    rpc: async () => ({ bots: [bot] }),
    subscribe(contract, _, notify) {
      if (contract.name === "assistant-changes") listeners.add(notify);
      return Object.assign(() => listeners.delete(notify), { ready: Promise.resolve() });
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  const key = ["assistants", "list"];
  const client = new QueryClient();
  const observer = new query.QueryObserver(client, { queryKey: key, queryFn: async () => ({ bots: [fixture, bot] }) });
  const stop = observer.subscribe(() => {});
  const cleanup = [];
  function Probe() {
    useAssistantChanges("host", ["host", "peer"]);
    return null;
  }
  try {
    await observer.refetch();
    effects = [];
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
    for (const effect of effects) cleanup.push(effect());
    effects = undefined;
    assert.match(renderSidebar({}, client), /Atlas/);
    const tasks = ["assistants", fixture.id, "tasks", "peer"];
    client.setQueryData(tasks, []);
    for (const notify of listeners) notify({ changed: true, target: { id: fixture.id, area: "tasks", hostId: "peer" } });
    assert.equal(client.getQueryState(tasks).isInvalidated, true);
    bot = { ...bot, archivedAt: "2026-12-14T00:00:00.000Z" };
    for (const notify of listeners) notify({ changed: true, target: "list" });
    await new Promise(resolve => setImmediate(resolve));
    const updated = renderSidebar({}, client);
    assert.doesNotMatch(updated, /Atlas/);
    assert.match(updated, /Ally/);
    assert.match(updated, /archivedBots \(1\)/);
  } finally {
    effects = undefined;
    for (const dispose of cleanup) dispose?.();
    stop();
    peer.disconnect();
    hostSummaries.pop();
    client.clear();
  }
});

test("a task event refreshes only the tasks of the changed bot", () => {
  const list = ["assistants", "list"];
  const tasks = ["assistants", fixture.id, "tasks"];
  const otherTasks = ["assistants", "other", "tasks"];
  const details = ["assistants", fixture.id, "details"];
  for (const key of [tasks, otherTasks, details]) cache.setQueryData(key, {});
  try {
    renderSidebar();
    onAssistantChange({ changed: true, target: { id: fixture.id, area: "tasks" } });
    assert.equal(cache.getQueryState(tasks).isInvalidated, true);
    for (const key of [list, otherTasks, details]) assert.equal(cache.getQueryState(key).isInvalidated, false);
  } finally {
    for (const key of [tasks, otherTasks, details]) cache.removeQueries({ queryKey: key });
    cache.setQueryData(list, { bots: [fixture] });
  }
});

test("combines host snapshots consistently when the contribution switches hosts", async () => {
  const { fetchAssistantList } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const home = { ...fixture, name: "Home Ally", hostId: "home" };
  const office = { bots: [fixture, home], reachableHostIds: ["host", "home"], registeredHostIds: ["host", "home"] };
  const homeOnly = { bots: [home], reachableHostIds: ["home"], registeredHostIds: ["home"] };
  const configuredHosts = [...hostSummaries, { serverId: "home", label: "Home", status: "online" }];
  const calls = new Map([["host", async () => office], ["home", async () => homeOnly]]);
  const officeResult = await fetchAssistantList(calls, configuredHosts);
  const homeResult = await fetchAssistantList(new Map([...calls].reverse()), configuredHosts, officeResult);
  assert.deepEqual(homeResult, officeResult);
  assert.deepEqual(homeResult.bots.map(({ name }) => name), ["Home Ally", "Ally"]);

  // The owner's empty list is authoritative even if a peer still has its cached row.
  calls.set("home", async () => ({ ...homeOnly, bots: [] }));
  assert.deepEqual((await fetchAssistantList(calls, configuredHosts, homeResult)).bots.map(({ name }) => name), ["Ally"]);

  calls.set("host", async () => { throw new Error("connection closed"); });
  const partial = await fetchAssistantList(calls, configuredHosts, officeResult);
  assert.deepEqual(partial.bots.map(({ name, offline }) => [name, offline]), [["Ally", true]]);
  assert.deepEqual(partial.failedHosts, [{ id: "host", label: hostSummaries[0].label }]);
});

test("an online host without Paseo Bots is not reported as failed by the client", async () => {
  const { fetchAssistantList } = loadModule(resolve(import.meta.dirname, "../client/data"));
  const hosts = [...hostSummaries, { serverId: "no-bots", label: "No Bots", status: "online" }];
  const calls = new Map([["host", async () => ({
    bots: [fixture], registeredHostIds: ["host", "no-bots"], reachableHostIds: ["host"], failedHosts: [],
  })]]);
  const result = await fetchAssistantList(calls, hosts);
  assert.deepEqual(result.registeredHostIds, ["host", "no-bots"]);
  assert.deepEqual(result.reachableHostIds, ["host"]);
  assert.deepEqual(result.failedHosts, []);
});

test("mailbox list shows connection faults and resumes the sync summary once ready", () => {
  const { MailManagement } = loadModule(resolve(import.meta.dirname, "../client/mail-settings"));
  const client = new QueryClient();
  const box = { id: "work", alias: "Work", address: "work@example.invalid",
    provider: "custom", status: "reconnecting", send: false, folders: [], activity: "idle", syncedAt: 1770000000000 };
  function render(status, alias = box.alias) {
    client.setQueryData(["assistants", "", "mail-settings", "host"], { connections: [{ ...box, status, alias }] });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MailManagement, {
      theme, id: "", hostId: "host", data: { t: translator, call: async () => ({}), label: () => "error" },
    })));
  }
  for (const status of ["reconnecting", "reauthorize"]) {
    const markup = render(status);
    assert.match(markup, status === "reconnecting" ? /mailReconnecting/ : /mailReauthorize/);
    assert.doesNotMatch(markup, /mailListening|mailPolling/);
  }
  const listening = render("ready");
  assert.match(listening, /mailListening/);
  assert.doesNotMatch(listening, /mailConnected|mailCustom/);
  assert.equal((render("ready", "").match(/>work@example.invalid</g) ?? []).length, 1);
});

test("mail review renders an editable suggestion and hides confirmation on an invalidated draft", () => {
  const { MailCard } = loadModule(resolve(import.meta.dirname, "../client/mail-card"));
  const client = new QueryClient();
  function render(status) {
    client.setQueryData(["mail-card", "primary", "host", "agent", "draft"], {
      delivery: { status, subject: "Fixture report", bodyText: "Synthetic content", revision: "version",
        attachments: [{ name: "发票.pdf", size: 376832, source: "mail" }, { name: "table.xlsx", size: 0, source: "workspace" }],
        recipients: ["team@example.invalid"], suggestedSenderId: "billing",
        errorCode: status === "invalidated" ? "MAIL_DEFAULT_CHANGED" : undefined },
      senders: [{ id: "billing", alias: "Billing", address: "billing@example.invalid" }],
    });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MailCard, {
      layout: layouts, theme, host: { id: "host" }, agentId: "agent", item: { data: { id: "draft", botId: "primary", kind: "send" } },
    })));
  }
  const pending = render("awaiting_confirmation");
  assert.match(pending, /发票.pdf/);
  assert.match(pending, /368 KB/);
  assert.match(pending, /table.xlsx/);
  assert.match(pending, /0 B/);
  assert.match(pending, /Billing · billing@example.invalid/);
  assert.match(pending, /aria-label="mailUseSender"/);
  assert.doesNotMatch(pending, /aria-label="mailConfirmSend"/);
  const stale = render("invalidated");
  assert.match(stale, /mailDefaultChanged/);
  assert.doesNotMatch(stale, /mailUseSender|mailConfirmSend|mailSendDenied/);
});

test("default mailbox field offers recovery for disabled sending and retries list errors", async () => {
  const { AssistantSettings } = loadModule(resolve(import.meta.dirname, "../client/settings"));
  const { setMailSettingsNavigation } = loadModule(resolve(import.meta.dirname, "../client/mail-settings"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mail = ["assistants", fixture.id, "mail", "host"];
  client.setQueryData(["assistants", fixture.id, "details", "host"], { bot: { ...fixture, defaultMailboxId: "work" } });
  client.setQueryData(mail, { connections: [], defaultMailboxIssue: { id: "work", reason: "send_disabled" } });
  const render = () => renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AssistantSettings, {
    theme, id: fixture.id, hostId: "host", currentHostId: "host", currentHostLabel: "Host", hosts: hostSummaries,
    live: false, onClose() {},
  })));
  let opened = false;
  const unregister = setMailSettingsNavigation("host", () => { opened = true; });
  try {
    const denied = render();
    assert.match(denied, /mailDefaultSendDisabled/);
    assert.match(denied, /aria-label="mailOpenSettings"/);
    pressHandlers.get("mailOpenSettings")();
    assert.equal(opened, true);
    await assert.rejects(client.fetchQuery({ queryKey: mail, queryFn: async () => { throw new Error("MAIL_CONNECTION_FAILED"); } }));
    const failure = render();
    assert.match(failure, /mailDefaultListFailed mailConnectionFailed/);
    assert.match(failure, /aria-label="retry"/);
    assert.doesNotMatch(failure, /mailDefaultSendDisabled/);
  } finally {
    unregister();
  }
});

test("the shared Select keeps the selected choice and reports a new value once", () => {
  const { AgentSelect } = loadModule(resolve(import.meta.dirname, "../client/bot-agent-settings"));
  const changes = [];
  let closed = 0;
  const choices = [{ label: "Webhook", value: "webhook" }, { label: "GitHub", value: "github" }];
  const markup = renderToStaticMarkup(createElement(AgentSelect, {
    theme, expanded: true, onToggle() {}, onClose() { closed++; },
    field: { key: "source", label: "Event source", value: "webhook", choices, change: (value) => changes.push(value) },
  }));

  assert.match(markup, /role="listbox" aria-label="Event source"/);
  assert.match(markup, /aria-label="Webhook" aria-selected="true"/);
  assert.match(markup, /aria-label="GitHub" aria-selected="false"/);
  pressHandlers.get("Webhook")();
  assert.deepEqual(changes, []);
  pressHandlers.get("GitHub")();
  assert.deepEqual(changes, ["github"]);
  assert.equal(closed, 2);
});

test("the review dialog uses the host modal and forwards dismissal", () => {
  const { ReviewDialog } = loadModule(resolve(import.meta.dirname, "../client/review-dialog"));
  const kit = stubs["@getpaseo/plugin/client/ui"];
  const modal = kit.Modal;
  const native = stubs["react-native"];
  const view = native.View;
  const states = [];
  let onOpenChange;
  let labelDialog;
  let closed = 0;
  kit.Modal = Object.assign((props) => {
    states.push(props.open);
    onOpenChange = props.onOpenChange;
    return props.open ? modal(props) : null;
  }, { Content: modal.Content });
  native.View = (props) => {
    if (props.testID === "paseo-bots-review-dialog") labelDialog = props.ref;
    return view(props);
  };
  try {
    const props = { title: "Review Bot", owner: "Workspace Bot", theme, onClose() { closed++; } };
    const markup = renderToStaticMarkup(createElement(ReviewDialog, { ...props, open: true }, "Proposed change"));
    assert.match(markup, /<section aria-label="Review Bot">/);
    assert.match(markup, /Workspace Bot/);
    assert.match(markup, /Proposed change/);
    const attrs = new Map();
    const dialog = {
      hasAttribute: (name) => attrs.has(name),
      getAttribute: (name) => attrs.get(name),
      setAttribute: (name, value) => attrs.set(name, value),
      removeAttribute: (name) => attrs.delete(name),
    };
    const content = { closest: () => dialog };
    labelDialog(content);
    assert.equal(attrs.get("aria-label"), "Review Bot");
    labelDialog(null);
    assert.equal(attrs.has("aria-label"), false);
    attrs.set("aria-labelledby", "host-modal-title");
    assert.equal(labelDialog(content), undefined);
    assert.equal(attrs.has("aria-label"), false);
    onOpenChange(true);
    assert.equal(closed, 0);
    onOpenChange(false);
    assert.equal(closed, 1);
    assert.equal(renderToStaticMarkup(createElement(ReviewDialog, { ...props, open: false })), "");
    assert.deepEqual(states, [true, false]);
  } finally {
    kit.Modal = modal;
    native.View = view;
  }
});

test("a Select placeholder stays in the trigger and never appears as an option", () => {
  const { Select } = loadModule(resolve(import.meta.dirname, "../client/rnr/select"));
  const changes = [];
  const props = {
    theme, label: "Mailbox", value: "", placeholder: "Choose a mailbox", expanded: true,
    onToggle() {}, onClose() {}, onChange: (value) => changes.push(value),
  };
  const mailbox = { value: "work", label: "Work mailbox" };
  const markup = renderToStaticMarkup(createElement(Select, {
    ...props, choices: [{ value: "", label: props.placeholder }, mailbox],
  }));
  assert.match(markup, /<button aria-label="Mailbox">.*Choose a mailbox.*<\/button>/);
  assert.doesNotMatch(markup, /aria-label="Choose a mailbox"/);
  assert.match(markup, /aria-label="Work mailbox" aria-selected="false"/);
  pressHandlers.get(mailbox.label)();
  assert.deepEqual(changes, ["work"]);

  const empty = renderToStaticMarkup(createElement(Select, { ...props, choices: [] }));
  assert.match(empty, /Choose a mailbox/);
  assert.doesNotMatch(empty, /role="listbox"/);

  const defaults = renderToStaticMarkup(createElement(Select, {
    ...props, value: "work", placeholder: undefined,
    choices: [{ value: "", label: "Use provider default" }, mailbox],
  }));
  assert.match(defaults, /aria-label="Use provider default"/);
});

test("a dispatch stopped for approval links to its source and run in the Bot chat", () => {
  const { ScheduledResult } = loadModule(resolve(import.meta.dirname, "../client/schedule-result"));
  const client = new QueryClient();
  client.setQueryData(["schedule-run-agent", "host", "run"], { id: "run" });
  const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(ScheduledResult, { theme, layout: layouts, host: { id: "host" }, item: { data: {
      state: "permission", permissionStopped: true, name: "Release", text: "", botId: "primary", runAgentId: "run",
      dispatch: { id: "run", sourceUrl: "https://example.org/release" },
    } } })));
  assert.match(markup, /Release.*scheduleRunPermission.*schedulePermissionAction.*dispatchSourceLink.*viewScheduleRun/);
  assert.doesNotMatch(markup, /viewSchedulePermissions|schedulePermissionsFuture/);
});

test("a successful Hub run identifies the outcome and start time alongside the activity link", () => {
  const { ScheduledResult } = loadModule(resolve(import.meta.dirname, "../client/schedule-result"));
  const startedAt = "2026-04-21T12:00:00Z";
  const markup = renderToStaticMarkup(createElement(ScheduledResult, { theme, layout: layouts, item: { data: {
    state: "completed", name: "Release", text: "All checks passed", hubUrl: "https://example.org/activity", startedAt,
  } } }));
  assert.match(markup, /Release.*scheduleRunSucceeded.*All checks passed.*aria-label="hubRunLink"/);
  assert.ok(markup.includes(new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(startedAt))));
});

test("a member bubble opens its own session during generation and renders the public reply in place", async () => {
  const { TeamRow } = loadModule(resolve(import.meta.dirname, "../client/teams"));
  const sdk = stubs["@getpaseo/plugin/client"];
  const original = sdk.useRpc;
  const client = new QueryClient();
  const visits = [];
  const task = { id: "task", owner: "primary", state: "working" };
  const bubble = { id: "delivery", taskId: task.id, member: "primary", at: 100 };
  client.setQueryData(["assistants", "list"], { bots: [fixture] });
  sdk.useRpc = () => async input => {
    assert.equal(input.op, "child");
    assert.equal(input.main, "main");
    return { main: input.target };
  };
  const render = (state, postId) => {
    client.setQueryData(["teams", "host"], {
      teams: [{ id: "team", members: ["primary", "other"] }],
      sessions: [{ main: "main", team: "team", approvals: {}, children: { primary: "one", other: "two" },
        tasks: [{ ...task, state }], bubbles: [{ ...bubble, postId }] }],
    });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(TeamRow, { host: { id: "host" }, theme, agentId: "main", item: { data: { kind: "member", id: "delivery" } },
        navigate: id => visits.push(id) })));
  };
  try {
    pressHandlers.clear();
    assert.match(render("working"), /teamWorking/);
    await pressHandlers.get("Ally · teamDetails")();
    assert.deepEqual(visits, ["one"]);
    const stopped = render("stopped");
    assert.match(stopped, /teamResume/);
    assert.doesNotMatch(stopped, /teamWorking/);
    client.setQueryData(["team-row", "host", "main", "response"], {
      post: { id: "response", agentId: "one", author: fixture, at: 200, text: "Review ready" },
    });
    const completed = render("complete", "response");
    assert.equal(completed.match(/Review ready/g)?.length, 1);
    assert.doesNotMatch(completed, /teamWorking/);
  } finally {
    sdk.useRpc = original;
    pressHandlers.clear();
    client.clear();
  }
});

test("Team tiles combine all sessions without mixing badges between teams", () => {
  const { teamTiles } = loadModule(resolve(import.meta.dirname, "../client/teams"));
  const teams = ["a", "b", "c"].map(id => ({ id, name: id }));
  const sessions = [
    { team: "a", main: "one", unread: "first", approvals: {}, tasks: [{ state: "working" }] },
    { team: "b", main: "two", approvals: { member: {} }, tasks: [] },
    { team: "a", main: "three", unread: "next", approvals: {}, tasks: [{ state: "failed" }, { state: "lost" }] },
  ];
  const tiles = teamTiles(teams, sessions, "host", false);
  assert.deepEqual(tiles.map(t => [t.id, t.running, t.waiting, t.unread]), [
    ["a", true, true, { failed: true, id: "first", agentId: "one" }],
    ["b", false, true, undefined],
    ["c", false, false, undefined],
  ]);
});

test("specific errors take precedence over schedule and missing-resource fallbacks", () => {
  const { assistantErrorKey } = loadModule(resolve(import.meta.dirname, "../client/data"));
  for (const [code, expected] of [
    ["MAIL_DRAFT_NOT_FOUND", "mailReviewAgain"], ["SCHEDULE_HOST_MODEL_REFERENCE_UNSUPPORTED", "scheduleModelReferenceUnavailable"],
    ["SCHEDULE_HOST_OFFLINE", "taskUnavailable"], ["BOT_NOT_FOUND", "stale"], ["constructor", "failed"], ["", "failed"],
  ]) assert.equal(assistantErrorKey(code), expected);
});

test("custom profile shows the host library, chosen artwork and individual color controls", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: {} });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else delete globalThis.document;
  });
  const { AssistantSettings } = loadModule(resolve(import.meta.dirname, "../client/settings"));
  const client = new QueryClient();
  const source = "19f7fbee-c17f-4055-b82b-760836ff9f90";
  const avatar = { name: "bunny.json", revision: source, source, tint: "#FBA414" };
  client.setQueryData(["avatar-source", "host", source, avatar.tint], {
    source, revision: source + "-FBA414", pack: { layers: { face: "orange-bunny" } },
  });
  client.setQueryData(["assistants", fixture.id, "details", "host"], { bot: { ...fixture, avatar } });
  client.setQueryData(["avatar-library", "host"], [{ id: source, name: avatar.name, thumbnail: "bunny" },
    { id: "cat", name: "cat.json", thumbnail: "cat" }]);
  const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AssistantSettings, {
    theme, id: fixture.id, hostId: "host", currentHostId: "host", currentHostLabel: "Host",
    hosts: hostSummaries, live: false, onClose() {},
  })));
  const selected = markup.match(/aria-label="bunny.json" aria-selected="true"[^>]*>(.*?)<\/button>/)?.[1];
  assert.match(selected, /width:32px;height:32px/);
  assert.match(selected, /src="orange-bunny"/);
  assert.equal((markup.match(/src="orange-bunny"/g) ?? []).length, 1);
  assert.match(markup, /aria-label="cat.json" aria-selected="false"/);
  assert.match(markup, /aria-label="cat.json".*aria-label="avatarChoose"/);
  assert.doesNotMatch(markup.replace(/<[^>]+>/g, ""), /bunny\.json|avatarChoose/);
  const uploadStyle = pressStyles.get("avatarChoose").at(-1);
  assert.equal(uploadStyle.minHeight, pressStyles.get("cat.json").height);
  assert.equal(uploadStyle.minWidth, pressStyles.get("cat.json").width);
  assert.match(markup, /aria-label="lightTangerine" aria-selected="true"/);
  assert.match(markup, /avatarOriginal/);
  assert.match(markup, /aria-label="customColor"/);
  client.clear();
});

test("Minutes without HtmlFrame retains overview, checks, owners and evidence times", () => {
  const { MeetingRecapCard } = loadModule(resolve(import.meta.dirname, "../client/meetings"));
  const notes = { title: "Review", overview: { headline: "Start small", summary: "Test with one team.", seq: 1 },
    topics: [{ heading: "Pilot", items: [{ kind: "verify", label: "Scope", text: "Pending", seq: 2 },
      { kind: "action", label: "Lee", text: "Collect results", seq: 3 }] }] };
  for (const [output, verify, actions] of [["simplified", "待核实", "会后跟进"], ["english", "To verify", "Follow-up"]]) {
    const data = { notes, output, elapsedMs: 50000, pauses: [], times: [20000, 30000], overviewMs: 10000 };
    const markup = renderToStaticMarkup(createElement(MeetingRecapCard, { theme, layout: layouts, item: { data } }));
    const text = markup.replace(/<[^>]+>/g, "");
    assert.match(text, /Start small.*Test with one team.*00:00:10/);
    assert.ok(text.includes(verify) && text.includes(actions));
    assert.match(text, /Scope.*Pending.*00:00:20.*Lee.*Collect results.*00:00:30/);
  }
});

test("Minutes shows its connection state under the name and its description below the actions", () => {
  const { ConnectSettings } = loadModule(resolve(import.meta.dirname, "../client/connect"));
  const client = new QueryClient();
  client.setQueryData(["assistants", "", "mail-settings", "host"], { connections: [] });
  const connected = { kind: "connected", account: "Demo", revision: "19f7fbee-c17f-4055-b82b-760836ff9f90" };
  for (const [minutes, status, action] of [
    [connected, "connectConnected", "connectDetails"],
    [{ kind: "starting" }, "connectConnecting", "connectDetails"],
    [{ kind: "connect" }, "", "connectAction"],
  ]) {
    client.setQueryData(["connect-apps", "host"], { minutes, composio: connected });
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(ConnectSettings, { theme, hostId: "host", mailInitially: false })));
    const text = markup.replace(/<[^>]+>/g, "");
    assert.ok(text.includes(`Minutes${status}${action}connectMinutesDescription`), text);
    assert.ok(text.includes("ComposioconnectConnectedconnectDetailsconnectComposioDescription"), text);
  }
  client.clear();
});

test("GitHub events use the shared multiselect and toggle without closing", () => {
  const { GitHubEventSelect } = loadModule(resolve(import.meta.dirname, "../client/github-event-select"));
  let events = ["pull_request.opened"];
  const render = () => renderToStaticMarkup(createElement(GitHubEventSelect, {
    theme, t: translator, events, narrow: true, open: "event", setOpen: assert.fail,
    onChange: (value) => { events = value; },
  }));
  assert.match(render(), /role="listbox"[^>]*aria-multiselectable="true"/);
  pressHandlers.get("github_issues")();
  assert.deepEqual(events, ["pull_request.opened", "issues", "issues.opened"]);
  assert.match(render(), /aria-label="eventIssue" aria-selected="true"/);
  pressHandlers.get("eventIssue")();
  assert.deepEqual(events, ["pull_request.opened"]);
  render();
  pressHandlers.get("eventPr")();
  assert.deepEqual(events, []);
  assert.match(render(), /githubChoose/);
});

test("the shared single select still closes on selection", () => {
  const { Select } = loadModule(resolve(import.meta.dirname, "../client/rnr/select"));
  const calls = [];
  const html = renderToStaticMarkup(createElement(Select, {
    theme, label: "Source", value: "github", expanded: true,
    choices: [{ value: "github", label: "GitHub" }, { value: "webhook", label: "Webhook" }],
    onChange: (value) => calls.push(value), onClose: () => calls.push("close"),
  }));
  assert.doesNotMatch(html, /aria-multiselectable/);
  pressHandlers.get("Webhook")();
  assert.deepEqual(calls, ["webhook", "close"]);
});

test("event editor and chat show the same choices and connection actions are independent", () => {
  const { translations } = loadModule(resolve(import.meta.dirname, "../client/strings"));
  const { EventTaskEditor, EventTaskList } = loadModule(resolve(import.meta.dirname, "../client/event-tasks"));
  const { DialogReviewContent } = loadModule(resolve(import.meta.dirname, "../client/review-panel"));
  const task = { id: "demo", enabled: true, revision: 1, prompt: "Review",
    trigger: { source: "github", repository: "demo/repo", events: ["issues.opened", "pull_request.opened"] },
    agent: { provider: "codex", model: "demo", modeId: "ask" } };
  const client = new QueryClient();
  client.setQueryData(["assistants", "demo", "event-tasks", undefined, "local"], [task,
    { ...task, id: "signal", enabled: false, trigger: { source: "webhook", event: "request" } }]);
  for (const [column, names] of [[0, "Issue opened, PR opened"], [2, "Issue 创建, PR 创建"]]) {
    const t = (key) => translations[key]?.[column] ?? key;
    const actions = [];
    const props = { theme, data: { t }, id: "demo", onEdit: (item) => actions.push(item.id), onConnect: (id) => actions.push("connect " + id) };
    const render = (component, extra) => renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(component, { ...props, ...extra })));
    assert.ok(render(EventTaskEditor, { task }).includes(names));
    assert.ok(render(DialogReviewContent, { t, draft: { kind: "event-task.change", action: "create", after: task } }).includes(names));
    pressHandlers.clear();
    const html = render(EventTaskList);
    assert.ok(html.indexOf(t("eventWaiting")) < html.indexOf(t("eventConnect")));
    for (const label of ["demo/repo", t("eventWebhook")]) {
      const find = (action) => [...pressHandlers].find(([name]) => name?.includes(label) && name.includes(t(action)))[1];
      find("eventConnect")();
      find("edit")();
    }
    assert.deepEqual(actions, ["connect demo", "demo", "connect signal", "signal"]);
  }
});
