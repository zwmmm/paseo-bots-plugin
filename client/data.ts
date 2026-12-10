import { useRpc, useSubscription, useTranslation, type PluginClientContext, type PluginHostSummary } from "@getpaseo/plugin/client";
import { QueryClient, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { TurboModuleRegistry, type TurboModule } from "react-native";
import type { z } from "zod";
import { assistantChanges, assistantRpc, type ChangeTarget } from "../shared/bots";
import { messages } from "./strings";
import { createSidebarOrder } from "./sidebar-order";

const listKey = ["assistants", "list"];
const changeKey = ["assistants", "change"];
const listStorageKey = "personal-assistants:list:v1";
const orderStorageKey = "personal-assistants:sidebar-order:v1";
const listSnapshot = assistantRpc.output.pick({ bots: true, registeredHostIds: true }).required();
const storage = globalThis as typeof globalThis & {
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
};
type ChangeInput = z.input<typeof assistantRpc.input>;
type Invoke = (input: ChangeInput) => Promise<z.output<typeof assistantRpc.output>>;
const runtimeKey = Symbol.for("personal-assistants.client.v1");
const orderRuntimeKey = Symbol.for("personal-assistants.sidebar-order.v1");
const app = globalThis as typeof globalThis & {
  [orderRuntimeKey]?: ReturnType<typeof createSidebarOrder>; [runtimeKey]?: {
  sources: Map<string, Invoke>;
  cache: QueryClient;
} };
// Paseo evaluates a separate bundle for each host in the same app. Share the list
// and the host-bound RPC callbacks when Paseo switches sidebar contributions.
const { sources, cache: sharedCache } = app[runtimeKey] ??= { sources: new Map<string, Invoke>(), cache: createAssistantCache() };

interface NativeOrderStorage extends TurboModule {
  multiGet(keys: string[], callback: (errors?: unknown[], values?: [string, string | null][]) => void): void;
  multiSet(values: [string, string][], callback: (errors?: unknown[]) => void): void;
}

// Native Paseo bundles AsyncStorage. Use its registered module without adding a second copy.
const nativeOrderStorage = () => TurboModuleRegistry?.get<NativeOrderStorage>("RNCAsyncStorage");
export const sidebarOrder = app[orderRuntimeKey] ??= createSidebarOrder({
  async exclusive(work) {
    const locks = storage.localStorage && globalThis.navigator?.locks;
    return locks ? locks.request(orderStorageKey, work) : work();
  },
  async read() {
    if (storage.localStorage) return storage.localStorage.getItem(orderStorageKey);
    const native = nativeOrderStorage();
    if (!native) return null;
    return new Promise((resolve, reject) => native.multiGet([orderStorageKey], (errors, values) => {
      if (errors?.length) reject(new Error("OPERATION_FAILED"));
      else resolve(values?.[0]?.[1] ?? null);
    }));
  },
  async write(value) {
    if (storage.localStorage) {
      storage.localStorage.setItem(orderStorageKey, value);
      return;
    }
    const native = nativeOrderStorage();
    if (!native) throw new Error("OPERATION_FAILED");
    await new Promise<void>((resolve, reject) => native.multiSet([[orderStorageKey, value]], (errors) => {
      if (errors?.length) reject(new Error("OPERATION_FAILED"));
      else resolve();
    }));
  },
});

export function useSidebarOrder() {
  useEffect(() => {
    void sidebarOrder.load();
    const synchronize = (event: StorageEvent) => {
      if (event.key === orderStorageKey || event.key === null) void sidebarOrder.refresh().catch(() => {});
    };
    globalThis.addEventListener?.("storage", synchronize);
    return () => globalThis.removeEventListener?.("storage", synchronize);
  }, []);
  return useSyncExternalStore(sidebarOrder.subscribe, sidebarOrder.get, sidebarOrder.get);
}

function createAssistantCache() {
  const cache = new QueryClient();
  cache.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" ||
      event.query.queryKey.length !== listKey.length || !listKey.every((key, index) => event.query.queryKey[index] === key)) return;
    const list = cache.getQueryData<AssistantResult>(listKey);
    if (!list?.bots || !list.registeredHostIds?.length) return;
    const bots = list.bots.map(({ id, name, portrait, color, primary, agentId, hostId, hostLabel, offline }) =>
      ({ id, name, portrait, color, primary, agentId, hostId, hostLabel, offline, role: "" }));
    try {
      storage.localStorage?.setItem(listStorageKey, JSON.stringify({ bots, registeredHostIds: list.registeredHostIds }));
    } catch { /* The in-memory list still works when local storage is unavailable. */ }
  });
  return cache;
}

