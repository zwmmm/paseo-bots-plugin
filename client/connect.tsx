import { useState, type ReactNode } from "react";
import { Image, Linking, Platform, Pressable, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { openExternalUrl, useRpc, useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { connectApps, connectAppIds, connectRpc, type connectCard, type ConnectApp, type ConnectLocale, type ConnectState } from "../shared/connect";
import { connectIcons } from "../shared/connect-icons";
import { obsidianKey, type ObsidianConnectionIssue } from "../shared/obsidian";
import { useAssistantData } from "./data";
import { MailManagement, useMail } from "./mail-settings";
import { messages } from "./strings";
import { ActionBar, Button, ConfirmDelete, ConnectionStatus, Field, FieldGroup, ReadField, ModalLoading, ModalText, SettingsCard, SettingsCardGrid, Status, UiMetrics, useUiMetrics, row, wrapRow, type Theme } from "./ui";

type Input = z.input<typeof connectRpc.input>;
type Card = z.output<typeof connectCard>;
type Translate = ReturnType<typeof useAssistantData>["t"];
type IconId = keyof typeof connectIcons;
const installUrl = connectApps["feishu-docs"].installUrl;
const obsidianInstall = "https://community.obsidian.md/plugins/obsidian-local-rest-api";

export function ConnectIcon({ icon, size }: { icon: IconId; size: number }) {
  return <Image accessibilityIgnoresInvertColors accessible={false} source={{ uri: connectIcons[icon] }}
    resizeMode="contain" style={{ width: size, height: size, flexShrink: 0 }} />;
}

function appName(app: ConnectApp, t: Translate) {
  if (app === "apple-apps") return t("connectAppleName");
  return app === "feishu-docs" ? t("connectFeishuName") : connectApps[app].name;
}

function AuthorizationLink({ theme, label, url, open }: { theme: Theme; label: string; url: string; open(url: string): void }) {
  const { fontFamily, fontSize } = useUiMetrics();
  return <View testID="connect-authorization-link" style={{ minWidth: 0, padding: 12, gap: 4, borderWidth: 1,
    borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface2 }}>
    <ModalText theme={theme} strong size="caption">{label}</ModalText>
    {Platform.OS === "web" ? <a href={url} target="_blank" rel="noopener noreferrer"
      style={{ fontFamily, fontSize: Math.max(10, fontSize - 2), color: theme.colors.accent, overflowWrap: "anywhere", textDecoration: "underline" }}
      onClick={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        open(url);
      }}>{url}</a> :
      <Pressable accessibilityRole="link" onPress={() => open(url)}>
        <ModalText theme={theme} color={theme.colors.accent} size="caption" wrap>{url}</ModalText>
      </Pressable>}
  </View>;
}

function useConnect(hostId: string) {
  const invoke = useRpc(connectRpc);
  const queryClient = useQueryClient();
  const { locale, t } = useTranslation(messages);
  const language: ConnectLocale = locale.toLowerCase().startsWith("zh") ? "zh" : "en";
  const key = ["connect-apps", hostId];
  async function run(input: Input) {
    const result = await invoke(input);
    if (result.error) throw new Error(result.error);
    return result;
  }
  const query = useQuery({
    queryKey: key, queryFn: async () => (await run({ action: "list" })).states ?? {}, retry: false,
    refetchInterval: (query) => Object.values(query.state.data ?? {}).some((item) => {
      const kind = item?.kind;
      return kind === "waiting" || kind === "starting";
    })
      ? 1_000 : 5_000,
  });
  const mutation = useMutation({
    mutationFn: run,
    onSuccess(result, input) {
      if (result.state && "app" in input) queryClient.setQueryData<typeof query.data>(key, (old) => ({ ...old, [input.app]: result.state }));
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const [openError, setOpenError] = useState(false);
  async function addObsidian(input: Omit<Extract<Input, { action: "connect-obsidian" }>, "action">) {
    const result = await run({ action: "connect-obsidian", ...input });
    if (result.state) {
      queryClient.setQueryData<typeof query.data>(key, (old) => ({ ...old, obsidian: result.state }));
      void queryClient.invalidateQueries({ queryKey: key });
    }
    return result.obsidianIssue;
  }
  function link(url: string) {
    setOpenError(false);
    if (typeof openExternalUrl === "function") void Promise.resolve(openExternalUrl(url)).catch(() => setOpenError(true));
    else if (Platform.OS === "web") window.open(url, "_blank", "noopener,noreferrer");
    else void Linking.openURL(url).catch(() => setOpenError(true));
  }
  return { t, query, language, act: mutation.mutate, busy: mutation.isPending, action: mutation.variables,
    resumed: mutation.data?.resumed, error: mutation.error?.message, failed: openError || mutation.isError, link, addObsidian };
}
type ConnectUI = ReturnType<typeof useConnect>;
const obsidianErrors = {
  offline: "connectObsidianOffline", version: "connectObsidianVersion", key: "connectObsidianInvalidKey",
  proxy: "connectObsidianProxy", failed: "connectUnavailable",
} as const;

function ObsidianKeyForm({ theme, ui, card, close }: {
  theme: Theme; ui: ConnectUI; card?: Pick<Card, "app" | "id"> & { agentId: string }; close?(): void;
}) {
  const { t } = ui;
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<ObsidianConnectionIssue>();
  const valid = obsidianKey.safeParse(key);
  async function submit() {
    if (!valid.success || busy) return;
    setBusy(true);
    setIssue(undefined);
    try {
      const problem = await ui.addObsidian({ key: valid.data, card });
      if (problem) setIssue(problem);
      else { setKey(""); close?.(); }
    } catch {
      setIssue("failed");
    } finally {
      setBusy(false);
    }
  }
  return <View testID="connect-obsidian-key" style={{ gap: 12 }}>
    <ModalText theme={theme} muted wrap>{t("connectObsidianSetup")}</ModalText>
    <View style={{ alignSelf: "flex-start" }}><Button theme={theme} quiet icon="ExternalLink" label={t("connectObsidianPlugin")}
      onPress={() => ui.link(obsidianInstall)} /></View>
    <Field theme={theme} secure code label="API Key" placeholder={t("connectObsidianKeyHint")} value={key} onChangeText={setKey}
      editable={!busy} maxLength={512} />
    {!!issue && <Status theme={theme} text={t(obsidianErrors[issue])} />}
    <ActionBar>
      {close && <Button theme={theme} quiet disabled={busy} label={t("cancel")} onPress={close} />}
      <Button theme={theme} primary busy={busy} disabled={!valid.success} label={t("connectAction")} onPress={() => void submit()} />
    </ActionBar>
  </View>;
}

function ApplicationCard({ theme, name, detail, icon, status, controls }: {
  theme: Theme; name: string; detail: string; icon: IconId; status?: ReactNode; controls?: ReactNode;
}) {
  return <SettingsCard theme={theme} testID={"connect-app-" + icon}>
    <View style={wrapRow}>
      <View style={{ ...row, flex: 1, minWidth: 104 }}>
        <View style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}>
          <ConnectIcon icon={icon} size={icon === "mail" ? 38 : 32} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <ModalText theme={theme} strong wrap compact>{name}</ModalText>
          {status}
        </View>
      </View>
      {controls && <View style={{ ...wrapRow, maxWidth: "100%", justifyContent: "flex-end", marginLeft: "auto" }}>{controls}</View>}
    </View>
    <ModalText theme={theme} muted wrap compact>{detail}</ModalText>
  </SettingsCard>;
}

type Presentation = { title: string; detail?: string; secondary?: string; status?: string; controls?: ReactNode };
function present(theme: Theme, ui: ConnectUI, app: ConnectApp, state: ConnectState, card?: Card & { agentId: string }, editObsidian?: () => void): Presentation {
  const { t, language, act, link, busy } = ui;
  const name = appName(app, t);
  const labels = { app: name };
  function button(label: string, onPress: () => void, quiet = false, icon?: string) {
    return <Button theme={theme} label={label} primary={!quiet} quiet={quiet} compact={!card} disabled={busy} onPress={onPress} icon={icon} />;
  }
  const begin = editObsidian ?? (() => act({ action: "begin", app, locale: language }));
  const recheck = () => act({ action: "recheck", app });
  const cancel = button(t("cancel"), () => act({ action: "cancel", app }), true);
  switch (state.kind) {
    case "waiting": return {
      title: t(card ? "connectWaitingTitle" : "connectWaitingLead", labels), status: t("connectWaiting"),
      detail: t(card ? "connectWaitingChat" : "connectWaitingHint", labels),
      secondary: card && t("connectReturnToChat"),
      controls: <>{cancel}{button(t(card ? "connectOpenAuth" : "connectOpenNamedAuth", labels), () => link(state.url))}</>,
    };
    case "starting": return { title: t("connectWaitingTitle", labels), status: t("loading"), controls: cancel };
    case "install_required": return {
      title: t("connectInstall"), detail: t("connectInstallHint"),
      controls: <>{button(t("connectRecheck"), recheck, true)}{button(t("connectInstallLink"), () => link(installUrl))}</>,
    };
    case "platform_unsupported": return { title: t("connectAppleMacRequired"), detail: t("connectAppleMacRequiredHint") };
    case "connected": {
      if (!card) return { title: t("connectConnectedTitle", labels), status: t("connectConnected"),
        ...(state.providerMessage && { title: t("connectPermission", labels), detail: t("connectFeishuPolicyHint"),
          secondary: t("connectProviderMessage", { message: state.providerMessage }) }) };
      return { title: t("connectConnectedTitle", labels),
        detail: t(app === "notion" ? (ui.resumed ? "connectNotionResumed" : "connectNotionReady") : (ui.resumed ? "connectResumed" : "connectReadyHint"), labels),
        secondary: state.account, controls: !ui.resumed && button(t(app === "notion" || app === "obsidian" ? "connectNotionContinue" : "connectContinue"),
          () => act({ action: "continue", card, revision: state.revision, locale: language })) };
    }
    case "reauthorize": return app === "feishu-docs" ? {
      title: t("connectFeishuLoginTitle"), detail: t("connectFeishuLoginHint", {
        setup: "lark-cli config init --new --brand feishu",
      }),
      controls: button(t("connectRecheck"), recheck),
    } : {
      title: t("connectExpired", labels), status: t("connectReauthorizeStatus"),
      detail: t("connectExpiredHint", labels), controls: button(t("connectReauthorize"), begin),
    };
    case "permission": return { title: t("connectPermission", labels),
      status: state.providerMessage ? undefined : t("connectReauthorizeStatus"),
      detail: t(app === "apple-apps" ? "connectApplePermissionHint" : state.providerMessage ? "connectFeishuPolicyHint" : "connectPermissionHint"),
      secondary: state.providerMessage && t("connectProviderMessage", { message: state.providerMessage }),
      controls: button(t("connectRecheck"), recheck) };
    case "cancelled":
    case "failed":
    case "proxy_failed": return {
      title: t(state.kind === "cancelled" ? "connectCancelled" : "connectFailed", labels), status: t("connectIncomplete"),
      detail: t(state.kind === "proxy_failed" ? "connectProxyFailed" : "connectRetryHint"),
      controls: button(t("retry"), begin),
    };
    case "connect": return { title: t("connectNamed", labels), detail: card && t(app === "notion" ? "connectNotionNeeded" : "connectChatNeeded", labels),
      secondary: card && t("connectChatScope"), controls: button(t(card ? "connectNamed" : "connectAction", labels), begin) };
  }
}

export function ConnectSettings({ theme, hostId, mailInitially }: { theme: Theme; hostId: string; mailInitially: boolean }) {
  const ui = useConnect(hostId);
  const { t, query } = ui;
  const data = useAssistantData();
  const mail = useMail({ data, id: "", hostId }, true, true);
  const [mailView, setMailView] = useState<"accounts" | "new" | null>(mailInitially ? "accounts" : null);
  const [activeApp, setActiveApp] = useState<ConnectApp>();
  const [obsidianEditing, setObsidianEditing] = useState(false);
  const [disconnecting, setDisconnecting] = useState<ConnectState>();
  const { inset } = useUiMetrics();
  const count = mail.connections.filter(({ status }) => status === "ready").length;
  const state = activeApp && query.data?.[activeApp];
  const connected = state?.kind === "connected";
  const panel = activeApp && state && present(theme, ui, activeApp, state, undefined, activeApp === "obsidian" ? () => setObsidianEditing(true) : undefined);
  const preparing = state?.kind === "starting" || (state?.kind === "connect" && ui.busy && ui.action?.action === "begin");
  function closeApp() {
    setActiveApp(undefined);
    setDisconnecting(undefined);
    setObsidianEditing(false);
  }
  function openApp(app: ConnectApp, current: ConnectState) {
    setActiveApp(app);
    setObsidianEditing(app === "obsidian" && current.kind === "connect");
    if (app !== "obsidian" && current.kind === "connect") ui.act({ action: "begin", app, locale: ui.language });
  }
  if (mailView === "accounts") return <MailManagement theme={theme} data={data} id="" hostId={hostId}
    onCatalogBack={() => setMailView(null)} />;
  return <View testID="connect-overview">
    <View style={{ marginBottom: 8 }}><ModalText theme={theme} muted size="caption">{t("connectIntro")}</ModalText></View>
    {(query.isPending || mail.query.isPending) && <ModalLoading theme={theme} label={t("loading")} />}
    {((ui.failed && !activeApp) || query.isError || mail.query.isError) && <View style={wrapRow}>
      <Status theme={theme} text={t("connectUnavailable")} />
      <Button theme={theme} quiet label={t("retry")} onPress={() => { void query.refetch(); void mail.query.refetch(); }} />
    </View>}
    <SettingsCardGrid>
      {connectAppIds.map((app) => {
        const item = query.data?.[app];
        if (!item) return null;
        const name = appName(app, t);
        const status = present(theme, ui, app, item).status;
        const working = item.kind === "starting" || item.kind === "waiting";
        const color = item.kind === "connected" ? theme.colors.statusSuccess : working ? theme.colors.accent : theme.colors.statusWarning;
        return <ApplicationCard key={app} theme={theme} name={name} detail={t(connectApps[app].description)} icon={connectApps[app].icon}
          status={status && <ConnectionStatus theme={theme} color={color}>{status}</ConnectionStatus>}
          controls={<Button theme={theme} compact primary={item.kind === "connect"} outline={item.kind !== "connect"}
            label={t(item.kind === "connect" ? "connectAction" : "connectDetails")}
            accessibleLabel={t(item.kind === "connect" ? "connectNamed" : "connectAppDetails", { app: name })}
            onPress={() => openApp(app, item)} />} />;
      })}
      {mail.query.isSuccess && <ApplicationCard theme={theme} name={t("mailSource")} detail={t("connectMailDescription")} icon="mail"
        status={count > 0 && <ConnectionStatus theme={theme} color={theme.colors.statusSuccess}>{t("connectMailCount", { count })}</ConnectionStatus>}
        controls={<Button theme={theme} compact outline={mail.connections.length > 0} primary={!mail.connections.length}
          label={t(mail.connections.length ? "connectManageMail" : "connectAction")}
          onPress={() => setMailView(mail.connections.length ? "accounts" : "new")} />} />}
    </SettingsCardGrid>
    {mailView === "new" && <MailManagement theme={theme} data={data} id="" hostId={hostId}
      onCatalogBack={() => setMailView(null)} onInitialConnectClose={() => setMailView(null)} startConnecting />}
    {activeApp && state && panel && <Modal open
      title={obsidianEditing ? t("connectNamed", { app: appName(activeApp, t) }) : connected ? t("connectAppDetails", { app: appName(activeApp, t) }) : panel.title}
      icon={<ConnectIcon icon={connectApps[activeApp].icon} size={28} />}
      onOpenChange={(open) => { if (!open) closeApp(); }}>
      <Modal.Content contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 16, gap: 8 }}>
        {disconnecting === state ? <ConfirmDelete theme={theme}
          data={{ t, error: ui.failed ? t("connectUnavailable") : "", pending: ui.busy }}
          title={t("connectDisconnectTitle", { app: appName(activeApp, t) })} description={t("connectDisconnectImpact")}
          confirmLabel={t("connectDisconnect")} onCancel={() => setDisconnecting(undefined)}
          onDelete={() => ui.act({ action: "disconnect", app: activeApp }, { onSuccess: closeApp })} />
          : obsidianEditing ? <ObsidianKeyForm theme={theme} ui={ui} close={closeApp} /> : <>
          {state.kind === "connected" && <FieldGroup theme={theme}>
            <ReadField theme={theme} labelWidth={84}
              label={t(activeApp === "apple-apps" ? "host" : activeApp === "feishu-docs" ? "connectFeishuIdentity" : "connectAccount")}>
              <ModalText theme={theme} strong wrap>{state.account ||
                t(state.identity === "bot" ? "connectFeishuAppIdentity" : state.identity === "user" ? "connectFeishuUserIdentity" : "connectAccountUnavailable")}</ModalText>
            </ReadField>
            <ReadField theme={theme} labelWidth={84} label={t("connectScopeLabel")}>
              <ModalText theme={theme} strong wrap>{t("connectScope")}</ModalText>
            </ReadField>
          </FieldGroup>}
          {preparing && <>
            {activeApp === "notion" && <ModalText theme={theme} muted wrap>{t("connectPreparingAuthorization")}</ModalText>}
            <ModalLoading theme={theme} label={t("loading")} />
          </>}
          {panel.detail && <ModalText theme={theme} muted wrap>{panel.detail}</ModalText>}
          {state.kind === "waiting" && <AuthorizationLink theme={theme} label={t("connectAuthorizationLink")} url={state.url} open={ui.link} />}
          {panel.secondary && <ModalText theme={theme} muted size="caption" wrap>{panel.secondary}</ModalText>}
          {connected && activeApp === "apple-apps" && <ModalText theme={theme} muted wrap>{t("connectApplePermissionHint")}</ModalText>}
          {ui.failed && <Status theme={theme} text={t("connectUnavailable")} />}
          <ActionBar leading={(connected || state.saved) && <Button theme={theme} danger quiet label={t("connectDisconnect")}
            disabled={ui.busy} onPress={() => setDisconnecting(state)} />}>
            {connected && activeApp === "obsidian" && <Button theme={theme} primary disabled={ui.busy} label={t("connectObsidianChangeKey")}
              onPress={() => setObsidianEditing(true)} />}
            {panel.controls}
            {!connected && <Button theme={theme} outline compact label={t("reviewClose")} onPress={closeApp} />}
          </ActionBar>
        </>}
      </Modal.Content>
    </Modal>}
  </View>;
}

export function ConnectionNotice({ theme, title, icon, actions, testID, children }: {
  theme: Theme; title: string; icon: IconId; actions?: ReactNode; testID: string; children: ReactNode;
}) {
  const { fontSize } = useUiMetrics();
  return <View testID={testID} style={{ backgroundColor: theme.colors.surface0, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8 }}>
    <View style={{ ...wrapRow, minHeight: 44, paddingHorizontal: 16, paddingVertical: 5, columnGap: 12, rowGap: 4,
      borderBottomWidth: 1, borderColor: theme.colors.border }}>
      <View style={{ ...row, flexGrow: 1, flexShrink: 1, flexBasis: fontSize * 9, minWidth: 0 }}>
        <ConnectIcon icon={icon} size={icon === "mail" ? 22 : 20} />
        <View style={{ flexShrink: 1, minWidth: 0 }}><ModalText theme={theme} strong wrap>{title}</ModalText></View>
      </View>
      {actions && <View style={{ ...wrapRow, maxWidth: "100%", marginLeft: "auto", justifyContent: "flex-end" }}>{actions}</View>}
    </View>
    <View accessibilityLiveRegion="polite" style={{ padding: 16, gap: 4 }}>{children}</View>
  </View>;
}

export function ConnectCard(props: PluginTimelineItemProps<Card>) {
  return <UiMetrics compact={props.layout.compact || props.layout.platform !== "web"}><ConnectCardContent {...props} /></UiMetrics>;
}

function ConnectCardContent({ theme, host, item: { data }, agentId }: PluginTimelineItemProps<Card>) {
  const ui = useConnect(host.id);
  const { t, query } = ui;
  const state = query.data?.[data.app];
  const obsidianForm = data.app === "obsidian" && state && state.kind !== "connected" && !ui.resumed;
  const [permissionChecked, setPermissionChecked] = useState(false);
  const needsCheck = data.permission && state?.kind === "connected" && !permissionChecked;
  const panel = needsCheck ? {
    title: t("connectPermission", { app: appName(data.app, t) }),
    detail: t(data.app === "apple-apps" ? "connectApplePermissionHint" : state.providerMessage ? "connectFeishuPolicyHint" : "connectPermissionHint"),
    controls: <Button theme={theme} primary label={t("connectRecheck")} disabled={query.isFetching} onPress={() => {
      void query.refetch().then((result) => { if (!result.isError) setPermissionChecked(true); });
    }} />,
    secondary: state.providerMessage && t("connectProviderMessage", { message: state.providerMessage }),
  } : state && present(theme, ui, data.app, state, { ...data, agentId });
  const actions = (panel?.controls || query.isError) && <>
    {query.isError && <Button theme={theme} quiet label={t("retry")} onPress={() => void query.refetch()} />}
    {!obsidianForm && panel?.controls}
  </>;
  return <ConnectionNotice theme={theme} testID="connect-chat-card" icon={connectApps[data.app].icon}
    title={obsidianForm ? t("connectNamed", { app: "Obsidian" }) : panel?.title ?? appName(data.app, t)} actions={actions}>
    {query.isPending && <ModalLoading theme={theme} label={t("loading")} />}
    {obsidianForm ? <ObsidianKeyForm theme={theme} ui={ui} card={{ id: data.id, app: data.app, agentId }} /> : <>
      {panel?.detail && <ModalText theme={theme} wrap>{panel.detail}</ModalText>}
      {!!panel?.secondary && <ModalText theme={theme} size="caption" muted wrap>{panel.secondary}</ModalText>}
    </>}
    {state?.kind === "starting" && <ModalText theme={theme} size="caption" muted>{t("loading")}</ModalText>}
    {(ui.failed || query.isError) && <Status theme={theme} text={t(ui.error === "CONNECT_BUSY" ? "connectBusy" : "connectUnavailable")} />}
  </ConnectionNotice>;
}
