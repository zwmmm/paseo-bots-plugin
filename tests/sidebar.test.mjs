import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as query from "@tanstack/react-query";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "esbuild";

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
const listKey = ["assistants", "list"];
const cache = new QueryClient();
const setBots = bots => cache.setQueryData(listKey, { bots });

beforeEach(() => { setBots([fixture]); });
afterEach(() => {
  cache.clear();
  pressHandlers.clear();
  pressStyles.clear();
  shortcutHandlers.clear();
  hostSummaries.splice(1);
  requests.length = 0;
  sidebarAgents = [];
  focusedComposers = [];
  agentStatus = agentAttentionReason = null;
  sidebarSettings = openBotRequest = updateBot = effects = onAssistantChange = undefined;
});

function mockBrowser(t, globals) {
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
}

function renderWith(client, Component, props) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Component, props)));
}

function mount(render) {
  effects = [];
  const html = render();
  const cleanups = effects.map(effect => effect());
  effects = undefined;
  return { html, unmount: () => cleanups.forEach(cleanup => cleanup?.()) };
}

const stubs = {
  react: { ...require("react"), useEffect(effect) { effects?.push(effect); }, useState(initial) {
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
    AccessibilityInfo: { addEventListener: () => ({ remove() {} }), isReduceMotionEnabled: async () => false },
    Easing: { out: value => value },
    Animated: { View: element("div"), Value: class { interpolate() { return "0deg"; } }, ValueXY: class {},
      timing: () => ({ start() {}, stop() {} }) },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Pressable: ({ onPress, ...props }) => {
      const idle = { pressed: false, hovered: false, focused: false };
      pressHandlers.set(props.accessibilityLabel, onPress);
      pressStyles.set(props.accessibilityLabel, typeof props.style === "function" ? props.style(idle) : props.style);
      return element("button")({ ...props, children: typeof props.children === "function" ? props.children(idle) : props.children });
    },
  },
};
// Compile once. Each host evaluates the same bundle with its own module state.
const { outputFiles } = await build({
  stdin: { resolveDir: resolve(import.meta.dirname, ".."), contents: `
    export { BotPluginSettings, queuedSettingsPatch } from "./client/approval-settings";
    export { AgentSelect } from "./client/bot-agent-settings";
    export { readFocusedAgentKey, subscribeToAgentFocus } from "./client/bot-shortcuts";
    export { Collection } from "./client/collection";
    export { ConnectSettings } from "./client/connect";
    export { connectAssistantHost, useTeamCall, fetchAssistantList, useAssistantList, sidebarOrder,
      useAssistantData, useAssistantChanges, assistantErrorKey } from "./client/data";
    export { EventTaskEditor, EventTaskList } from "./client/event-tasks";
    export { GitHubEventSelect } from "./client/github-event-select";
    export { MailCard } from "./client/mail-card";
    export { MailSettingsLink, MailManagement, setMailSettingsNavigation } from "./client/mail-settings";
    export { registerMeetingConsole, MeetingRecapCard, MeetingCard, Transcript } from "./client/meetings";
    export { ObsidianReview } from "./client/obsidian-review";
    export { installReviews } from "./client/reviews";
    export { ReviewDialog } from "./client/review-dialog";
    export { DialogReviewContent } from "./client/review-panel";
    export { Select } from "./client/rnr/select";
    export { ScheduledResult } from "./client/schedule-result";
    export { AssistantSettings } from "./client/settings";
    export { OpenChat } from "./client/open-chat";
    export { AssistantSidebar } from "./client/sidebar";
    export { SidebarClient } from "./client/sidebar-host";
    export { translations } from "./client/strings";
    export { TeamRow, teamTiles } from "./client/teams";
    export { default as contribute } from "./index.client";
    export { profile } from "./shared/bots";
  ` },
  bundle: true, platform: "node", target: "node22", format: "cjs", jsx: "automatic", packages: "external", write: false,
});
const evaluate = new Function("module", "require", outputFiles[0].text);
function loadPlugin(modules = stubs) {
  const module = { exports: {} };
  evaluate(module, name => modules[name] ?? require(name));
  return module.exports;
}
const {
  AgentSelect, AssistantSettings, AssistantSidebar, OpenChat, BotPluginSettings, Collection, ConnectSettings,
  DialogReviewContent, EventTaskEditor, EventTaskList, GitHubEventSelect, MailCard, MailManagement,
  MeetingCard, MeetingRecapCard, ObsidianReview, ReviewDialog, ScheduledResult, Select, SidebarClient,
  TeamRow, Transcript, assistantErrorKey, connectAssistantHost, contribute, fetchAssistantList, profile,
  queuedSettingsPatch, readFocusedAgentKey, setMailSettingsNavigation, sidebarOrder,
  subscribeToAgentFocus, teamTiles, translations, useAssistantChanges, useAssistantData,
  useAssistantList, useTeamCall,
} = loadPlugin();

test("registers the assistant list in the default sidebar", () => {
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
  mockBrowser(t, { location, document: { querySelector: () => null } });
  t.mock.method(stubs["@getpaseo/plugin/client"], "useHosts", () => hosts);
  t.mock.method(stubs.react, "useSyncExternalStore", (_, read) => read());
  const sidebars = new Map();
  const opened = [];
  const office = loadPlugin();
  const homeComposer = { agent: { metadata: { "personal-assistants.bot-id": "primary" } } };
  function install(id) {
    const { contribute } = id === "office" ? office : loadPlugin();
    return contribute(new Proxy({
      paseo: { hosts: { list: async () => ({ self: { serverId: id }, hosts }) } },
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
      composers: () => id === "home" ? [homeComposer] : [],
      addSidebarHeaderItem({ Component }) { sidebars.set(id, Component); return () => sidebars.delete(id); },
      openSettings(screen) { opened.push([id, screen]); },
    }, { get: (target, name) => target[name] ?? (() => () => {}) }));
  }
  const { cache: shared } = connectAssistantHost({});
  shared.setQueryData(["assistants", "list"], { bots: [
    { ...fixture, hostId: "office" }, { ...fixture, name: "June", hostId: "home" },
  ] });
  t.after(() => shared.clear());
  const removeOffice = install("office");
  const removeHome = install("home");
  t.after(() => { if (sidebars.has("office")) removeOffice(); if (sidebars.has("home")) removeHome(); });
  await setImmediate();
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
  pressHandlers.clear();
  renderToStaticMarkup(createElement(office.MailSettingsLink, { theme, t: translator, hostId: "home" }));
  pressHandlers.get("mailOpenSettings")();
  assert.deepEqual(opened.at(-1), ["home", "approvals"]);
  removeOffice();
  assert.deepEqual([...sidebars.keys()], ["home"]);
  removeHome();
  assert.equal(sidebars.size, 0);
});

test("a new Team and its stop action use the focused installation even without a Team ID", async () => {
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
  pressStyles.clear();
  pressHandlers.clear();
  shortcutHandlers.clear();
  return renderWith(client, AssistantSidebar, {
    theme, layout: layouts, host: { id: "host", label: "Host" }, currentScreen: null, openScreen() {}, ...options,
  });
}

function teamRow(t) {
  const client = new QueryClient();
  t.after(() => client.clear());
  const calls = [], visits = [];
  t.mock.method(stubs["@getpaseo/plugin/client"], "useRpc", () => async input => {
    calls.push(input);
    return { main: input.target };
  });
  function render(kind, id) {
    return renderWith(client, TeamRow, {
      host: { id: "host" }, theme, agentId: "main", item: { data: { kind, id } }, navigate: id => visits.push(id),
    });
  }
  function post(message, quote) {
    client.setQueryData(["team-row", "host", "main", message.id], { post: { author: fixture, at: 100, ...message }, quote });
    return render("post", message.id);
  }
  return { client, calls, visits, render, post };
}

test("a Team reply opens its own member session from the author control", async t => {
  const { post, calls, visits } = teamRow(t);
  const markup = post({ id: "reply", agentId: "child-a", text: "Reviewed.", role: "Review" },
    { id: "question", author: { ...fixture, name: "Research" }, agentId: "child-b", text: "Ready?" });
  assert.match(markup, /<button aria-label="Ally · teamDetails">.*<span>Ally<\/span>.*?<\/button>/);
  assert.match(markup, /Research.*Ready\?/);
  assert.equal(markup.split("Reviewed.").length, 2);
  await pressHandlers.get("Ally · teamDetails")();
  assert.deepEqual(calls, [{ op: "child", main: "main", id: "reply", target: "child-a" }]);
  assert.deepEqual(visits, ["child-a"]);
});

test("a one-line Team quote keeps its full accessible text and highlights the original with reduced motion", t => {
  const { post } = teamRow(t);
  const markup = post({ id: "reply", text: "青竹926" },
    { id: "question", author: { ...fixture, name: "小保安" }, text: "小博士，\n请核对代号。" });
  assert.match(markup, /小保安[\s\S]*小博士， 请核对代号。.*<\/button>.*<article>青竹926<\/article>/);

  const scrolls = [], highlights = [];
  let reduced = false;
  mockBrowser(t, { document: {
    getElementById: id => id === "team-question" ? {
      ownerDocument: { defaultView: { matchMedia: () => ({ matches: reduced }) } },
      scrollIntoView: options => scrolls.push(options),
      animate: frames => highlights.push(frames),
    } : null,
  } });
  const selectQuote = pressHandlers.get("小保安 · teamQuote · 小博士，\n请核对代号。");
  selectQuote();
  reduced = true;
  selectQuote();
  assert.deepEqual(scrolls, [{ block: "center", behavior: "smooth" }, { block: "center", behavior: "instant" }]);
  assert.equal(highlights.length, 2);
});

test("a Team question keeps a single inline mention with its Markdown body", t => {
  const { post } = teamRow(t);
  for (const text of ["Check **permissions**?", "@Research Check **permissions**?"]) {
    const markup = post({ id: "ask", text, target: { ...fixture, name: "Research" } });
    assert.match(markup, /<article>[^<]*@Research[^<]*Check \*\*permissions\*\*\?<\/article>/);
    assert.equal(markup.split("@Research").length, 2);
  }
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
      const markup = renderSidebar({ host: { id: directory[0].serverId }, openScreen: event => visits.push(event.params) }, client);
      assert.match(markup, /June.*Ally.*Garden.*Studio/);
      assert.match(markup, /archivedBots \(3\)/);
      assert.doesNotMatch(markup, /Atlas|Orion|Alumni/);
    }
    pressHandlers.get("teamLabel")();
    await setImmediate();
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
  const client = new QueryClient();
  const archivedAt = "2026-12-14T00:00:00.000Z";
  const peer = { hostId: "peer", offline: true };
  const studio = { ...peer, id: "studio", name: "Studio", members: ["primary"] };
  const cached = {
    registeredHostIds: ["host", "peer"], reachableHostIds: ["host"],
    bots: [fixture, { ...fixture, ...peer, name: "Atlas", archivedAt }],
    teamPreviews: [studio, { ...studio, id: "past", name: "Alumni", archivedAt }],
  };
  const calls = new Map([["host", async () => cached]]);
  const offline = await fetchAssistantList(calls, hostSummaries);
  client.setQueryData(listKey, offline);
  const markup = renderSidebar({}, client);
  assert.match(markup, /Studio · offline/);
  assert.match(markup, /archivedBots \(2\)/);
  assert.doesNotMatch(markup, /Atlas|Alumni|Studio · settings/);
  calls.set("peer", async () => ({ bots: [] }));
  client.setQueryData(listKey, await fetchAssistantList(calls, hostSummaries, offline));
  client.setQueryData(["teams", "peer"], { teams: [] });
  assert.doesNotMatch(renderSidebar({}, client), /Studio|archivedBots/);
  client.clear();
});

test("opening a chat reuses a fresh sidebar list and still refreshes after a change", async () => {
  const client = new QueryClient();
  client.setQueryData(listKey, { bots: [fixture] });
  function Chat() {
    const list = useAssistantList({ call: async () => ({ bots: [fixture] }) }, "host", hostSummaries);
    return list.isFetching ? "fetching" : list.data.bots[0].name;
  }
  const open = () => renderWith(client, Chat);
  assert.equal(open(), "Ally");
  await client.invalidateQueries({ queryKey: listKey });
  assert.equal(open(), "fetching");
  client.clear();
});

test("a fresh sidebar cache restores the last successful list from local storage", t => {
  const stored = new Map();
  mockBrowser(t, { localStorage: {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  } });
  const { cache: firstSession, disconnect } = connectAssistantHost({});
  const reopen = host => renderSidebar(host ? { host } : {}, new QueryClient());
  try {
    firstSession.setQueryData(listKey, {
      bots: [{ ...fixture, primary: true, agentId: null, role: "Private instructions", running: true }],
      registeredHostIds: ["host"],
    });
    const markup = reopen();
    assert.match(markup, /aria-label="Ally"/);
    assert.doesNotMatch(markup, /aria-label="loading"|paseo-bot-status-running/);
    assert.doesNotMatch([...stored.values()].join(), /Private instructions/);
    assert.doesNotMatch(reopen({ id: "another-host", label: "Other" }), /Ally/);

    const [storageKey, saved] = [...stored][0];
    const incomplete = JSON.parse(saved);
    delete incomplete.bots[0].archivedAt;
    stored.set(storageKey, JSON.stringify(incomplete));
    assert.doesNotMatch(reopen(), /aria-label="Ally"/);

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
    firstSession.setQueryData(listKey, { bots: [ally, river, retired], registeredHostIds: ["host", "peer"] });
    const warm = reopen();
    assert.match(warm, /Studio/);
    assert.match(warm, /aria-label="teamLabel"/);
    assert.match(warm, /archivedBots \(2\)/);
    assert.doesNotMatch(warm, /Retired|PastTeam|paseo-bot-status-running/);
    assert.doesNotMatch([...stored.values()].join(), /Private/);
    const linked = reopen({ id: "peer", label: "Peer" });
    assert.match(linked, /Studio · offline/);
    assert.match(linked, /archivedBots \(2\)/);
    firstSession.setQueryData(listKey, { bots: [], registeredHostIds: ["peer"] });
    assert.doesNotMatch(reopen({ id: "peer", label: "Peer" }), /Studio/);
    firstSession.setQueryData(listKey, { bots: [ally, river, retired], registeredHostIds: ["host"] });
    firstSession.setQueryData(teamKey, { teams: [] });
    const cleared = reopen();
    assert.doesNotMatch(cleared, /Studio/);
    assert.match(cleared, /archivedBots \(1\)/);

    firstSession.setQueryData(listKey, { bots: [], registeredHostIds: ["host"] });
    const empty = reopen();
    assert.doesNotMatch(empty, /Ally|aria-label="loading"/);
  } finally {
    disconnect();
    firstSession.removeQueries({ queryKey: listKey });
    firstSession.removeQueries({ queryKey: ["teams", "host"] });
  }
});

test("uses the selected Bot's host alias when two hosts share a machine name and Bot ID", () => {
  sidebarSettings = { value: null };
  const remote = { ...fixture, name: "Remote Ally", portrait: "pudding", hostId: "remote" };
  const details = ["assistants", remote.id, "details", remote.hostId];
  hostSummaries.push({ serverId: "remote", label: "公司", status: "online" });
  setBots([fixture, remote]);
  cache.setQueryData(details, { bot: remote });
  renderSidebar({ layout: { compact: true, platform: "ios" } });
  pressHandlers.get("Remote Ally · settings")();
  const markup = renderSidebar();
  assert.match(markup, /aria-label="Remote Ally · 公司"/);
  assert.match(markup, /aria-label="pudding" aria-selected="true"/);
});

test("shows running, then unread completion, then no badge after viewing", () => {
  const bot = { ...fixture, agentId: opened.id, unread: { id: "turn", failed: false } };
  setBots([bot]);
  agentStatus = "running";
  const running = renderSidebar();
  assert.match(running, /paseo-bot-status-running/);
  assert.doesNotMatch(running, /paseo-bot-status-finished/);
  agentStatus = "idle";
  assert.match(renderSidebar(), /paseo-bot-status-finished/);
  setBots([{ ...bot, unread: undefined }]);
  assert.doesNotMatch(renderSidebar(), /paseo-bot-status-/);
});

test("running Bots look around unless motion is reduced or a review needs attention", t => {
  const { Animated } = stubs["react-native"];
  const original = Animated.View;
  let gaze;
  t.mock.method(Animated, "View", props => {
    for (const transform of props.style?.transform ?? []) {
      if (transform.translateX) gaze = transform.translateX;
    }
    return original(props);
  });
  setBots([{ ...fixture, agentId: opened.id }]);
  agentStatus = "running";
  assert.match(renderSidebar(), /paseo-bot-status-running-ring/);
  assert.ok(gaze);
  gaze = undefined;
  renderSidebar({ reviewScopes: new Map([[opened.id, { draftIds: ["approval"] }]]) });
  assert.equal(gaze, undefined);
  mockBrowser(t, { matchMedia: query => ({ matches: query === "(prefers-reduced-motion: reduce)" }) });
  assert.match(renderSidebar(), /paseo-bot-status-running-ring/);
  assert.equal(gaze, undefined);
});

test("a mobile Bot with a review waiting shows the pending light until the last draft is resolved", () => {
  setBots([{ ...fixture, agentId: opened.id }]);
  agentStatus = "running";
  const layout = { compact: true, platform: "ios" };
  const reviewScopes = new Map([[opened.id, { draftIds: ["draft-one"] }]]);
  const waiting = renderSidebar({ layout, reviewScopes });
  assert.match(waiting, /aria-label="botPendingReview"[^>]*data-testid="paseo-bot-status-pending"/);
  assert.doesNotMatch(waiting, /paseo-bot-status-running/);
  assert.match(renderSidebar({ layout, reviewScopes: new Map() }), /paseo-bot-status-running-ring/);
  agentAttentionReason = "permission";
  assert.match(renderSidebar({ layout }), /aria-label="botPendingReview"[^>]*data-testid="paseo-bot-status-pending"/);
});

test("a Bot row requests native chat navigation by agent reference", async () => {
  const events = [];
  renderSidebar({ openScreen: (request) => events.push(request) });
  pressHandlers.get("Ally")();
  await setImmediate();
  assert.deepEqual(requests, [{ op: "open", id: fixture.id, hostId: "host" }, { op: "list", knownHostIds: ["host"] }]);
  assert.deepEqual(events, [{ screenId: "open-chat", params: { agentId: "agent", serverId: "host" } }]);
});

function liveChat(id, metadata, hostId = "host") {
  return { id, hostId, workspaceId: "workspace-" + id, status: "idle", createdAt: id, background: false,
    metadata, labels: {}, ref: { ...opened, id, hostId, key: JSON.stringify([hostId, id]) } };
}

test("Bot and Team presses use native navigation in the click handler before maintenance", async () => {
  setBots([{ ...fixture, agentId: "agent" }]);
  cache.setQueryData(["teams", "host"], { teams: [{ id: "studio", name: "Studio", members: [], agentId: "main" }] });
  sidebarAgents = [liveChat("agent", { "personal-assistants.bot-id": fixture.id }),
    liveChat("main", { "personal-assistants.team": "studio" })];
  const calls = [];
  const owner = connectAssistantHost({
    paseo: { hosts: { list: async () => ({ self: { serverId: "host" } }) } },
    async rpc(contract, input) {
      if (input.op === "open") calls.push(["restore", input.id]);
      return contract.name === "teams" ? { main: "main" } : { agent: opened };
    },
  });
  try {
    await setImmediate();
    renderSidebar({
      navigation: { openAgent: ({ agentId, serverId }) => calls.push(["native", agentId, serverId]) },
      openScreen: () => calls.push(["intermediate screen"]),
    });
    pressHandlers.get("Ally")();
    assert.deepEqual(calls[0], ["native", "agent", "host"]);
    const next = calls.length;
    pressHandlers.get("teamLabel")();
    assert.deepEqual(calls[next], ["native", "main", "host"]);
    await setImmediate();
    assert.deepEqual(calls.filter(([op]) => op !== "restore"),
      [["native", "agent", "host"], ["native", "main", "host"]]);
    assert.deepEqual(calls.filter(([op]) => op === "restore"), [["restore", fixture.id], ["restore", "studio"]]);
  } finally { owner.disconnect(); }
});

test("a saved tab is ready before a native sidebar click without a storage read on press", async t => {
  const metadata = { "personal-assistants.bot-id": fixture.id };
  const main = { ...liveChat("agent", metadata), workspaceId: "saved-workspace" };
  sidebarAgents = [main, { ...liveChat("saved", metadata), workspaceId: main.workspaceId }];
  setBots([{ ...fixture, agentId: main.id }]);
  let reads = 0;
  mockBrowser(t, { localStorage: { getItem(key) {
    if (key !== 'personal-assistants:last-chat:["host","saved-workspace"]') return null;
    reads++;
    return "saved";
  } } });
  const visits = [];
  const view = mount(() => renderSidebar({ navigation: { openAgent: target => visits.push(target) } }));
  await setImmediate();
  assert.equal(reads, 1);
  pressHandlers.get("Ally")();
  assert.deepEqual(visits, [{ agentId: "saved", serverId: "host" }]);
  assert.equal(reads, 1);
  view.unmount();
  await setImmediate();
});

test("a live Bot opens immediately while the host is still restoring receipts", async () => {
  setBots([{ ...fixture, agentId: "agent" }]);
  sidebarAgents = [liveChat("agent", { "personal-assistants.bot-id": fixture.id })];
  const visits = [];
  let finish;
  openBotRequest = () => new Promise(resolve => { finish = resolve; });
  renderSidebar({ openScreen: event => visits.push(event.params) });
  pressHandlers.get("Ally")();
  await setImmediate();
  assert.deepEqual(visits, [{ agentId: "agent", serverId: "host" }]);
  finish({ agent: opened });
  await setImmediate();
  assert.equal(visits.length, 1);
});

test("a live Team opens immediately while the host is still checking its session", async () => {
  cache.setQueryData(["teams", "host"], { teams: [{ id: "studio", name: "Studio", members: [], agentId: "main" }] });
  sidebarAgents = [liveChat("main", { "personal-assistants.team": "studio" })];
  const visits = [];
  let finish;
  const owner = connectAssistantHost({
    paseo: { hosts: { list: async () => ({ self: { serverId: "host" } }) } },
    rpc: () => new Promise(resolve => { finish = resolve; }),
  });
  try {
    await setImmediate();
    renderSidebar({ openScreen: event => visits.push(event.params) });
    pressHandlers.get("teamLabel")();
    await setImmediate();
    assert.deepEqual(visits, [{ agentId: "main", serverId: "host" }]);
    finish({ main: "main" });
    await setImmediate();
    assert.equal(visits.length, 1);
  } finally { owner.disconnect(); }
});

test("a slow first open shows loading and cannot redirect after another selection", async () => {
  setBots([fixture, { ...fixture, id: "other", name: "Nova", agentId: "other-main" }]);
  sidebarAgents = [liveChat("other-main", { "personal-assistants.bot-id": "other" })];
  const events = [], visits = [];
  let finish;
  openBotRequest = ({ id }) => id === "other" ? { agent: sidebarAgents[0].ref }
    : new Promise(resolve => { finish = resolve; });
  renderSidebar({ openScreen: event => events.push(event) });
  pressHandlers.get("Ally")();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(events.length, 1);
  const view = mount(() => renderWith(cache, OpenChat, { params: events[0].params, theme,
    navigation: { openAgent: target => visits.push(target) } }));
  assert.match(view.html, /aria-label="loading"/);
  pressHandlers.get("Nova")();
  await setImmediate();
  finish({ agent: opened });
  await setImmediate();
  view.unmount();
  assert.deepEqual(events.slice(1).map(e => e.params), [{ agentId: "other-main", serverId: "host" }]);
  assert.deepEqual(visits, []);
});

test("a stale Bot binding waits for its own host when only another host or owner matches", async () => {
  setBots([{ ...fixture, agentId: "agent" }]);
  sidebarAgents = [liveChat("agent", { "personal-assistants.bot-id": "other" }),
    liveChat("agent", { "personal-assistants.bot-id": fixture.id }, "peer")];
  const events = [], visits = [];
  let finish;
  openBotRequest = () => new Promise(resolve => { finish = resolve; });
  renderSidebar({ openScreen: event => events.push(event) });
  pressHandlers.get("Ally")();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(events.length, 1);
  const view = mount(() => renderWith(cache, OpenChat, { params: events[0].params, theme,
    navigation: { openAgent: target => visits.push(target) } }));
  assert.match(view.html, /aria-label="loading"/);
  finish({ agent: { ...opened, id: "replacement" } });
  await setImmediate();
  view.unmount();
  assert.equal(events.length, 1);
  assert.deepEqual(visits, [{ agentId: "replacement", serverId: "host" }]);
});

function rememberChat(composerClient, id, agent) {
  const focused = { agent };
  focusedComposers = [focused];
  mount(() => renderSidebar({
    composerClient: { ...composerClient, composers: ({ agentId }) => agentId === id ? [focused] : [] },
  })).unmount();
  focusedComposers = [];
}

async function checkOpen(composerClient, expected, extra = {}) {
  const events = [];
  renderSidebar({ composerClient, openScreen: event => events.push(event.params.agentId), ...extra });
  pressHandlers.get("Ally")();
  await setImmediate();
  assert.deepEqual(events, [expected]);
}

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
    await checkOpen(composerClient, expected, extra);
  }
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
  rememberChat(composerClient, "third", { metadata: { "personal-assistants.bot-id": fixture.id } });
  await check(permission, {}, "third");
  await check(permission, { status: "closed" }, "second");
  tabs.splice(0, tabs.length, { panelId: "paseo/new_tab", params: {} }, { panelId: "paseo/files", params: {} });
  await check({}, running, "third", {}, []);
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
  const select = expected => checkOpen(composerClient, expected);
  sidebarAgents = [main, detached];
  await select(detached.id);
  rememberChat(composerClient, detached.id, detached);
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
});