function readAssistantSnapshot(hostId: string) {
  try {
    const raw = storage.localStorage?.getItem(listStorageKey);
    if (!raw) return;
    const snapshot = listSnapshot.safeParse(JSON.parse(raw));
    if (snapshot.success && snapshot.data.registeredHostIds.includes(hostId)) return snapshot.data;
  } catch { /* A missing or invalid snapshot is a cold start. */ }
}

export function connectAssistantHost(client: PluginClientContext) {
  let hostId: string | undefined;
  let disposed = false;
  const invoke: Invoke = (input) => client.rpc(assistantRpc, input);
  void client.paseo?.hosts.list().then(({ self }) => {
    if (disposed) return;
    hostId = self.serverId;
    sources.set(hostId, invoke);
    void refresh(sharedCache, "list");
  }).catch(() => {});
  return {
    cache: sharedCache,
    disconnect() {
      disposed = true;
      if (hostId && sources.get(hostId) === invoke) sources.delete(hostId);
    },
  };
}

function refresh(cache: QueryClient, target: ChangeTarget) {
  const list = { queryKey: listKey };
  if (target === "list") return cache.invalidateQueries(list);
  const area = target.area === "profile" ? "details" : target.area;
  const scope = ["assistants", target.id, area];
  const detail = cache.invalidateQueries({ queryKey: target.hostId ? [...scope, target.hostId] : scope });
  if (target.area === "tasks") {
    const eventScope = ["assistants", target.id, "event-tasks"];
    return Promise.all([detail, cache.invalidateQueries({ queryKey: target.hostId ? [...eventScope, target.hostId] : eventScope })]);
  }
  if (target.area !== "profile") return detail;
  const cards = ["mail-card", target.id];
  return Promise.all([detail, cache.invalidateQueries(list),
    cache.invalidateQueries({ queryKey: target.hostId ? [...cards, target.hostId] : cards })]);
}

export function useAssistantChanges() {
  const cache = useQueryClient();
  return useSubscription(assistantChanges, {}, ({ target }) => {
    void refresh(cache, target);
  }).status === "live";
}

