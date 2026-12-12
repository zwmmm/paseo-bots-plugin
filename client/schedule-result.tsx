import { MailRow, mailDeliveryLabel } from "./mail-settings";
import { useQuery } from "@tanstack/react-query";
import { useHosts, usePaseo, useTranslation, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Markdown, Modal } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ReactNode } from "react";
import { Linking, View } from "react-native";
import type { z } from "zod";
import type { scheduledResult } from "../shared/bots";
import { useAssistantData } from "./data";
import { EventTaskEditor, useEventTasks } from "./event-tasks";
import { SchedulePermissionSettings } from "./schedule-agent";
import { messages } from "./strings";
import { Card } from "./rnr/card";
import { Button, CardTitle, Message, ModalLoading, ModalDismiss, ModalText, UiMetrics, useUiMetrics, wrapRow } from "./ui";

type Props = PluginTimelineItemProps<z.infer<typeof scheduledResult>> & {
  openScreen: PluginClientContext["openScreen"];
};

export function ScheduledResult(props: Props) {
  const { item: { data }, theme, layout } = props;
  return <UiMetrics compact={layout.compact || layout.platform !== "web"}>
    {data.state === "completed" && data.hubUrl && !data.eventTaskId
      ? <ResultCard {...{ theme, data }}>{data.text && <Markdown>{data.text}</Markdown>}</ResultCard>
      : <ScheduleNotice {...props} />}
  </UiMetrics>;
}

function ResultCard({ theme, data, divider, actions, children }: {
  theme: Props["theme"]; data: Props["item"]["data"]; divider?: number;
  actions?: ReactNode; children?: ReactNode;
}) {
  const { t, locale } = useTranslation(messages);
  const [wide, setWide] = useState(false);
  const { eventTaskId, state, hubUrl, startedAt } = data;
  const time = startedAt && new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(startedAt));
  const status = state === "completed" ? "scheduleRunSucceeded" : state === "failed" ? "scheduleRunFailed"
    : data.permissionStopped ? "scheduleRunPermission" : "schedulePermissionRequested";
  const testID = eventTaskId ? "bot-event-run-receipt" : undefined;
  const color = state === "completed" ? theme.colors.statusSuccess
    : state === "permission" ? theme.colors.statusWarning : theme.colors.statusDanger;
  const hub = hubUrl && <Button theme={theme} label={t("hubRunLink")} icon="ExternalLink"
    onPress={() => void Linking.openURL(hubUrl).catch(() => undefined)} />;
  return <Card testID={testID} accessibilityLiveRegion={eventTaskId ? "polite" : undefined}
    onLayout={({ nativeEvent }) => setWide(nativeEvent.layout.width >= 440)}
    style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0, padding: wide ? 16 : 12 }}>
    <View style={{ ...wrapRow, columnGap: 12, rowGap: 4 }}>
      <View testID={testID && testID + "-title"}
        style={{ ...wrapRow, minWidth: 0, maxWidth: "100%", columnGap: 12, rowGap: 4 }}>
        <View style={{ minWidth: 0, flexShrink: 1 }}>
          <CardTitle theme={theme} icon={state === "completed" ? "CircleCheck" : state === "permission" ? "CircleAlert" : "CircleX"} tone={color}>
            {data.name || t(eventTaskId ? "eventTaskResult" : "scheduleResult")}
          </CardTitle>
        </View>
        <ModalText theme={theme} strong color={color}>{t(status)}</ModalText>
      </View>
      {time && <View style={{ marginStart: "auto" }}><ModalText theme={theme} muted size="caption">{time}</ModalText></View>}
    </View>
    {(children || actions || hub) && <View style={{ marginTop: 12, ...(wide && { ...wrapRow, alignItems: "flex-end" }), gap: 12 }}>
      {divider && <View role="separator"
        style={{ position: "absolute", top: 0, start: 0, end: 0, borderTopWidth: 1, borderTopColor: theme.colors.border }} />}
      {children && <View testID={testID && testID + "-body"}
        style={{ gap: 4, minWidth: 0, paddingTop: divider, ...(wide && { flexBasis: 220, flexGrow: 1, flexShrink: 1 }) }}>
        {children}
      </View>}
      {(actions || hub) && <View testID={testID && testID + "-action"}
        style={{ ...wrapRow, justifyContent: "flex-end", maxWidth: "100%", alignSelf: "flex-end", marginStart: "auto" }}>{actions}{hub}</View>}
    </View>}
  </Card>;
}