test("sidebar focus follows a workspace route commit after the destination chat is already focused", t => {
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
  mockBrowser(t, { location, document });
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
  }
});

test("a failed shortcut leaves the focused Bot selected and supersedes an earlier pending open", async () => {
  await sidebarOrder.load();
  const bots = [
    { ...fixture, agentId: "current-agent" },
    { ...fixture, id: "slow", name: "Slow Bot" },
    { ...fixture, id: "unavailable", name: "Unavailable Bot" },
  ];
  const navigation = [];
  const props = { shortcutsEnabled: true, openScreen: (request) => navigation.push(request) };
  let finishOpen;
  setBots(bots);
  focusedComposers = [{ agent: { metadata: { "personal-assistants.bot-id": fixture.id } } }];
  openBotRequest = ({ id }) => id === "slow"
    ? new Promise((resolve) => { finishOpen = resolve; })
    : Promise.reject(new Error("Connection closed"));
  renderSidebar(props);
  shortcutHandlers.get("bot.position.2")();
  shortcutHandlers.get("bot.position.3")();
  finishOpen({ agent: opened });
  await setImmediate();

  assert.deepEqual(navigation, []);
  assert.match(renderSidebar(props), /aria-label="Ally" aria-selected="true"/);
});

test("Bot shortcuts use sidebar positions, the focused host, and the row's open path", async () => {
  await sidebarOrder.load();
  const remote = { ...fixture, name: "Remote Ally", hostId: "remote" };
  const disconnected = { ...fixture, id: "disconnected", name: "Disconnected", hostId: "disconnected" };
  const cached = { ...fixture, id: "cached", name: "Cached", offline: true };
  const calls = [];
  hostSummaries.push({ serverId: "remote", label: "Remote", status: "online" },
    { serverId: "disconnected", label: "Disconnected", status: "offline" });
  async function press(action) {
    renderSidebar({ shortcutsEnabled: true, openScreen: (input) => calls.push(input) });
    const before = requests.length;
    const handler = shortcutHandlers.get(action);
    assert.ok(handler, action);
    handler({ action });
    await setImmediate();
    return requests.slice(before).filter(({ op }) => op === "open").map(({ hostId, id }) => [hostId, id]);
  }
  setBots([fixture, disconnected, cached, remote].map((bot) => ({ ...bot, agentId: opened.id })));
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
  setBots([{ ...remote, agentId: opened.id }]);
  renderSidebar({ shortcutsEnabled: true });
  assert.equal(shortcutHandlers.has("bot.next"), false);
  assert.equal(shortcutHandlers.has("bot.previous"), false);
  assert.equal(shortcutHandlers.has("bot.position.1"), true);
  sidebarSettings = { value: { title: "Settings" } };
  renderSidebar({ shortcutsEnabled: true });
  assert.equal(shortcutHandlers.size, 0);
  sidebarSettings = undefined;
  setBots([cached, disconnected]);
  renderSidebar({ shortcutsEnabled: true });
  assert.equal(shortcutHandlers.size, 0);
});