export function assistantErrorKey(code: string) {
  switch (code) {
    case "MCP_INVALID": return "mcpInvalid";
    case "MCP_INVALID_URL": return "mcpUrlHint";
    case "MCP_INVALID_COMMAND": return "mcpCommandHint";
    case "MCP_INVALID_ARGS": return "mcpArgsHint";
    case "MCP_INVALID_ACCESS": return "mcpInvalidAccess";
    case "MCP_HOST_ENV_MISSING": return "mcpHostEnvMissing";
    case "MCP_LOOPBACK_PROXY": return "mcpLoopbackProxy";
    case "MCP_CONFLICT": return "mcpConflict";
    case "MCP_CWD_UNVERIFIED": return "mcpUnverifiedChat";
    case "MCP_OPEN_FAILED": return "mcpOpenFailed";
    case "MCP_REOPEN_FAILED": return "mcpReopenFailed";
    case "MCP_PROVIDER_UNSUPPORTED": return "mcpUnsupported";
    case "MAIL_REFERENCE_EXPIRED": return "mailReferenceExpired";
    case "MAIL_WRITE_AUTH_REQUIRED": return "mailWriteAuth";
    case "MAIL_TRASH_UNAVAILABLE": return "mailTrashUnavailable";
    case "MAIL_SINGLE_FOLDER_REQUIRED": return "mailSingleFolder";
    case "MAIL_CONNECTION_NOT_FOUND": return "mailAccountUnavailable";
    case "MAIL_PERMISSION_DENIED": return "mailAccessDenied";
    case "MAIL_CONNECTION_EXISTS": return "mailAlreadyConnected";
    case "MAIL_CONNECTION_CHANGED": return "mailChanged";
    case "MAIL_MICROSOFT_NOT_CONFIGURED": return "mailMicrosoftMissing";
    case "MAIL_ACCOUNT_MISMATCH": return "mailAccountMismatch";
    case "MAIL_REAUTHORIZE": return "mailReauthorize";
    case "MAIL_RECONNECTING": return "mailReconnecting";
    case "MAIL_RATE_LIMITED": return "mailReconnecting";
    case "MAIL_CONNECTION_FAILED": return "mailConnectionFailed";
    case "MAIL_ORGANIZATION_BLOCKED": return "mailOrgBlocked";
    case "MAIL_AUTH_DECLINED": return "mailDeclined";
    case "MAIL_CODE_EXPIRED": return "mailExpired";
    case "MAIL_FOLDER_NOT_FOUND": return "mailFolderMissing";
    case "MAIL_CONTENT_UNAVAILABLE": return "mailContentUnavailable";
    case "MAIL_ACCESS_SHARED": return "mailAccessShared";
    case "MAIL_EXEMPTION_CHANGED": return "mailReviewExemptionChanged";
    case "MAIL_DEFAULT_CHANGED": return "mailDefaultChanged";
    case "MAIL_DEFAULT_UNAVAILABLE": return "mailDefaultUnavailable";
    case "MAIL_DEFAULT_CONFLICT": return "mailDefaultConflict";
    case "MAIL_DRAFT_NOT_FOUND":
    case "MAIL_SEND_REVIEW_REQUIRED": return "mailReviewAgain";
    case "MAIL_SEND_REJECTED": return "mailSendRejected";
    case "MAIL_SEND_NOT_AUTHORIZED": return "mailSendDenied";
    case "MAIL_DRAFT_CANCELLED": return "mailDraftCancelled";
    case "MAIL_SEND_RESULT_UNKNOWN": return "mailSendUnknown";
    case "EVENT_TASK_CHANGED": return "eventChanged";
    case "EVENT_RECEIVER_UNAVAILABLE": return "eventReceiverUnavailable";
    case "TRIGGER_CHANGED": return "hubNeedsReview";
    case "ALREADY_BOUND": return "hubAlreadyBound";
    case "HUB_NOT_CONNECTED": return "hubNotConnected";
    case "BOT_EXECUTION_UNAVAILABLE": return "hubExecutionUnavailable";
    case "TRIGGER_NOT_AVAILABLE": return "hubTriggerUnavailable";
    case "TARGET_MISMATCH": return "hubTargetMismatch";
    case "PRIMARY_ASSISTANT": return "updateAssistantHost";
    case "ASSISTANT_BUSY": return "assistantBusy";
    case "BOT_AGENT_UNAVAILABLE": return "botAgentUnavailable";
    case "BOT_PROVIDER_UNAVAILABLE": return "botProviderUnavailable";
    case "BOT_PROFILE_UNAVAILABLE": return "agentProfileUnavailable";
    case "BOT_MODEL_UNAVAILABLE": return "botModelUnavailable";
    case "BOT_THINKING_UNAVAILABLE": return "botThinkingUnavailable";
    case "BOT_MODE_UNAVAILABLE": return "botModeUnavailable";
    case "BOT_OPTIONS_UNAVAILABLE": return "botOptionsUnavailable";
    case "SKILL_USER_OWNED": return "userSkill";
    case "MEMORY_CONFLICT": return "stale";
    case "MEMORY_ID_REQUIRED": return "stale";
    case "INVALID_EXPIRES_AT": return "invalidExpiresAt";
    case "BOT_IMPORT_EXPIRED": return "reviewImportExpired";
    case "REVIEW_NO_CHANGES": return "reviewNoChanges";
    case "TASK_PROMPT_REQUIRED": return "reviewTaskPromptRequired";
    case "TASK_CADENCE_UNSUPPORTED": return "reviewInvalidTiming";
    case "SKILL_EXISTS": return "duplicate";
    case "INVALID_SKILL_SOURCE":
    case "NO_SKILLS_FOUND":
    case "AMBIGUOUS_SKILL_SOURCE":
    case "INVALID_SKILL_RESOURCE": return "sourceError";
    case "TASK_AGENT_UNAVAILABLE": return "scheduleAgentUnavailable";
    case "SCHEDULE_EXPLICIT_MODEL_REQUIRED": return "scheduleExplicitModelRequired";
    case "SCHEDULE_HOST_MODEL_REFERENCE_UNSUPPORTED": return "scheduleModelReferenceUnavailable";
    case "TASK_MODE_REQUIRED": return "selectSchedulePermissions";
  }
  if (code.startsWith("SCHEDULE_HOST_")) return "taskUnavailable";
  return code.endsWith("_NOT_FOUND") ? "stale" : "failed";
}

