import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { ZodType } from "zod";
import type { PluginRpcContract } from "@getpaseo/plugin";
import { useComposers, useHosts, useRpc, type PluginClientContext, type PluginComposerSelector, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { subscribeToAgentFocus } from "./bot-shortcuts";
import type { installReviews } from "./reviews";

type Installation = {
  client: PluginClientContext;
  useScopes: ReturnType<typeof installReviews>["useScopes"];
  openSettings?: () => void;
  register(): () => void;
  hostId?: string;
};

// Paseo keys the entire sidebar surface by the selected installation. Keep one
// registration on Web, where the current host can be read independently.
const key = Symbol.for("personal-assistants.sidebar.v1");
const app = globalThis as typeof globalThis & {
  [key]?: { installations: Set<Installation>; listeners: Set<() => void>; remove?: () => void };
};
const sidebar = app[key] ??= { installations: new Set(), listeners: new Set() };

function notify() {
  for (const listener of sidebar.listeners) listener();
}

export function registerSidebar(installation: Installation) {
  if (!globalThis.document || !globalThis.location) return installation.register();
  sidebar.installations.add(installation);
  if (sidebar.installations.size === 1) sidebar.remove = installation.register();
  return () => {
    const owner = sidebar.installations.values().next().value === installation;
    sidebar.installations.delete(installation);
    if (owner) {
      sidebar.remove?.();
      sidebar.remove = sidebar.installations.values().next().value?.register();
    }
    notify();
  };
}

export function identifySidebarHost(installation: Installation, hostId: string) {
  installation.hostId = hostId;
  notify();
}

function subscribe(listener: () => void) {
  sidebar.listeners.add(listener);
  const stop = subscribeToAgentFocus(listener);
  return () => { sidebar.listeners.delete(listener); stop(); };
}

function currentInstallation() {
  const id = globalThis.location?.pathname.match(/^\/h\/([\w-]+)(?:\/|$)/)?.[1];
  if (id) for (const item of sidebar.installations) if (item.hostId === id) return item;
}

export function useSidebarHost(local: Installation, host: PluginSidebarItemProps["host"]) {
  const current = useSyncExternalStore(subscribe, currentInstallation, () => undefined);
  const hosts = useHosts();
  const remote = current && current !== local && hosts.find(item => item.serverId === current.hostId);
  return remote ? { active: current, host: { id: remote.serverId, label: remote.label } } : { active: local, host };
}

// SDK hooks are scoped to the installation that owns the surface.
export const SidebarClient = createContext<PluginClientContext | undefined>(undefined);

export function useSidebarRpc<I extends ZodType, O extends ZodType>(contract: PluginRpcContract<I, O>) {
  const client = useContext(SidebarClient);
  const invoke = useRpc(contract);
  return useCallback((input: Parameters<typeof invoke>[0]) => client ? client.rpc(contract, input) : invoke(input),
    [client, contract, invoke]);
}

const noSubscription = () => () => {};

export function useSidebarComposer(selector: PluginComposerSelector) {
  const client = useContext(SidebarClient);
  const [local] = useComposers(selector);
  const remote = useSyncExternalStore(client ? subscribeToAgentFocus : noSubscription,
    () => client?.composers(selector)[0], () => undefined);
  return client ? remote : local;
}
