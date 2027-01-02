import { useEffect, useState } from "react";
import { useTranslation, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { messages } from "./strings";
import { ModalLoading, Status } from "./ui";

// Older hosts expose native navigation only inside a plugin screen.
// Keep unresolved requests in memory. A URL must never initiate chat creation.
let sequence = 0;
let pending: { key: string; serverId: string; target: Promise<string | undefined> } | undefined;

export type ChatNavigation = Pick<PluginSidebarItemProps, "openScreen"> & { navigation?: PluginScreenProps["navigation"] };

export function openChat({ navigation, openScreen }: ChatNavigation, serverId: string,
  target: string | Promise<string | undefined>, current: () => boolean) {
  pending = undefined;
  const visit = (agentId: string) => {
    if (navigation?.openAgent) navigation.openAgent({ agentId, serverId });
    else openScreen({ screenId: "open-chat", params: { agentId, serverId } });
  };
  if (typeof target === "string") return visit(target);
  // Skip the loading screen for quick local reads. Once mounted it owns navigation.
  let handedOff = false;
  const timer = setTimeout(() => {
    if (!current()) return;
    const key = String(++sequence);
    handedOff = true;
    pending = { key, serverId, target: target.then(id => current() ? id : undefined) };
    openScreen({ screenId: "open-chat", params: { pending: key, serverId } });
  }, 0);
  void target.then(agentId => {
    clearTimeout(timer);
    if (agentId && !handedOff && current()) visit(agentId);
  }, () => clearTimeout(timer));
}

export function OpenChat({ navigation, params, theme }: PluginScreenProps) {
  const { t } = useTranslation(messages);
  const { agentId, serverId, pending: key } = params;
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!navigation || !serverId) return;
    if (agentId) { navigation.openAgent({ agentId, serverId }); return; }
    const request = pending;
    if (!request || request.key !== key || request.serverId !== serverId) return setFailed(key);
    let active = true;
    void request.target.then(id => {
      if (!active || pending !== request) return;
      pending = undefined;
      if (id) navigation.openAgent({ agentId: id, serverId });
      else setFailed(key);
    }, () => { if (active) setFailed(key); });
    return () => { active = false; };
  }, [navigation, agentId, serverId, key]);
  if (!key) return null;
  return failed === key ? <Status theme={theme} text={t("failed")} /> : <ModalLoading theme={theme} label={t("loading")} />;
}