export function useAssistantData(live = false) {
  const invoke = useRpc(assistantRpc);
  const { t, locale } = useTranslation(messages);
  const cache = useQueryClient();
  const [error, setError] = useState("");
  const call = useCallback(async (input: Parameters<typeof invoke>[0]) => {
    const owner = "hostId" in input && input.hostId ? sources.get(input.hostId) : undefined;
    const result = await (owner ?? invoke)(input);
    if (result.error) throw new Error(result.error);
    return result;
  }, [invoke]);
  function label(error: unknown) {
    return t(assistantErrorKey(error instanceof Error ? error.message : ""));
  }
  const mutation = useMutation({ mutationKey: changeKey, mutationFn: call, async onSuccess({ bot }, input) {
    if (input.op !== "update" || !input.hostId || !bot) return;
    const { name, portrait, color } = bot;
    await cache.cancelQueries({ queryKey: listKey });
    cache.setQueryData<AssistantResult>(listKey, (previous) => previous?.bots && ({ ...previous,
      bots: previous.bots.map((item) => item.id === input.id && item.hostId === input.hostId
        ? { ...item, name, portrait, color } : item),
    }));
  } });
  async function change(input: Parameters<typeof invoke>[0]) {
    setError("");
    try {
      const result = await mutation.mutateAsync(input);
      if (input.op === "delete") {
        await cache.cancelQueries({ queryKey: listKey });
        cache.setQueryData<AssistantResult>(listKey, (previous) => previous && ({ ...previous,
          bots: previous.bots?.filter((bot) => bot.id !== input.id || bot.hostId !== input.hostId),
        }));
        void refresh(cache, "list");
      } else if (input.op === "update") {
        void refresh(cache, { id: input.id, hostId: input.hostId, area: "profile" });
      } else if (!live || ("hostId" in input && input.hostId && sources.has(input.hostId))) {
        // A write can target a different host from the component's event subscription.
        switch (input.op) {
          case "create": void refresh(cache, "list"); break;
          case "memory": await refresh(cache, { id: input.id, hostId: input.hostId, area: "details" }); break;
          case "skills":
            if (input.change.action !== "preview") await refresh(cache, { id: input.id, hostId: input.hostId, area: "skills" });
            break;
          case "tasks": await refresh(cache, { id: input.id, hostId: input.hostId, area: "tasks" }); break;
        }
      }
      return result;
    } catch (failure) {
      if (!live && failure instanceof Error && failure.message === "MEMORY_CONFLICT" && input.op === "memory") {
        await refresh(cache, { id: input.id, area: "details" });
      }
      setError(label(failure));
      return null;
    }
  }
  return { call, change, label, error, setError, pending: mutation.isPending, pendingInput: mutation.isPending ? mutation.variables : undefined, t, locale };
}

