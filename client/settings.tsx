import { Icon } from "@getpaseo/plugin/client/ui";
import { MailSelect, MailSettingsLink, mailboxLabel, useMail } from "./mail-settings";
import { useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation, type PluginHostSummary } from "@getpaseo/plugin/client";
import { Pressable, View } from "react-native";
import { useAssistantData, type AssistantData } from "./data";
import { BotProfileFields } from "./bot-profile-fields";
import type { ColorValidation } from "./color-picker";
import { McpSettings } from "./private-mcp";
import { suspendedMailEvent } from "./event-tasks";
import { Collection } from "./collection";
import { messages } from "./strings";
import { ActionBar, Button, ConfirmDelete, ModalLoading, ModalState, ModalText, Status, wrapRow, useUiMetrics, type Theme } from "./ui";
import { defaultBotColor, type Bot, type Profile } from "../shared/bots";

const tabs = ["role", "memory", "skills", "mcp", "tasks"] as const;
type HostOptions = {
  hosts: readonly PluginHostSummary[];
  currentHostId: string;
  currentHostLabel: string;
  reachableHostIds?: ReadonlySet<string>;
  registeredHostIds?: ReadonlySet<string>;
};

export function AssistantSettings({ theme, id, live, onClose, onSuspend, hostId, ...hostOptions }: {
  theme: Theme; id?: string; live: boolean; onClose(): void;
  hostId?: string; onSuspend?(): void;
} & HostOptions) {
  const { locale } = useTranslation(messages);
  const data = useAssistantData(live);
  const { target } = useUiMetrics();
  const [tab, setTab] = useState<typeof tabs[number]>(suspendedMailEvent(hostId ?? "", id) ? "tasks" : "role");
  const { t } = data;
  const details = useQuery({ queryKey: ["assistants", id, "details", hostId], enabled: Boolean(id),
    queryFn: () => data.call({ op: "get", id: id!, hostId }), retry: false });
  if (id && !details.data?.bot) {
    if (!details.isError) return <ModalLoading theme={theme} label={t("loading")} />;
    return <ModalState theme={theme} text={data.label(details.error)} icon="CircleAlert" error>
      <Button theme={theme} label={t("retry")} onPress={() => void details.refetch()} />
    </ModalState>;
  }

  return <View style={{ gap: tab === "role" ? 12 : 24 }}>
    {id && <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 4,
      borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
      {tabs.map((value) => <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: tab === value }}
        onPress={() => { data.setError(""); setTab(value); }}
        style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
          minHeight: target, minWidth: 0, flex: 1, alignItems: "center", justifyContent: "center",
          paddingHorizontal: 4, paddingVertical: 4, borderBottomWidth: 2,
          borderBottomColor: tab === value ? theme.colors.foreground : "transparent",
          backgroundColor: hovered || pressed ? theme.colors.surface1 : "transparent",
        })}>
        <ModalText theme={theme} muted={tab !== value} strong={tab === value}>{t(value)}</ModalText>
      </Pressable>)}
    </View>}
    {tab === "role" ? <ProfileEditor key={id ?? "new"} {...{ theme, data, onClose, hostId }} {...hostOptions} bot={details.data?.bot} />
      : id && (tab === "mcp" ? <McpSettings key={`${hostId ?? "local"}:${id}`} {...{ theme, id, data, hostId }} hasChat={Boolean(details.data?.bot?.agentId)} />
      : <Collection key={tab} {...{ theme, id, data, locale, tab, details, hostId, onSuspend }} />)}
  </View>;
}

