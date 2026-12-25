import { useSidebarComposer } from "./sidebar-host";
import { useComposer, useTranslation, type PluginComposer, type PluginComposerItemProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import type { z } from "zod";
import { BOT_METADATA_KEY } from "../shared/bots";
import { BOT_DELEGATION_ATTACHMENT, DELEGATION_BOT_KEY, DELEGATION_SELECTION_KEY, delegationSelection,
  delegationStarted } from "../shared/delegation";
import { messages } from "./strings";
import { Button, NoticeCard, UiMetrics } from "./ui";

export function DelegationComposerItem({ layout }: PluginComposerItemProps) {
  const composer = useComposer();
  return !layout.compact && layout.platform === "web" ? <SyncDelegationAttachment composer={composer} /> : null;
}

export function CompactDelegationComposer() {
  const composer = useSidebarComposer({ focused: true });
  return composer ? <SyncDelegationAttachment composer={composer} /> : null;
}

function SyncDelegationAttachment({ composer }: { composer: PluginComposer }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const previous = useRef<string | undefined>(undefined);

  useEffect(() => {
    const ownerId = composer.agent.metadata[DELEGATION_BOT_KEY] ?? composer.agent.metadata[BOT_METADATA_KEY];
    const recorded = delegationSelection.safeParse(composer.agent.metadata[DELEGATION_SELECTION_KEY]).data;
    const selections = composer.attachments.flatMap(({ sourceId, item }) => {
      if (sourceId !== BOT_DELEGATION_ATTACHMENT) return [];
      if (composer.context !== "agent" || ownerId === item.id) {
        composer.removeAttachment({ sourceId, itemId: item.id });
        toast.error(t(composer.context !== "agent" ? "delegationExistingChat" : "delegationSelf"));
        return [];
      }
      return [{ id: item.id, name: item.title.slice(1) }];
    });
    const selected = selections.at(-1);
    for (const { id } of selections.slice(0, -1)) {
      composer.removeAttachment({ sourceId: BOT_DELEGATION_ATTACHMENT, itemId: id });
    }
    if (selected?.id === previous.current) return;
    previous.current = selected?.id;
    if (selected && (selected.id !== recorded?.id || selected.name !== recorded.name)) {
      void composer.setMetadata({ [DELEGATION_SELECTION_KEY]: selected }).catch(() => toast.error(t("delegationUnavailable")));
    }
    requestAnimationFrame(() => void composer.focus().catch(() => undefined));
  }, [composer, t, toast]);
  return null;
}

export function DelegationStarted({ item, theme, layout, openRun }: PluginTimelineItemProps<z.infer<typeof delegationStarted>> & {
  openRun(agentId: string): void;
}) {
  const { t } = useTranslation(messages);
  return <UiMetrics compact={layout.compact || layout.platform !== "web"}>
    <NoticeCard theme={theme} testID="bot-delegation-started" icon="Bot" title={t("delegationStarted", { name: item.data.name })}
      action={<Button theme={theme} label={t("delegationViewRun")} icon="ArrowUpRight" onPress={() => openRun(item.data.agentId)} />} />
  </UiMetrics>;
}