export type AssistantData = ReturnType<typeof useAssistantData>;
export type AssistantResult = Awaited<ReturnType<AssistantData["call"]>>;

export async function fetchAssistantList(calls: ReadonlyMap<string, Invoke>, hosts: readonly PluginHostSummary[], previous?: AssistantResult): Promise<AssistantResult> {
  const knownHostIds = hosts.map(({ serverId }) => serverId).filter(Boolean);
  const responses = await Promise.all([...calls].sort(([a], [b]) => a.localeCompare(b)).map(async ([hostId, invoke]) => {
    try {
      const result = await invoke({ op: "list", knownHostIds });
      if (!result.bots) throw new Error(result.error ?? "OPERATION_FAILED");
      return { hostId, result };
    } catch (error) {
      return { hostId, error };
    }
  }));
  const success = responses.flatMap(({ hostId, result }) => result ? [{ hostId, result }] : []);
  if (!success.length) throw responses[0]?.error ?? new Error("OPERATION_FAILED");
  const registered = new Set(success.flatMap(({ hostId, result }) => result.registeredHostIds ?? [hostId]));
  const hostIds = new Set([...knownHostIds, ...registered]);
  const reachableHostIds: string[] = [];
  const failedHosts: NonNullable<AssistantResult["failedHosts"]> = [];
  const bots = [...hostIds].flatMap((id) => {
    const isReachable = (response: (typeof success)[number]) =>
      response.hostId === id || response.result.reachableHostIds?.includes(id);
    const fresh = success.find(({ hostId }) => hostId === id) ?? success.find(isReachable);
    const host = hosts.find(({ serverId }) => serverId === id);
    if (fresh) {
      reachableHostIds.push(id);
      return (fresh.result.bots ?? []).filter((bot) => (bot.hostId ?? fresh.hostId) === id);
    }
    const failure = success.flatMap(({ result }) => result.failedHosts ?? []).find((item) => item.id === id);
    if (failure || responses.some((response) => response.hostId === id && "error" in response)) {
      failedHosts.push({ id, label: host?.label ?? failure?.label ?? id });
    }
    const snapshot = previous?.bots?.filter((bot) => bot.hostId === id) ?? [];
    const cached = snapshot.length || previous?.registeredHostIds?.includes(id) ? snapshot
      : success.flatMap(({ result }) => result.bots?.filter((bot) => bot.hostId === id) ?? []);
    return [...new Map(cached.map((bot) => [bot.id, { ...bot, offline: true, running: false, waiting: false }])).values()];
  });
  return { bots, reachableHostIds, registeredHostIds: [...registered], failedHosts };
}

export function useAssistantList(data: AssistantData, hostId: string, hosts: readonly PluginHostSummary[]) {
  const cache = useQueryClient();
  const pending = useMutationState({ filters: { mutationKey: changeKey, status: "pending" },
    select: (mutation) => mutation.state.variables as ChangeInput | undefined });
  const query = useQuery({
    queryKey: listKey,
    initialData: () => readAssistantSnapshot(hostId),
    queryFn: () => {
      const calls = new Map([...sources].filter(([id]) => hosts.some((host) => host.serverId === id && host.status === "online")));
      if (!calls.has(hostId)) calls.set(hostId, data.call);
      return fetchAssistantList(calls, hosts, cache.getQueryData(listKey));
    },
    retry: 3,
    refetchInterval: 15_000,
  });
  const list = useMemo(() => {
    if (!query.data?.bots || !pending.some((input) => input?.op === "update")) return query.data;
    const bots = query.data.bots.map((bot) => {
      const edit = pending.findLast((input) => input?.op === "update" && input.id === bot.id && input.hostId === bot.hostId);
      if (edit?.op !== "update") return bot;
      return { ...bot, name: edit.profile.name?.trim() || bot.name,
        portrait: edit.profile.portrait ?? bot.portrait, color: edit.profile.color ?? bot.color };
    });
    return { ...query.data, bots };
  }, [pending, query.data]);
  return { ...query, data: list };
}
