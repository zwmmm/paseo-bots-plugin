import { useSyncExternalStore } from "react";
import * as plugin from "@getpaseo/plugin/client";
import { messages } from "./strings";

export type ShortcutTarget = "previous" | "next" | number;

// These 0.20 client capabilities are optional on the older supported hosts.
type ShortcutClient = plugin.PluginClientContext & {
  addAction?(action: { id: string; title: ReturnType<typeof messages.message>; context: "global" }): () => void;
  addKeybinding?(binding: { action: string; combo: string }): () => void;
};
const useActionHandler = (plugin as typeof plugin & {
  useActionHandler?: (action: string, handler: () => void, options: { enabled: boolean }) => void;
}).useActionHandler;

const shortcuts = [
  { id: "bot.previous", combo: "Alt+K", target: "previous", title: messages.message("shortcutPreviousBot") },
  { id: "bot.next", combo: "Alt+J", target: "next", title: messages.message("shortcutNextBot") },
  // Paseo's plugin action handler receives the action ID, so each position needs its own action.
  ...Array.from({ length: 9 }, (_, index) => {
    const position = index + 1;
    return { id: `bot.position.${position}`, combo: `Alt+B ${position}`, target: position,
      title: messages.message("shortcutBotPosition", { position }) };
  }),
] as const;

export function registerBotShortcuts(client: ShortcutClient) {
  if (!client.addAction || !client.addKeybinding || !useActionHandler) return;
  const cleanup: (() => void)[] = [];
  for (const { id, combo, title } of shortcuts) {
    cleanup.push(client.addAction({ id, title, context: "global" }),
      client.addKeybinding({ action: id, combo }));
  }
  return () => { for (const dispose of cleanup.reverse()) dispose(); };
}

function terminalFocused() {
  // Match Paseo 0.20's terminal focus detection. The plugin API has no terminal focus scope.
  return Boolean(globalThis.document?.activeElement?.closest("[data-testid='terminal-surface'], .xterm"));
}

function subscribeToFocus(update: () => void) {
  const doc = globalThis.document;
  doc?.addEventListener("focusin", update);
  doc?.addEventListener("focusout", update);
  return () => {
    doc?.removeEventListener("focusin", update);
    doc?.removeEventListener("focusout", update);
  };
}

const agentTabPrefix = "workspace-tab-agent_";

// The sidebar's composer hook only sees the installation host. For Web navigation,
// resolve a remote chat from the selected Agent tab of the current workspace.
export function readFocusedAgentKey(client?: plugin.PluginClientContext, localHostId?: string) {
  const document = globalThis.document;
  const route = globalThis.location?.pathname?.match(/^\/h\/([\w-]+)\/workspace\/([\w-]+)(?:\/|$)/);
  if (!document || !route) return;
  const [, hostId, workspaceId] = route;
  const workspace = document.querySelector(`[data-testid="workspace-deck-entry-${hostId}:${workspaceId}"]`);
  const pane = document.activeElement?.closest('[data-testid^="workspace-pane-"]');
  const scope = pane && workspace?.contains(pane) ? pane : workspace;
  const tabs = scope?.querySelectorAll('[data-testid^="workspace-tab-"][aria-selected="true"]');
  const tabId = tabs?.length === 1 ? tabs[0].getAttribute("data-testid") : null;
  if (tabId?.startsWith(agentTabPrefix)) return JSON.stringify([hostId, tabId.slice(agentTabPrefix.length)]);
  if (!tabs?.length && hostId === localHostId && workspace) {
    const layout = client?.workspaceLayout?.(workspaceId).get();
    const tab = layout?.tabs.find(item => item.id === layout.focusedTabId);
    if (tab?.panelId === "paseo/agent") return JSON.stringify([hostId, tab.params.agentId]);
  }
}

export function subscribeToAgentFocus(update: () => void) {
  const disconnect = subscribeToFocus(update);
  const document = globalThis.document;
  if (!document) return disconnect;
  const observer = document.body && typeof MutationObserver !== "undefined" ? new MutationObserver(update) : undefined;
  observer?.observe(document.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected"],
  });
  // A cached workspace can take focus before Paseo commits its new URL.
  const view: (Window & { navigation?: unknown }) | null = document.defaultView;
  const navigation = view?.navigation instanceof EventTarget ? view.navigation : undefined;
  navigation?.addEventListener("currententrychange", update);
  globalThis.addEventListener?.("popstate", update);
  return () => {
    disconnect();
    observer?.disconnect();
    navigation?.removeEventListener("currententrychange", update);
    globalThis.removeEventListener?.("popstate", update);
  };
}

function ShortcutHandler({ action, run, enabled }: { action: string; run(): void; enabled: boolean }) {
  useActionHandler?.(action, run, { enabled });
  return null;
}

export function BotShortcutHandlers({ canCycle, onSelect }: { canCycle: boolean; onSelect(target: ShortcutTarget): void }) {
  const inTerminal = useSyncExternalStore(subscribeToFocus, terminalFocused, () => false);
  return shortcuts.map(({ id, target }) => <ShortcutHandler key={id} action={id}
    enabled={!inTerminal && (typeof target === "number" || canCycle)} run={() => onSelect(target)} />);
}