function ProfileEditor({ theme, data, bot, hostId, hosts, currentHostId, currentHostLabel,
  reachableHostIds, registeredHostIds, onClose }: {
  theme: Theme; data: AssistantData; bot?: Bot; hostId?: string; onClose(): void;
} & HostOptions) {
  const [profile, setProfile] = useState<Profile>(() => ({
    name: bot?.name ?? "", role: bot?.role ?? "", portrait: bot?.portrait ?? "bean", color: bot?.color ?? defaultBotColor,
    delegationNote: bot?.delegationNote ?? "", defaultMailboxId: bot?.defaultMailboxId,
  }));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [nameFocusRequest, requestNameFocus] = useState(0);
  const colorValidation = useRef<ColorValidation>(null);
  const [selectedHostId, setSelectedHostId] = useState(hostId ?? currentHostId);
  const { target } = useUiMetrics();
  const { t, pending, error, change, setError } = data;
  const selectableHosts = [
    { serverId: currentHostId, label: currentHostLabel, available: true },
    ...hosts.filter((host) => host.status === "online" && host.serverId !== currentHostId)
      .map((host) => ({ serverId: host.serverId, label: host.label || host.serverId,
        available: Boolean(reachableHostIds?.has(host.serverId)) })),
  ];
  const showHostSelector = !bot && (selectableHosts.length > 1 || selectedHostId !== currentHostId);
  const selectedHostAvailable = selectableHosts.some((host) => host.serverId === selectedHostId && host.available);
  const unregistered = selectableHosts.some((host) => host.serverId !== currentHostId && !registeredHostIds?.has(host.serverId));
  async function save() {
    if (!profile.name.trim()) {
      requestNameFocus((count) => count + 1);
      return;
    }
    if (colorValidation.current?.validate() === false) return;
    if (!bot && !selectedHostAvailable) return setError(t("hostUnavailable"));
    const { name, role, agentConfig, defaultMailboxId, ...fields } = profile;
    const result = await change(bot
      ? { op: "update", id: bot.id, hostId, profile: {
        ...fields,
        agentConfig,
        ...(name !== bot.name && { name }),
        ...(role !== bot.role && { role }),
        ...(defaultMailboxId !== bot.defaultMailboxId && { defaultMailboxId }),
      } }
      : { op: "create", profile, hostId: selectedHostId });
    if (result) onClose();
  }
  if (bot && confirmDelete) return <ConfirmDelete {...{ theme, data }} title={t("removeNamedBot", { name: bot.name })}
    description={t("removeBotImpact")}
    onCancel={() => setConfirmDelete(false)}
    onDelete={() => void change({ op: "delete", id: bot.id, hostId }).then((result) => { if (result) onClose(); })} />;

  const hostField = showHostSelector && <>
    <View style={{ ...wrapRow, gap: 4 }}>
      {selectableHosts.map((host) => {
        const selected = selectedHostId === host.serverId;
        return <Pressable key={host.serverId} accessibilityRole="button"
          accessibilityLabel={host.label} accessibilityState={{ selected, disabled: pending || !host.available }} disabled={pending || !host.available}
          onPress={() => { setSelectedHostId(host.serverId); setProfile((current) => ({ ...current, agentConfig: undefined })); }}
          style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
            minHeight: target, maxWidth: "100%", paddingHorizontal: 12, paddingVertical: 4, borderRadius: 8, borderWidth: 1,
            borderColor: selected ? theme.colors.accent : theme.colors.border,
            backgroundColor: selected ? theme.colors.surface2 : hovered || pressed ? theme.colors.surface1 : "transparent",
            opacity: host.available ? 1 : 0.5,
          })}>
          <ModalText theme={theme} strong={selected}>{host.label}</ModalText>
        </Pressable>;
      })}
    </View>
    {unregistered && <ModalText theme={theme} muted size="caption">{t("hostRegistrationHint")}</ModalText>}
    {!selectedHostAvailable && <ModalText theme={theme} muted size="caption">{t("hostUnavailable")}</ModalText>}
  </>;
  return <View style={{ gap: 12 }}>
    <BotProfileFields {...{ theme, data, hostField, nameFocusRequest, colorValidation }} id={bot?.id} hostId={selectedHostId}
      swatchSurface={theme.colors.surface0}
      roleExtra={bot && <DefaultMailboxField {...{ theme, data, hostId }} id={bot.id} value={profile.defaultMailboxId ?? ""}
        onChange={(value) => setProfile((current) => ({ ...current, defaultMailboxId: value || null }))} />}
      nameError={nameFocusRequest > 0 && !profile.name.trim() ? t("nameRequired") : undefined}
      profile={profile.agentConfig === undefined ? { ...profile, agentConfig: bot?.agentConfig } : profile}
      onChange={(fields) => setProfile((current) => ({ ...current, ...fields }))} />
    <Status {...{ theme }} text={error} />
    <ActionBar leading={bot && <Button {...{ theme }} label={t("removeBot")}
      icon="Trash2" iconOnly danger disabled={pending} onPress={() => setConfirmDelete(true)} />}>
      <Button {...{ theme }} outline label={t("cancel")} onPress={onClose} disabled={pending} />
      <Button {...{ theme }} primary label={t(pending ? "savingBot" : bot ? "save" : "create")} onPress={() => void save()}
        busy={pending} disabled={!bot && !selectedHostAvailable} />
    </ActionBar>
  </View>;
}

