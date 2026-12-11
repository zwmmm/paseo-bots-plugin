import { useState, type ReactNode } from "react";
import { Image, Linking, Platform, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { openExternalUrl, useRpc, useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { connectApps, connectAppIds, connectRpc, type connectCard, type ConnectApp, type ConnectLocale, type ConnectState } from "../shared/connect";
import { connectIcons } from "../shared/connect-icons";
import { obsidianKey, type ObsidianConnectionIssue } from "../shared/obsidian";
import { useAssistantData } from "./data";
import { MailManagement, useMail } from "./mail-settings";
import { messages } from "./strings";
import { ActionBar, Button, Field, ModalLoading, ModalText, Status, UiMetrics, useUiMetrics, row, wrapRow, type Theme } from "./ui";

type Input = z.input<typeof connectRpc.input>;
type Card = z.output<typeof connectCard>;
type Translate = ReturnType<typeof useAssistantData>["t"];
type IconId = keyof typeof connectIcons | "obsidian";
const installUrl = connectApps["feishu-docs"].installUrl;
const obsidianInstall = "https://community.obsidian.md/plugins/obsidian-local-rest-api";

export function ConnectIcon({ icon, size }: { icon: IconId; size: number }) {
  if (icon === "obsidian") return <Icon name="Gem" size={size} color="#9275df" />;
  return <Image accessibilityIgnoresInvertColors accessible={false} source={{ uri: connectIcons[icon] }}
    resizeMode="contain" style={{ width: size, height: size, flexShrink: 0 }} />;
}

function appName(app: ConnectApp, t: Translate) {
  if (app === "apple-apps") return t("connectAppleName");
  return app === "feishu-docs" ? t("connectFeishuName") : connectApps[app].name;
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

function StateLabel({ theme, label, ok }: { theme: Theme; label: string; ok?: boolean }) {
  const color = ok ? theme.colors.statusSuccess : theme.colors.statusWarning;
  return <View style={{ ...wrapRow, gap: 5 }}>
    <Icon name={ok ? "CircleCheck" : "CircleAlert"} size={14} color={color} />
    <ModalText theme={theme} color={color} size="caption">{label}</ModalText>
  </View>;
}

function ApplicationRow({ theme, name, detail, icon, controls }: {
  theme: Theme; name: string; detail: string; icon: IconId; controls: ReactNode;
}) {
  return <View testID={"connect-app-" + icon} style={{ ...wrapRow, minHeight: 72, gap: 12, paddingVertical: 13, justifyContent: "space-between",
    borderBottomWidth: 1, borderColor: theme.colors.border }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minWidth: 155, flex: 1 }}>
      <View style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}>
        <ConnectIcon icon={icon} size={icon === "mail" ? 36 : 28} />
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <ModalText theme={theme} strong wrap>{name}</ModalText>
        <ModalText theme={theme} muted size="caption" wrap>{detail}</ModalText>
      </View>
    </View>
    <View style={{ ...wrapRow, justifyContent: "flex-end", marginLeft: "auto" }}>{controls}</View>
  </View>;
}

type Presentation = { title: string; detail?: string; secondary?: string; status?: string; controls?: ReactNode };
function present(theme: Theme, ui: ConnectUI, app: ConnectApp, state: ConnectState, card?: Card & { agentId: string }, editObsidian?: () => void): Presentation {
  const { t, language, act, link, busy } = ui;
  const name = appName(app, t);
  const labels = { app: name };
  function button(label: string, onPress: () => void, quiet = false, icon?: string) {
    return <Button theme={theme} label={label} primary={!quiet} quiet={quiet} disabled={busy} onPress={onPress} icon={icon} />;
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
  const [detailsApp, setDetailsApp] = useState<ConnectApp>();
  const [obsidianEditing, setObsidianEditing] = useState(false);
  const details = detailsApp && query.data?.[detailsApp];
  const detailsOpen = !!detailsApp && details?.kind === "connected";
  const { inset } = useUiMetrics();
  const count = mail.connections.filter(({ status }) => status === "ready").length;
  if (mailView) return <View style={{ gap: 8 }}>
    <MailManagement theme={theme} data={data} id="" hostId={hostId} startConnecting={mailView === "new"} onCatalogBack={() => setMailView(null)} />
  </View>;
  return <View testID="connect-overview">
    <View style={{ marginBottom: 8 }}><ModalText theme={theme} muted size="caption">{t("connectIntro")}</ModalText></View>
    {(query.isPending || mail.query.isPending) && <ModalLoading theme={theme} label={t("loading")} />}
    {((ui.failed && !detailsOpen) || query.isError || mail.query.isError) && <View style={wrapRow}>
      <Status theme={theme} text={t("connectUnavailable")} />
      <Button theme={theme} quiet label={t("retry")} onPress={() => { void query.refetch(); void mail.query.refetch(); }} />
    </View>}
    {connectAppIds.map((app) => {
      const state = query.data?.[app];
      if (!state) return null;
      const obsidianForm = app === "obsidian" && obsidianEditing;
      const panel = present(theme, ui, app, state, undefined, app === "obsidian" ? () => setObsidianEditing(true) : undefined);
      return <View key={app}>
        <ApplicationRow theme={theme} name={appName(app, t)} detail={t(connectApps[app].description)} icon={connectApps[app].icon}
          controls={<>{panel.status && state.kind !== "starting" && <StateLabel theme={theme} label={panel.status} ok={state.kind === "connected"} />}{!obsidianForm && panel.controls}
            {state.kind === "connected" && <Button theme={theme} quiet label={t("connectDetails")}
              accessibleLabel={t("connectAppDetails", { app: appName(app, t) })} onPress={() => setDetailsApp(app)} />}
            {state.kind !== "connected" && state.saved && <Button theme={theme} quiet label={t("connectDisconnect")}
              disabled={ui.busy} onPress={() => ui.act({ action: "disconnect", app })} />}</>} />
        {(panel.detail || obsidianForm) && <View accessibilityLiveRegion="polite" style={{ marginTop: 16, padding: 16, gap: 6, borderWidth: 1,
          borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface2 }}>
          <ModalText theme={theme} size="caption" strong wrap>{panel.title}</ModalText>
          {obsidianForm ? <ObsidianKeyForm theme={theme} ui={ui} close={() => setObsidianEditing(false)} /> : <>
            <ModalText theme={theme} size="caption" muted wrap>{panel.detail}</ModalText>
            {panel.secondary && <ModalText theme={theme} size="caption" muted wrap>{panel.secondary}</ModalText>}
          </>}
        </View>}
      </View>;
    })}
    {mail.query.isSuccess && <ApplicationRow theme={theme} name={t("mailSource")} detail={t("connectMailDescription")} icon="mail"
      controls={<>{count > 0 && <StateLabel theme={theme} label={t("connectMailCount", { count })} ok />}
        <Button theme={theme} quiet={mail.connections.length > 0} primary={!mail.connections.length}
          label={t(mail.connections.length ? "connectManageMail" : "connectAction")} icon={mail.connections.length > 0 ? "ChevronRight" : undefined}
          onPress={() => setMailView(mail.connections.length ? "accounts" : "new")} />
      </>} />}
    {detailsApp && details?.kind === "connected" && <Modal open title={t("connectAppDetails", { app: appName(detailsApp, t) })}
      onOpenChange={(open) => { if (!open) setDetailsApp(undefined); }}>
      <Modal.Content contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 20, gap: 8 }}>
        <View style={{ padding: 16, gap: 8, borderRadius: 8, backgroundColor: theme.colors.surface2 }}>
          <View style={{ ...wrapRow, justifyContent: "space-between" }}>
            <ModalText theme={theme} muted>{t(detailsApp === "apple-apps" ? "host" : detailsApp === "feishu-docs" ? "connectFeishuIdentity" : "connectAccount")}</ModalText>
            <ModalText theme={theme} strong wrap>{details.account ||
              t(details.identity === "bot" ? "connectFeishuAppIdentity" : details.identity === "user" ? "connectFeishuUserIdentity" : "connectAccountUnavailable")}</ModalText>
          </View>
          <View style={{ ...wrapRow, justifyContent: "space-between" }}>
            <ModalText theme={theme} muted>{t("connectScopeLabel")}</ModalText>
            <ModalText theme={theme} strong wrap>{t("connectScope")}</ModalText>
          </View>
        </View>
        {detailsApp === "apple-apps" && <ModalText theme={theme} muted wrap>{t("connectApplePermissionHint")}</ModalText>}
        {ui.error && ui.action?.action === "disconnect" && ui.action.app === detailsApp && <Status theme={theme} text={t("connectUnavailable")} />}
        <ActionBar leading={<Button theme={theme} quiet label={t("connectDisconnect")} busy={ui.busy}
          onPress={() => ui.act({ action: "disconnect", app: detailsApp }, { onSuccess: () => setDetailsApp(undefined) })} />}>
          {detailsApp === "obsidian" && <Button theme={theme} quiet label={t("connectObsidianChangeKey")}
            onPress={() => { setDetailsApp(undefined); setObsidianEditing(true); }} />}
          <Button theme={theme} quiet label={t("reviewClose")} onPress={() => setDetailsApp(undefined)} />
        </ActionBar>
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
