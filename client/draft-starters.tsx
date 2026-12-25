import { useSidebarRpc } from "./sidebar-host";
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { starterRpc } from "../shared/starters";
import { subscribeToAgentFocus } from "./bot-shortcuts";
import { StarterChat } from "./starter-chat";

// Paseo Desktop and Web has no timeline in a draft. Only use the empty sibling above its composer.
function draftSpace(hostId: string) {
  const route = globalThis.location?.pathname.match(/^\/h\/([\w-]+)\/workspace\/([\w-]+)/);
  if (!route || route[1] !== hostId || !globalThis.document) return null;
  const deck = document.querySelector(`[data-testid="workspace-deck-entry-${route[1]}:${route[2]}"]`);
  const pills = deck?.querySelectorAll<HTMLElement>('[data-testid="composer-import-agent-pill"]');
  if (!pills) return null;
  // Cached drafts stay mounted when another tab is selected.
  const pill = Array.from(pills).find(el => el.getClientRects().length);
  const pane = pill?.closest('[data-testid^="workspace-pane-"]');
  if (!pane) return null;
  for (let node = pill?.parentElement; node && node !== pane; node = node.parentElement) {
    const space = node.previousElementSibling;
    if (!space || !node.querySelector('[data-testid="message-input-root"]')) continue;
    if (!space.querySelector('[data-testid="agent-chat-scroll"]')) return space;
    break;
  }
  return null;
}

export function DraftStarters({ theme, host, navigate }: Pick<PluginHostProps, "theme" | "host"> & { navigate(id: string): void }) {
  const space = useSyncExternalStore(subscribeToAgentFocus, () => draftSpace(host.id), () => null);
  const workspaceId = space?.closest('[data-testid^="workspace-deck-entry-"]')?.getAttribute("data-testid")?.split(":")[1];
  const invoke = useSidebarRpc(starterRpc);
  const { data } = useQuery({ queryKey: ["starter-workspace", host.id, workspaceId], enabled: !!workspaceId,
    queryFn: () => invoke({ op: "workspace", workspaceId: workspaceId! }) });
  if (!space || !workspaceId || !data?.owner) return null;
  return createPortal(<div style={{ display: "flex", flexDirection: "column", overflowY: "auto", height: "100%" }}>
    <StarterChat key={workspaceId} {...{ theme, host, navigate, workspaceId }} data={{ owner: data.owner }} />
  </div>, space);
}