test("a weekly task shows its selected days and saves its timezone without converting a legacy task", async () => {
  const task = { id: "weekly", prompt: "List items", cron: "0 9 * * 1,5", timezone: "Asia/Shanghai", status: "active" };
  const changes = [];
  sidebarSettings = { value: task };
  const markup = renderWith(cache, Collection, {
    theme, id: fixture.id, tab: "tasks", locale: "en-US", details: {},
    data: { t: translator, change: async (input) => { changes.push(input.change); return {}; }, setError() {} },
  });
  assert.match(markup, /scheduleContentGroup.*scheduleTimingGroup.*repeatWeekly.*aria-label="time".*weekday/);
  assert.deepEqual([...markup.matchAll(/aria-checked="true"><span>([^<]+)/g)].map((match) => match[1]), ["Mon", "Fri"]);
  assert.match(markup, /reviewTimezone.*Asia\/Shanghai.*eventExecutionGroup.*scheduleIndependent.*aria-label="save"/);
  pressHandlers.get("save")();
  await Promise.resolve();
  assert.equal(sidebarSettings.value, null);
  assert.deepEqual(changes, [{ action: "save", id: task.id, prompt: task.prompt, name: undefined,
    cron: task.cron, timezone: task.timezone, agent: undefined }]);
});

test("wide desktop reveals settings on interaction and compact or touch clients keep settings visible", t => {
  const settings = "Ally · settings";
  renderSidebar();
  assert.equal(pressStyles.get(settings).opacity, 0);
  assert.equal(typeof pressHandlers.get("teamAdd"), "function");
  focusedComposers = [{ agent: { metadata: { "personal-assistants.bot-id": fixture.id } } }];
  renderSidebar();
  assert.equal(pressStyles.get(settings).opacity, 0);
  focusedComposers = [];
  for (const platform of ["web", "ios", "android"]) {
    renderSidebar({ layout: { compact: true, platform } });
    assert.equal(pressStyles.get(settings).opacity, 1);
  }
  mockBrowser(t, { matchMedia: query => ({ matches: query === "(hover: none) and (pointer: coarse)" }) });
  renderSidebar();
  assert.equal(pressStyles.get(settings).opacity, 1);
});