function ScheduleNotice({ item: { data }, theme, layout, host, openScreen }: Props) {
  const { t, locale } = useTranslation(messages);
  const { inset } = useUiMetrics();
  const paseo = usePaseo();
  const hostId = host.id;
  const connected = useHosts().some(({ serverId, status }) => serverId === hostId && status === "online");
  const assistant = useAssistantData();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mailOpen, setMailOpen] = useState(false);
  const childDismiss = useRef<(() => void) | null>(null);
  const { botId, scheduleId, eventTaskId, runAgentId, permissionStopped } = data;
  const snapshot = useQuery({
    queryKey: ["mail-snapshot", hostId, botId, data.mailSnapshotId], retry: false, gcTime: 0,
    enabled: connected && mailOpen && !!botId && !!data.mailSnapshotId,
    queryFn: async () => (await assistant.call({ op: "mail", id: botId!, hostId,
      change: { action: "snapshot", runId: data.mailSnapshotId! } })).mail?.snapshot ?? null,
  });
  const needsMailStatus = (statuses?: string[]) => statuses?.some((status) => status === "awaiting_confirmation" || status === "queued");
  const delivery = useQuery({
    queryKey: ["mail-run-status", hostId, botId, runAgentId], retry: false,
    enabled: connected && !!botId && !!runAgentId && needsMailStatus(data.mailSendStatuses) === true,
    queryFn: async () => (await assistant.call({ op: "mail", id: botId!, hostId, change: { action: "run_status", agentId: runAgentId! } })).mail?.statuses ?? [],
    refetchInterval: (query) => !query.state.data?.length || needsMailStatus(query.state.data) ? 2000 : false,
  });
  const sendStatuses = delivery.data?.length ? delivery.data : data.mailSendStatuses;
  const noSubmission = data.mailForwardExpected && !sendStatuses?.length;
  const permission = data.state === "permission";
  const repairEvent = Boolean(eventTaskId && !permission && !runAgentId);
  const completed = data.state === "completed";
  const runs = useQuery({
    queryKey: ["schedule-run-agent", hostId, runAgentId], enabled: connected && !permission && Boolean(runAgentId), retry: false,
    queryFn: async () => (await paseo.agents.ref(runAgentId!).refresh())?.agent ?? null,
  });
  const tasks = useQuery({
    queryKey: ["assistants", botId, "tasks", hostId], enabled: connected && permission && Boolean(botId && scheduleId), retry: false,
    queryFn: () => assistant.call({ op: "tasks", id: botId!, hostId, change: { action: "list" } }),
  });
  const findTask = (entries = tasks.data?.tasks) => entries?.find((task) => task.id === scheduleId && task.status !== "completed");
  const eventTasks = useEventTasks({ data: assistant, id: botId ?? "", hostId }, connected && (permission || repairEvent) && Boolean(botId && eventTaskId));
  const task = eventTaskId ? eventTasks.data?.find(({ id }) => id === eventTaskId) : tasks.isSuccess ? findTask() : undefined;
  const action = connected && (permission || repairEvent ? botId && task?.agent : runAgentId && runs.isSuccess && runs.data);
  const detail = data.text.trim();
  const diagnostic = detail === "MCP_PROVIDER_UNSUPPORTED" ? t("mcpUnsupported")
    : detail === "MCP_RUN_FAILED" ? t("mcpRunFailed") : detail;
  const reason = data.eventConfigUnavailable ? t("eventConfigUnavailable")
    : completed ? "" : diagnostic || (permission && !(eventTaskId && permissionStopped) ? t("schedulePermissionAction") : "");
  const markdown = completed && data.text.trim() ? data.text : "";
  const leadingDivider = /^(?:[ \t]*\r?\n)*---[ \t]*\r?\n[ \t]*\r?\n(?=[\s\S]*\S)/.exec(markdown);
  const body = leadingDivider ? markdown.slice(leadingDivider[0].length) : markdown;

  async function open() {
    if ((permission || repairEvent) && eventTaskId) {
      const result = await eventTasks.refetch();
      if (result.data?.some(({ id }) => id === eventTaskId)) {
        assistant.setError("");
        setSettingsOpen(true);
      }
    } else if (permission) {
      const result = await tasks.refetch();
      if (result.isSuccess && findTask(result.data?.tasks)?.agent) {
        assistant.setError("");
        setSettingsOpen(true);
      }
    } else if (runAgentId) {
      const result = await runs.refetch();
      if (result.isSuccess && result.data) openScreen({ screenId: "open-chat", params: { agentId: runAgentId, serverId: hostId } });
    }
  }

  const button = action && <Button theme={theme}
    label={t(permission ? "viewSchedulePermissions" : repairEvent ? "eventViewTask" : "viewScheduleRun")}
    icon={permission || repairEvent ? "Settings2" : "ArrowUpRight"} disabled={tasks.isFetching || runs.isFetching || eventTasks.isFetching}
    onPress={() => void open()} />;
  const openMail = connected && data.mailSnapshotId && <Button theme={theme} label={t("mailViewOriginal")} onPress={() => setMailOpen(true)} />;
  return <>
    <ResultCard {...{ theme, data }} divider={leadingDivider ? 1 + (layout.compact ? 12 : 16) : undefined}
      actions={(button || openMail) && <>{openMail}{button}</>}>
      {(markdown || reason || permissionStopped || sendStatuses?.length || noSubmission) && <>
        {body ? <Markdown>{body}</Markdown> : reason ? <ModalText theme={theme}>{reason}</ModalText> : null}
        {sendStatuses?.map((status, index) => <ModalText key={index} theme={theme} muted>{t(mailDeliveryLabel[status])}</ModalText>)}
        {noSubmission && <ModalText theme={theme} muted>{t("mailNotSubmitted")}</ModalText>}
        {permissionStopped && <ModalText theme={theme} muted size="caption">{t("schedulePermissionsFuture")}</ModalText>}
      </>}
    </ResultCard>
    {mailOpen && <Modal open title={t("mailViewOriginal")} onOpenChange={setMailOpen}>
      <Modal.Content contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 20 }}>
        {snapshot.isPending ? <ModalLoading theme={theme} label={t("loading")} />
          : snapshot.isError || !snapshot.data ? <Message theme={theme} text={snapshot.isError ? assistant.label(snapshot.error) : t("mailContentUnavailable")} />
          : <View style={{ gap: 8 }}>
            <MailRow theme={theme} label={t("mailFrom")}>{snapshot.data.from}</MailRow>
            <MailRow theme={theme} label={t("mailSubject")}>{snapshot.data.subject || t("mailNoSubject")}</MailRow>
            {snapshot.data.receivedAt && <ModalText theme={theme} muted>{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })
              .format(new Date(snapshot.data.receivedAt))}</ModalText>}
            <ModalText theme={theme}>{snapshot.data.bodyText}</ModalText>
            {snapshot.data.truncated && <ModalText theme={theme} muted>{t("mailUnknownMatch")}</ModalText>}
          </View>}
      </Modal.Content>
    </Modal>}
    {settingsOpen && connected && botId && task?.agent && <Modal open title={t(repairEvent ? "eventViewTask" : "schedulePermissions")}
      onOpenChange={(visible) => {
        if (visible) return;
        if (childDismiss.current) childDismiss.current();
        else setSettingsOpen(false);
      }}>
      <Modal.Content contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 20 }}>
        <ModalDismiss.Provider value={childDismiss}>
          {"revision" in task && (repairEvent || "profileId" in task.agent)
            ? <EventTaskEditor {...{ task, hostId, theme }} data={assistant} id={botId}
              onClose={() => setSettingsOpen(false)} onConnect={() => setSettingsOpen(false)} />
            : "provider" in task.agent && <SchedulePermissionSettings {...{ task, hostId, theme }} agent={task.agent} data={assistant} id={botId}
              onClose={() => setSettingsOpen(false)} />}
        </ModalDismiss.Provider>
      </Modal.Content>
    </Modal>}
  </>;
}