const defaultIssueText = {
  disconnected: "mailDefaultDisconnected", reconnecting: "mailDefaultReconnecting", reauthorize: "mailDefaultReauthorize",
  send_disabled: "mailDefaultSendDisabled",
} as const;

function DefaultMailboxField({ theme, data, id, hostId, value, onChange }: {
  theme: Theme; data: AssistantData; id: string; hostId?: string; value: string; onChange(value: string): void;
}) {
  const { t, pending } = data;
  const { target } = useUiMetrics();
  const { query, connections } = useMail({ data, id, hostId });
  const helpId = useId();
  const [help, setHelp] = useState<"hover" | "pinned">();
  const [focused, setFocused] = useState(false);
  const expanded = !!help;
  const senders = connections.filter(({ send, status }) => send && status === "ready");
  const unavailable = !!value && query.isSuccess && !senders.some(({ id }) => id === value);
  const selected = connections.find(({ id }) => id === value);
  const issue = query.data?.defaultMailboxIssue;
  const error = query.isError ? [t("mailDefaultListFailed"), data.label(query.error)].join(" ")
    : unavailable ? t(issue?.id === value ? defaultIssueText[issue.reason] : "mailDefaultUnavailable") : undefined;
  return <View style={{ gap: 4 }}>
    <MailSelect theme={theme} label={t("mailDefault")} value={value} onChange={onChange} placeholder={t("mailDefaultUnset")}
      disabled={pending || !query.isSuccess} error={error}
      choices={senders.map((mailbox) => ({ value: mailbox.id, label: mailboxLabel(mailbox) }))}
      displayValue={unavailable || value && !query.isSuccess
        ? selected ? mailboxLabel(selected) : t("mailAccountUnavailable")
        : undefined}
      fieldLabel={<View style={{ minWidth: 0, gap: 4 }}>
        <View style={{ ...wrapRow, gap: 4 }}>
          <ModalText theme={theme} strong size="caption">{t("mailDefault")}</ModalText>
          <Pressable accessibilityRole="button" accessibilityLabel={t("mailDefaultHelpLabel")} accessibilityState={{ expanded }}
            aria-controls={helpId}
            onHoverIn={() => setHelp((current) => current ?? "hover")}
            onHoverOut={() => setHelp((current) => current === "hover" ? undefined : current)}
            onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setHelp(undefined); }}
            onPress={() => setHelp((current) => current === "pinned" ? undefined : "pinned")}
            style={{ width: target, height: target, alignItems: "center", justifyContent: "center",
              borderRadius: 8, borderWidth: 1, borderColor: focused ? theme.colors.accent : "transparent" }}>
            <Icon name="Info" size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
        {expanded && <View nativeID={helpId} style={{ alignSelf: "stretch", maxWidth: "100%", backgroundColor: theme.colors.surface2, borderRadius: 8, padding: 12 }}>
          <ModalText theme={theme} muted wrap>{t("mailDefaultHelp")}</ModalText>
        </View>}
      </View>} />
    {!!value && query.isSuccess && <View style={{ alignSelf: "flex-start" }}>
      <Button theme={theme} quiet label={t("mailDefaultClear")} disabled={pending} onPress={() => onChange("")} />
    </View>}
    {query.isError ? <View style={{ alignSelf: "flex-start" }}>
      <Button theme={theme} quiet label={t("retry")} busy={query.isFetching} onPress={() => void query.refetch()} />
    </View> : unavailable && <View style={{ alignSelf: "flex-start" }}>
      <MailSettingsLink {...{ theme, t, hostId }} />
    </View>}
  </View>;
}