test("the grid renders every Bot without expansion controls", () => {
  const extra = Array.from({ length: 11 }, (_, index) => ({
    ...fixture, id: "bot-" + index, name: "Bot " + (index + 2),
  }));
  setBots([fixture, ...extra]);
  const markup = renderSidebar();
  assert.match(markup, /aria-label="Ally"/);
  for (const bot of extra) assert.ok(markup.includes(`aria-label="${bot.name}"`), bot.name);
  assert.doesNotMatch(markup, /aria-label="(?:expandBots|collapseBots)"/);
});

test("archived Bots leave the grid and shortcuts and wait behind the header icon", async () => {
  await sidebarOrder.load();
  const archived = { ...fixture, id: "event", name: "Event", archivedAt: "2026-12-14T00:00:00.000Z" };
  const next = { ...fixture, id: "next", name: "Next" };
  setBots([fixture, archived, next]);
  const markup = renderSidebar({ shortcutsEnabled: true });
  assert.match(markup, /aria-label="archivedBots \(1\)"/);
  assert.ok(markup.indexOf("archivedBots (1)") < markup.indexOf('aria-label="teamAdd"'));
  assert.doesNotMatch(markup, /aria-label="Event/);
  assert.doesNotMatch(markup, /data-testid="paseo-bots-archived-unread"/);
  shortcutHandlers.get("bot.position.2")({ action: "bot.position.2" });
  await setImmediate();
  assert.deepEqual(requests.filter(({ op }) => op === "open").map(({ id }) => id), ["next"]);

  setBots([fixture, { ...archived, unread: { id: "result", failed: false } }]);
  assert.match(renderSidebar(), /data-testid="paseo-bots-archived-unread"/);
  setBots([fixture]);
  assert.doesNotMatch(renderSidebar(), /archivedBots/);
});

test("a client that first sees a Bot archived still keeps its slot for restoring", async t => {
  await sidebarOrder.load();
  const saved = [];
  t.mock.method(sidebarOrder, "remember", async keys => { saved.push(keys.map(value => JSON.parse(value)[1])); });
  setBots([{ ...fixture, id: "event", archivedAt: "2026-12-14T00:00:00.000Z" }, { ...fixture, id: "next" }]);
  mount(renderSidebar).unmount();
  assert.deepEqual(saved, [["event", "next"]]);
});

function assistantChange(client, live) {
  let change;
  renderWith(client, function Probe() {
    ({ change } = useAssistantData(live));
    return null;
  });
  return change;
}

test("archiving and restoring update the list before the refresh finishes", async () => {
  const client = new QueryClient();
  client.setQueryData(listKey, { bots: [fixture, { ...fixture, hostId: "remote" }] });
  client.invalidateQueries = () => new Promise(() => {});
  const change = assistantChange(client);
  const archivedHosts = () => client.getQueryData(listKey).bots.filter(({ archivedAt }) => archivedAt).map(({ hostId }) => hostId);
  await change({ op: "archive", id: fixture.id, hostId: "host" });
  assert.deepEqual(archivedHosts(), ["host"]);
  await change({ op: "restore", id: fixture.id, hostId: "host" });
  assert.deepEqual(archivedHosts(), []);
});

test("a focused remote assistant selects only its own row when host-local IDs match", () => {
  setBots([fixture, { ...fixture, hostId: "remote", name: "Remote Ally" }]);
  focusedComposers = [{ agent: { metadata: {
    "personal-assistants.bot-id": "primary", "personal-assistants.bot-host-id": "remote",
  } } }];
  const markup = renderSidebar();
  assert.match(markup, /aria-label="Remote Ally" aria-selected="true"/);
  assert.match(markup, /aria-label="Ally" aria-selected="false"/);
});

function renderSettings(client, props = {}) {
  return renderWith(client, AssistantSettings, {
    theme, id: fixture.id, hostId: "host", currentHostId: "host", currentHostLabel: "Host",
    hosts: hostSummaries, live: false, onClose() {}, ...props,
  });
}

test("settings expose eight avatar presets and highlight the selected one", () => {
  const markup = renderSettings(cache, { id: undefined, hostId: undefined });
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  const queryKey = ["assistants", fixture.id, "details", "remote"];
  const render = status => renderSettings(client, { hostId: "remote", hosts: [{ serverId: "remote", label: "Remote", status }] });
  await assert.rejects(client.fetchQuery({ queryKey, queryFn: async () => { throw new Error("connection closed"); } }));
  assert.match(render("offline"), /hostUnavailable.*aria-label="retry"/);
  await assert.rejects(client.fetchQuery({ queryKey, queryFn: async () => { throw new Error("ASSISTANT_NOT_FOUND"); } }));
  assert.match(render("online"), /stale.*aria-label="retry"/);
});

test("General shows the host scope before approvals, keeps memory separate and counts legacy context", () => {
  const sdk = stubs["@getpaseo/plugin/client"];
  let memoryExtractorModel;
  sdk.useSettings = ({ id }) => ({ status: "ready", values: id === "approvals"
    ? { approveSkillChanges: false, approveTaskChanges: true, approveMcpChanges: true, autoExtractMemories: false, memoryExtractorModel }
    : { instructions: "Notes" } });
  try {
    const markup = renderWith(cache, BotPluginSettings, { theme, layout: layouts, host: { id: "host" } });
    assert.match(markup, /5 \/ 4000/);
    assert.match(markup, /memoryExtractorModel.*hostDefault/);
    memoryExtractorModel = { profileId: "work" };
    const profiles = new QueryClient();
    profiles.setQueryData(["bot-agent-providers", "host", undefined], {
      availableProviders: ["future"], profiles: [{ id: "work", name: "Work", provider: "future", model: "org/model" }],
    });
    const withProfiles = renderWith(profiles, BotPluginSettings, { theme, layout: layouts, host: { id: "host" } });
    assert.match(withProfiles, /memoryExtractorModel.*Work/);
    assert.match(markup, /approvalScope.*approveTaskChanges.*approveMcpChanges.*aria-label="memory".*autoExtractMemories" aria-checked="false"/);
    assert.doesNotMatch(markup, /approveSkillChanges|reviewConfirmed/);
  } finally {
    delete sdk.useSettings;
  }
});

test("queued model changes survive settings reload without overwriting concurrent edits", () => {
  const pending = { memoryExtractorModel: { provider: "future", model: "large" } };
  const changes = { memoryExtractorModel: { profileId: "work" } };
  const latest = { memoryExtractorModel: { model: "large", provider: "future" } };
  assert.deepEqual(queuedSettingsPatch(latest, pending, changes), changes);
  assert.deepEqual(queuedSettingsPatch({ memoryExtractorModel: null }, pending, changes), {});
});

test("profile saves complete while their queries are still refreshing", async () => {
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
    const change = assistantChange(client);
    const saved = change(input);
    try {
      await started.promise;
      const result = await Promise.race([saved, setImmediate("refresh still pending")]);
      assert.deepEqual(result, { bots: [fixture] }, input.op);
    } finally {
      refresh.resolve();
      await saved;
    }
  }
});

test("the sidebar previews a pending Bot edit and keeps only confirmed changes", async () => {
  const client = new QueryClient();
  const peer = { ...fixture, hostId: "remote", name: "Remote Ally" };
  client.setQueryData(listKey, { bots: [fixture, peer] });
  const change = assistantChange(client, true);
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
      client.setQueryData(listKey, { bots: [fixture, peer] });
      const pending = renderSidebar({}, client);
      assert.match(pending, /aria-label="Draft Bot"/);
      assert.match(pending, /aria-label="Remote Ally"/);
      assert.equal(client.getQueryData(listKey).bots[0].name, "Ally");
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
  const second = { ...fixture, id: "second", name: "Launch Desk", agentId: "launch-agent" };
  setBots([{ ...fixture, agentId: "main-agent" }, second]);
  focusedComposers = [{ agent: { metadata: { "personal-assistants.bot-id": fixture.id } } }];
  assert.match(renderSidebar(), /aria-label="Ally" aria-selected="true"/);

  focusedComposers = [{ agent: { metadata: { "personal-assistants.bot-id": second.id } } }];
  const otherBot = renderSidebar();
  assert.match(otherBot, /aria-label="Launch Desk" aria-selected="true"/);
  assert.match(otherBot, /aria-label="Ally" aria-selected="false"/);

  focusedComposers = [{ agent: { metadata: {} } }];
  assert.doesNotMatch(renderSidebar(), /aria-selected="true"/);

  const tabWaiting = { ...fixture, agentId: "main-agent", waiting: true };
  setBots([tabWaiting, second]);
  assert.match(renderSidebar(), /aria-label="botPendingReview"[^>]*data-testid="paseo-bot-status-pending"/);

  setBots([{ ...fixture, agentId: "main-agent" }, second]);
  const tabReviewScopes = new Map([["new-tab-agent", { botId: fixture.id, draftIds: ["draft-tab"] }]]);
  assert.match(renderSidebar({ reviewScopes: tabReviewScopes }), /aria-label="botPendingReview"[^>]*data-testid="paseo-bot-status-pending"/);
});

test("a Bot archived on another host leaves the grid without waiting for the polling interval", async () => {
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
  await setImmediate();
  const client = new QueryClient();
  const observer = new query.QueryObserver(client, { queryKey: listKey, queryFn: async () => ({ bots: [fixture, bot] }) });
  const stop = observer.subscribe(() => {});
  let mounted;
  function Probe() {
    useAssistantChanges("host", ["host", "peer"]);
    return null;
  }
  try {
    await observer.refetch();
    mounted = mount(() => renderWith(client, Probe));
    assert.match(renderSidebar({}, client), /Atlas/);
    const tasks = ["assistants", fixture.id, "tasks", "peer"];
    client.setQueryData(tasks, []);
    for (const notify of listeners) notify({ changed: true, target: { id: fixture.id, area: "tasks", hostId: "peer" } });
    assert.equal(client.getQueryState(tasks).isInvalidated, true);
    bot = { ...bot, archivedAt: "2026-12-14T00:00:00.000Z" };
    for (const notify of listeners) notify({ changed: true, target: "list" });
    await setImmediate();
    const updated = renderSidebar({}, client);
    assert.doesNotMatch(updated, /Atlas/);
    assert.match(updated, /Ally/);
    assert.match(updated, /archivedBots \(1\)/);
  } finally {
    mounted?.unmount();
    stop();
    peer.disconnect();
    client.clear();
  }
});

test("a task event refreshes only the tasks of the changed bot", () => {
  const tasks = ["assistants", fixture.id, "tasks"];
  const otherTasks = ["assistants", "other", "tasks"];
  const details = ["assistants", fixture.id, "details"];
  for (const key of [tasks, otherTasks, details]) cache.setQueryData(key, {});
  renderSidebar();
  onAssistantChange({ changed: true, target: { id: fixture.id, area: "tasks" } });
  assert.equal(cache.getQueryState(tasks).isInvalidated, true);
  for (const key of [listKey, otherTasks, details]) assert.equal(cache.getQueryState(key).isInvalidated, false);
});

test("combines host snapshots consistently when the contribution switches hosts", async () => {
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
  const client = new QueryClient();
  const box = { id: "work", alias: "Work", address: "work@example.invalid",
    provider: "custom", status: "reconnecting", send: false, folders: [], activity: "idle", syncedAt: 1770000000000 };
  function render(status, alias = box.alias) {
    client.setQueryData(["assistants", "", "mail-settings", "host"], { connections: [{ ...box, status, alias }] });
    return renderWith(client, MailManagement, {
      theme, id: "", hostId: "host", data: { t: translator, call: async () => ({}), label: () => "error" },
    });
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
  const client = new QueryClient();
  function render(status) {
    client.setQueryData(["mail-card", "primary", "host", "agent", "draft"], {
      delivery: { status, subject: "Fixture report", bodyText: "Synthetic content", revision: "version",
        attachments: [{ name: "发票.pdf", size: 376832, source: "mail" }, { name: "table.xlsx", size: 0, source: "workspace" }],
        recipients: ["team@example.invalid"], suggestedSenderId: "billing",
        errorCode: status === "invalidated" ? "MAIL_DEFAULT_CHANGED" : undefined },
      senders: [{ id: "billing", alias: "Billing", address: "billing@example.invalid" }],
    });
    return renderWith(client, MailCard, {
      layout: layouts, theme, host: { id: "host" }, agentId: "agent", item: { data: { id: "draft", botId: "primary", kind: "send" } },
    });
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mail = ["assistants", fixture.id, "mail", "host"];
  client.setQueryData(["assistants", fixture.id, "details", "host"], { bot: { ...fixture, defaultMailboxId: "work" } });
  client.setQueryData(mail, { connections: [], defaultMailboxIssue: { id: "work", reason: "send_disabled" } });
  const render = () => renderSettings(client);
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
  const calls = [];
  const choices = [{ label: "Webhook", value: "webhook" }, { label: "GitHub", value: "github" }];
  const markup = renderToStaticMarkup(createElement(AgentSelect, {
    theme, expanded: true, onToggle() {}, onClose: () => calls.push("close"),
    field: { key: "source", label: "Event source", value: "webhook", choices, change: value => calls.push(value) },
  }));

  assert.match(markup, /role="listbox" aria-label="Event source"/);
  assert.doesNotMatch(markup, /aria-multiselectable/);
  assert.match(markup, /aria-label="Webhook" aria-selected="true"/);
  assert.match(markup, /aria-label="GitHub" aria-selected="false"/);
  pressHandlers.get("Webhook")();
  assert.deepEqual(calls, ["close"]);
  pressHandlers.get("GitHub")();
  assert.deepEqual(calls, ["close", "github", "close"]);
});

test("a review queue shows only the current step until one final summary", t => {
  t.mock.method(stubs.react, "useSyncExternalStore", (_, read) => read());
  let update;
  const reviews = loadPlugin().installReviews({
    subscribe(_, __, listener) { update = listener; return Object.assign(() => {}, { ready: Promise.resolve() }); },
    addComposerPill: () => ({ remove() {} }),
  }, cache);
  t.after(() => reviews.dispose());
  const scope = { agentId: "agent", botId: "primary", anchorId: "first", workspaceId: "workspace" };
  const receipts = [{ id: "first", name: "Morning", state: "confirmed" }];
  const render = () => renderWith(cache, reviews.Timeline, {
    theme, host: { id: "host" }, layout: layouts, agentId: "agent",
    item: { data: { id: "first", state: "anchor", name: "", receipts } },
  });
  update({ scopes: [{ ...scope, revision: 1, draftIds: ["first", "second"] }] });
  assert.match(render(), /1 \/ 2/);
  update({ scopes: [{ ...scope, revision: 2, draftIds: ["second"] }] });
  const pending = render();
  assert.doesNotMatch(pending, /Morning|reviewConfirmed/);
  assert.match(pending, /2 \/ 2/);
  receipts.push({ id: "second", name: "Evening", state: "discarded" });
  update({ scopes: [] });
  assert.match(render(), /reviewComplete.*Morning.*reviewConfirmed.*Evening.*reviewDiscarded/);
  receipts.pop();
  assert.doesNotMatch(render(), /reviewComplete/);
  assert.match(render(), /reviewConfirmed.*Morning/);
});

test("the review dialog uses the host modal and forwards dismissal", () => {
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
  const client = new QueryClient();
  client.setQueryData(["schedule-run-agent", "host", "run"], { id: "run" });
  const markup = renderWith(client, ScheduledResult, { theme, layout: layouts, host: { id: "host" }, item: { data: {
    state: "permission", permissionStopped: true, name: "Release", text: "", botId: "primary", runAgentId: "run",
    dispatch: { id: "run", sourceUrl: "https://example.org/release" },
  } } });
  assert.match(markup, /Release.*scheduleRunPermission.*schedulePermissionAction.*dispatchSourceLink.*viewScheduleRun/);
  assert.doesNotMatch(markup, /viewSchedulePermissions|schedulePermissionsFuture/);
});

test("a successful Hub run identifies the outcome and start time alongside the activity link", () => {
  const startedAt = "2026-04-21T12:00:00Z";
  const markup = renderToStaticMarkup(createElement(ScheduledResult, { theme, layout: layouts, item: { data: {
    state: "completed", name: "Release", text: "All checks passed", hubUrl: "https://example.org/activity", startedAt,
  } } }));
  assert.match(markup, /Release.*scheduleRunSucceeded.*All checks passed.*aria-label="hubRunLink"/);
  assert.ok(markup.includes(new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(startedAt))));
});

test("a member bubble opens its own session during generation and renders the public reply in place", async t => {
  const { client, calls, visits, render: row } = teamRow(t);
  const task = { id: "task", owner: "primary", state: "working" };
  const bubble = { id: "delivery", taskId: task.id, member: "primary", at: 100 };
  client.setQueryData(["assistants", "list"], { bots: [fixture] });
  const render = (state, postId) => {
    client.setQueryData(["teams", "host"], {
      teams: [{ id: "team", members: ["primary", "other"] }],
      sessions: [{ main: "main", team: "team", approvals: {}, children: { primary: "one", other: "two" },
        tasks: [{ ...task, state }], bubbles: [{ ...bubble, postId }] }],
    });
    return row("member", bubble.id);
  };
  assert.match(render("working"), /teamWorking/);
  await pressHandlers.get("Ally · teamDetails")();
  assert.deepEqual(calls, [{ op: "child", main: "main", id: "delivery", target: "one" }]);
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
});

test("Team tiles combine all sessions without mixing badges between teams", () => {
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
  for (const [code, expected] of [
    ["MAIL_DRAFT_NOT_FOUND", "mailReviewAgain"], ["SCHEDULE_HOST_MODEL_REFERENCE_UNSUPPORTED", "scheduleModelReferenceUnavailable"],
    ["SCHEDULE_HOST_OFFLINE", "taskUnavailable"], ["BOT_NOT_FOUND", "stale"], ["constructor", "failed"], ["", "failed"],
  ]) assert.equal(assistantErrorKey(code), expected);
});

test("custom profile shows the host library, chosen artwork and individual color controls", (t) => {
  mockBrowser(t, { document: {} });
  const client = new QueryClient();
  const source = "19f7fbee-c17f-4055-b82b-760836ff9f90";
  const avatar = { name: "bunny.json", revision: source, source, tint: "#FBA414" };
  client.setQueryData(["avatar-source", "host", source, avatar.tint], {
    source, revision: source + "-FBA414", pack: { layers: { face: "orange-bunny" } },
  });
  client.setQueryData(["assistants", fixture.id, "details", "host"], { bot: { ...fixture, avatar } });
  client.setQueryData(["avatar-library", "host"], [{ id: source, name: avatar.name, thumbnail: "bunny" },
    { id: "cat", name: "cat.json", thumbnail: "cat" }]);
  const markup = renderSettings(client);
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

test("replay excerpts lead with aligned timecodes and preserve ordinary recap labels", () => {
  const items = [{ label: "我方", text: "检查进度", seq: 1 }, { label: "对方", text: "周五确认", seq: 2 }];
  const notes = { title: "Review", topics: [{ heading: "Discussion", items }] };
  const render = replay => {
    const data = { replay, replaySources: ["mic", "system"], notes, output: "original", elapsedMs: 3700000, pauses: [], times: [20000, 3601000] };
    const html = renderToStaticMarkup(createElement(MeetingRecapCard, { theme, layout: layouts, item: { data } }));
    if (replay) assert.match(html, /aria-label="meetingMic".*检查进度.*aria-label="meetingSystem".*周五确认/);
    return html.replace(/<[^>]+>/g, "");
  };
  const replay = render(true);
  assert.match(replay, /00:00:20检查进度01:00:01周五确认/);
  assert.doesNotMatch(replay, /我方|对方/);
  assert.match(render(false), /我方.*检查进度.*对方.*周五确认/);
});

test("Minutes without HtmlFrame retains overview, checks, owners and evidence times", () => {
  const notes = { title: "Review", overview: { headline: "Start small", summary: "Test with one team.", seq: 1 },
    topics: [{ heading: "Pilot", items: [{ kind: "verify", label: "Scope", text: "Pending", seq: 2 },
      { kind: "action", label: "Lee", text: "Collect results", seq: 3 }] },
      { heading: "Budget", layout: "timeline", items: [{ label: "Cost", text: "No increase", seq: 4 }] }] };
  for (const [output, verify, actions] of [["simplified", "待核实", "会后跟进"], ["english", "To verify", "Follow-up"]]) {
    const data = { notes, output, elapsedMs: 50000, pauses: [], times: [20000, 30000, 40000], overviewMs: 10000 };
    const markup = renderToStaticMarkup(createElement(MeetingRecapCard, { theme, layout: layouts, item: { data } }));
    const text = markup.replace(/<[^>]+>/g, "");
    assert.match(text, /Start small.*Test with one team.*00:00:10/);
    assert.ok(text.includes(verify) && text.includes(actions));
    assert.match(text, /Scope.*Pending.*00:00:20.*Cost.*No increase.*00:00:40.*Lee.*Collect results.*00:00:30/);
  }
});

test("connection settings omit Minutes even when the host has saved its configuration", () => {
  const client = new QueryClient();
  client.setQueryData(["assistants", "", "mail-settings", "host"], { connections: [] });
  const connected = { kind: "connected", account: "Demo", revision: "19f7fbee-c17f-4055-b82b-760836ff9f90" };
  for (const minutes of [connected, { kind: "starting" }, { kind: "connect" }]) {
    client.setQueryData(["connect-apps", "host"], { minutes, composio: connected });
    const markup = renderWith(client, ConnectSettings, { theme, hostId: "host", mailInitially: false });
    const text = markup.replace(/<[^>]+>/g, "");
    assert.ok(!text.includes("connectMinutesDescription"), text);
    assert.ok(text.includes("ComposioconnectConnectedconnectDetailsconnectComposioDescription"), text);
  }
  client.clear();
});

test("GitHub events use the shared multiselect and toggle without closing", () => {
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

test("event editor and chat show the same choices and connection actions are independent", () => {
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
    const render = (component, extra) => renderWith(client, component, { ...props, ...extra });
    assert.ok(render(EventTaskEditor, { task }).includes(names));
    assert.ok(render(DialogReviewContent, { t, draft: { kind: "event-task.change", action: "create", after: task } }).includes(names));
    pressHandlers.clear();
    const html = render(EventTaskList);
    const waiting = html.indexOf(t("eventWaiting"));
    assert.ok(waiting >= 0 && waiting < html.indexOf(t("eventConnect")));
    for (const label of ["demo/repo", t("eventWebhook")]) {
      const find = (action) => [...pressHandlers].find(([name]) => name?.includes(label) && name.includes(t(action)))[1];
      find("eventConnect")();
      find("edit")();
    }
    assert.deepEqual(actions, ["connect demo", "demo", "connect signal", "signal"]);
  }
});

const meetingProps = { theme, layout: layouts, agentId: "agent", host: { id: "host" }, item: { data: { id: "demo" } } };
const meetingKey = ["minutes", "agent", "demo", "host"];

function meetingClients(t, delivery) {
  const sdk = stubs["@getpaseo/plugin/client"];
  t.mock.method(sdk, "useSubscription", (_, input, listener) => {
    assert.equal(input.agentId, "agent");
    const sent = require("react").useRef(false);
    if (delivery.id && !sent.current && !input.id) {
      sent.current = true;
      listener({ id: delivery.id });
    }
    const [step, advance] = useState(0);
    if (step + 1 < delivery.statuses.length) advance(step + 1);
    return { status: delivery.statuses[step] };
  });
  const ui = { ...stubs["@getpaseo/plugin/client/ui"], ComposerPill: ({ label }) => createElement("button", {}, label) };
  const { registerMeetingConsole } = loadPlugin({ ...stubs, "@getpaseo/plugin/client/ui": ui });
  return () => {
    let Entry;
    const registration = registerMeetingConsole({ addComposerPillItem(item) { Entry = item.Component; return () => {}; } }, cache);
    const render = () => renderToStaticMarkup(createElement(Entry, meetingProps));
    return { render, card: () => renderWith(cache, registration.Card, meetingProps), mount: () => mount(render) };
  };
}

test("each client keeps chat controls until its matching live meeting pill mounts", t => {
  const delivery = { statuses: ["live"] };
  const client = meetingClients(t, delivery);
  for (const key of ["demo", "other"]) cache.setQueryData(["minutes", "agent", key, "host"], {
    id: key, state: "active", local: true, mode: "called", elapsedMs: 1000, audio: {}, gaps: [], language: { output: "original" },
  });
  const first = client(), second = client();
  assert.equal(second.mount().html, "");
  assert.match(second.card(), /minutesEnd.*minutesPause/);
  delivery.id = "demo";
  const live = first.mount();
  assert.match(live.html, /meeting-pill-time/);
  assert.equal(first.card(), "");
  assert.match(second.card(), /minutesEnd.*minutesPause/);
  live.unmount();
  for (const end of [["connecting", "live"], ["closed"], ["connecting"], ["error"]]) {
    delivery.statuses = ["live", "live", ...end];
    assert.equal(first.mount().html, "");
    assert.match(first.card(), /minutesEnd.*minutesPause/);
  }
  delivery.statuses = ["live"];
  delivery.id = "other";
  const other = first.mount();
  assert.match(first.card(), /minutesEnd.*minutesPause/);
  other.unmount();
  delivery.statuses = ["connecting", "connecting", "live"];
  delivery.id = "demo";
  const recovered = first.mount();
  assert.equal(first.card(), "");
  recovered.unmount();
  assert.match(first.card(), /minutesEnd.*minutesPause/);
  for (const expired of [null, { state: "cancelled" }]) {
    cache.setQueryData(meetingKey, expired);
    assert.equal(first.card(), "");
  }
});

test("the composer shows a single owner meeting with elapsed time visible before a long title", t => {
  const createClient = meetingClients(t, { statuses: ["live"], id: "demo" });
  const client = createClient();
  function render(state, extra = {}) {
    cache.setQueryData(meetingKey, {
      title: "Quarterly inventory and purchasing review", state, elapsedMs: 3732000, ...extra,
    });
    return client.render();
  }
  for (const state of ["active", "paused"]) {
    assert.match(render(state), /<span data-testid="meeting-pill-time">01:02:12<\/span> .*Quarterly/);
  }
  const recap = { hasText: true };
  for (const listener of ["starting", "listening"]) assert.match(render("done", { recap, listener }), /meetingReading/);
  assert.match(render("done", { recap, listener: "finished" }), /meetingWriting/);
  assert.match(render("done", { recap, listener: "interrupted", canReconnect: true }), /minutesResumeNotes/);
  assert.equal(render("done", { recap, listener: "interrupted", canReconnect: false }), "");
  assert.equal(render("done", { recap, listener: "finished", published: true }), "");
  assert.equal(render("done", { recap: { hasText: false } }), "");
  assert.equal(render("done"), "");
  assert.equal(render("cancelled"), "");
});

test("meeting progress follows source checks, speech, stopping and recap generation", () => {
  const client = new QueryClient();
  const render = (state, { backlog = 0, gaps = [], consoleState, ...extra } = {}) => {
    client.setQueryData(meetingKey, {
      state, connected: true, local: true, name: "Bot", environment: "offline", mode: "called", elapsedMs: 1000,
      language: { output: "original" }, audio: { mic: "speaking", backlog }, gap: !!gaps.length, gaps, ...extra,
    });
    return renderWith(client, MeetingCard, { ...meetingProps, consoleState });
  };
  for (const state of ["draft", "active", "paused", "checking", "stopping"]) {
    assert.equal(render(state, { consoleState: "visible" }), "");
  }
  assert.match(render("done", {
    consoleState: "visible", listener: "finished", recap: { hasText: true, output: "original", pauses: [], elapsedMs: 5000 },
  }), /minutesTailRead/);
  client.setQueryData(["meeting-latest", "agent", "demo"], { text: "预算调整", source: "system", elapsedMs: 9000 });
  const compact = render("active", { id: "demo" }).replace(/<[^>]+>/g, "");
  assert.match(compact, /预算调整/);
  assert.doesNotMatch(compact, /meetingOtherSide|00:09/);
  const devices = (mic, system) => render("active", {
    host: "Studio Mac", device: "USB Mic", environment: system ? "online" : "offline",
    audio: { mic, system, output: "Desk speakers", backlog: 0 },
  });
  const online = devices("speaking", "quiet");
  assert.match(online, /USB Mic.*Desk speakers/);
  const visible = online.replace(/<[^>]+>/g, "");
  assert.match(visible, /minutesRecording.*00:01.*minutesCalled.*USB Mic.*minutesLiveTitle.*meetingExpand.*minutesEnd.*minutesPause/);
  assert.doesNotMatch(visible, /minutesMode|00:00:01/);
  assert.doesNotMatch(online, /Studio Mac|meetingSpeaking|meetingQuiet/);
  assert.doesNotMatch(devices("quiet"), /Desk speakers/);
  assert.match(devices("quiet", "recovering"), /meetingRecovering/);
  assert.match(render("checking"), /aria-label="minutesChecking"/);

  for (const [state, backlog] of [["paused", 240], ["active", 240], ["active", 0], ["active", 12000]]) {
    assert.doesNotMatch(render(state, { backlog }), /meetingRecognizing/);
  }
  assert.match(render("stopping"), /aria-label="minutesStopCheck"/);
  assert.doesNotMatch(render("stopFailed"), /minutesStopCheck/);
  assert.match(render("processing"), /aria-label="minutesProcessing"/);
  const recap = (listener, hasText = true, published = false) => render("done", {
    listener, published, recap: { hasText, output: "original", pauses: [], elapsedMs: 5000 },
  });
  for (const state of ["starting", "listening"]) assert.match(recap(state), /aria-label="minutesTail"/);
  assert.match(recap("finished"), /aria-label="minutesTailRead"/);
  for (const markup of [recap("interrupted"), recap("finished", false), recap("finished", true, true), recap(undefined)]) {
    assert.doesNotMatch(markup, /minutesTail/);
  }
  const gaps = Array.from({ length: 32 }, (_, i) => ({ source: "mic", from: i * 1000, to: i * 1000 + 300 }));
  const many = render("active", { gaps });
  assert.match(many, /meetingGapDetails/);
  assert.doesNotMatch(many, /00:00:31/);
  client.clear();
});

test("live and final transcript rows pair time and speech with accessible audio icons", () => {
  const client = new QueryClient();
  for (const state of ["active", "done"]) {
    const meeting = { local: true, state, connected: true, transcriptAvailable: true, audio: { backlog: 200 } };
    const lines = [
      { seq: 1, source: "system", elapsedMs: 10, text: "什么时候上线" },
      { seq: 2, source: "mic", elapsedMs: 1100, text: "周五" },
    ];
    client.setQueryData(["minutes-transcript", "agent", "demo", state === "done", undefined], {
      meeting, transcript: { lines, partial: { text: "还要测试", source: "mic", elapsedMs: 2000 } },
    });
    const html = renderWith(client, Transcript, { theme, meeting, agentId: "agent", id: "demo", inline: state === "active", close() {} });
    const visible = html.replace(/<[^>]+>/g, "");
    assert.match(visible, /00:00.*什么时候上线.*00:01.*周五/);
    assert.doesNotMatch(html, /meetingOtherSide|meetingMySide|meetingRecognizing/);
    assert.equal(visible.includes("meetingBack"), state === "active");
    assert.match(html, /aria-label="meetingSystem".*什么时候上线.*aria-label="meetingMic".*周五/);
    assert.doesNotMatch(html, /meetingCorrection/);
    assert.equal(html.includes("还要测试"), state === "active");
  }
  client.clear();
});

test("a small upward scroll holds the transcript until the reader returns to the bottom", t => {
  const client = new QueryClient();
  const meeting = { state: "active", connected: true };
  client.setQueryData(["minutes-transcript", "agent", "demo", false, undefined], {
    meeting, transcript: { lines: [{ seq: 1, elapsedMs: 0, text: "Hello" }] },
  });
  let viewer;
  let jumps = 0;
  t.mock.method(stubs["@getpaseo/plugin/client/ui"], "ScrollView", props => {
    viewer = props;
    props.ref.current = { scrollToEnd() { jumps++; } };
    return null;
  });
  const { Transcript } = loadPlugin();
  const scroll = y => viewer.onScroll({ nativeEvent: {
    contentSize: { height: 600 }, layoutMeasurement: { height: 200 }, contentOffset: { y },
  } });
  renderWith(client, Transcript, { theme, meeting, agentId: "agent", id: "demo", close() {} });
  scroll(384);
  viewer.onContentSizeChange(300, 660);
  viewer.onLayout();
  assert.equal(jumps, 0);
  scroll(400);
  viewer.onContentSizeChange(300, 700);
  assert.equal(jumps, 1);
  client.clear();
});

function reviewRenderer(t, data) {
  const client = new QueryClient();
  t.after(() => client.clear());
  return status => {
    client.setQueryData(["obsidian-review", "host", "agent", data.id], status);
    const html = renderWith(client, ObsidianReview, { theme, layout: layouts, agentId: "agent", host: { id: "host" }, item: { data } });
    return html.replace(/<[^>]*>/g, "");
  };
}

test("Composio reviews show the account, tool and arguments before confirmation", t => {
  const change = { operation: "composio", account: "demo@example.test", tool: "SLACK_POST_MESSAGE", args: '{"text":"Hello team"}' };
  const render = reviewRenderer(t, { id: "demo", change });
  const pending = render({ state: "pending" });
  for (const value of [change.account, change.tool, "Hello team", "obsidianConfirm", "cancel"]) assert.ok(pending.includes(value), pending);
  assert.match(render({ state: "done" }), /composioDone/);
  assert.match(render({ state: "unknown" }), /composioUnknown/);
});

test("shared review moves through the current item and summarizes each decision", t => {
  const change = recipient => ({ operation: "composio", account: "demo@example.test", tool: "COMPOSIO_MULTI_EXECUTE_TOOL",
    args: JSON.stringify({ tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: recipient } }] }) });
  const render = reviewRenderer(t, { id: "batch", change: change("one@example.test"), more: [change("two@example.test")] });
  const next = render({ state: "pending", index: 1, results: ["done"] });
  assert.match(next, /2 \/ 2/);
  assert.match(next, /two@example.test.*mailConfirmSend/);
  assert.doesNotMatch(next, /one@example.test/);
  const receipt = render({ state: "done", index: 2, results: ["done", "cancelled"] });
  assert.match(receipt, /one@example.test.*reviewItemConfirmed.*two@example.test.*reviewTaskSkipped/);
  assert.doesNotMatch(receipt, /obsidianConfirm/);
});
