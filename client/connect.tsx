import { useState, type ReactNode } from "react";
import { Image, Linking, Platform, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { openExternalUrl, useRpc, useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { connectApps, connectAppIds, connectRpc, feishuReadScope, type connectCard, type ConnectApp, type ConnectLocale, type ConnectState } from "../shared/connect";
import { connectIcons } from "../shared/connect-icons";
import { useAssistantData } from "./data";
import { MailManagement, useMail } from "./mail-settings";
import { messages } from "./strings";
import { ActionBar, Button, ModalLoading, ModalText, Status, UiMetrics, useUiMetrics, row, wrapRow, type Theme } from "./ui";

type Input = z.input<typeof connectRpc.input>;
type Card = z.output<typeof connectCard>;
type Translate = ReturnType<typeof useAssistantData>["t"];
type IconId = keyof typeof connectIcons;
const installUrl = connectApps["feishu-docs"].installUrl;

export function ConnectIcon({ icon, size }: { icon: IconId; size: number }) {
  return <Image accessibilityIgnoresInvertColors accessible={false} source={{ uri: connectIcons[icon] }}
    resizeMode="contain" style={{ width: size, height: size, flexShrink: 0 }} />;
}

function appName(app: ConnectApp, t: Translate) {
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
      const kind = item?.kind === "connected" ? item.picker?.kind : item?.kind;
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
  function link(url: string) {
    setOpenError(false);
    if (typeof openExternalUrl === "function") void Promise.resolve(openExternalUrl(url)).catch(() => setOpenError(true));
    else if (Platform.OS === "web") window.open(url, "_blank", "noopener,noreferrer");
    else void Linking.openURL(url).catch(() => setOpenError(true));
  }
  return { t, query, language, act: mutation.mutate, busy: mutation.isPending, action: mutation.variables,
    resumed: mutation.data?.resumed, error: mutation.error?.message, failed: openError || mutation.isError, link };
}
type ConnectUI = ReturnType<typeof useConnect>;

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
function present(theme: Theme, ui: ConnectUI, app: ConnectApp, state: ConnectState, card?: Card & { agentId: string }): Presentation {
  const { t, language, act, link, busy } = ui;
  const name = appName(app, t);
  const labels = { app: name };
  function button(label: string, onPress: () => void, quiet = false, icon?: string) {
    return <Button theme={theme} label={label} primary={!quiet} quiet={quiet} disabled={busy} onPress={onPress} icon={icon} />;
  }
  const begin = (pick = false) => act({ action: "begin", app, locale: language, pick });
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
    case "setup_required": return { title: t("connectSetup"), detail: t("connectDriveSetup"), controls: button(t("connectRecheck"), recheck, true) };
    case "connected": {
      if (!card) return { title: t("connectConnectedTitle", labels), status: t("connectConnected") };
      if (app === "google-drive" && (!state.files?.length || (card.fileId && !state.files.includes(card.fileId)) || card.previousRevision === state.revision)) {
        const picker = state.picker;
        if (picker?.kind === "waiting" || picker?.kind === "starting") return present(theme, ui, app, picker, card);
        return { title: t("connectPickTitle"), detail: t("connectPickHint"),
          secondary: picker ? t(picker.kind === "cancelled" ? "connectCancelled" : picker.kind === "proxy_failed" ? "connectProxyFailed" : "connectFailed", labels) : undefined,
          controls: button(t("connectPick"), () => begin(true)) };
      }
      return { title: t("connectConnectedTitle", labels), detail: t(ui.resumed ? "connectResumed" : "connectReadyHint", labels),
        secondary: state.account, controls: !ui.resumed && button(t("connectContinue"),
          () => act({ action: "continue", card, revision: state.revision, locale: language })) };
    }
    case "reauthorize": return app === "feishu-docs" ? {
      title: t("connectFeishuLoginTitle"), detail: t("connectFeishuLoginHint", {
        setup: "lark-cli config init --new --brand feishu", login: 'lark-cli auth login --scope "' + feishuReadScope + '"',
      }),
      controls: button(t("connectRecheck"), recheck),
    } : {
      title: t("connectExpired", labels), status: t("connectReauthorizeStatus"),
      detail: t("connectExpiredHint", labels), controls: button(t("connectReauthorize"), () => begin()),
    };
    case "permission": return { title: t("connectPermission", labels), status: t("connectReauthorizeStatus"),
      detail: t("connectPermissionHint"), controls: button(t("connectRecheck"), recheck) };
    case "cancelled":
    case "failed":
    case "proxy_failed": return {
      title: t(state.kind === "cancelled" ? "connectCancelled" : "connectFailed", labels), status: t("connectIncomplete"),
      detail: t(state.kind === "proxy_failed" ? "connectProxyFailed" : "connectRetryHint"),
      controls: button(t("retry"), () => begin(app === "google-drive" && !!card)),
    };
    case "connect": return { title: t("connectNamed", labels), detail: card && t("connectChatNeeded", labels),
      secondary: card && t("connectChatScope"), controls: button(t(card ? "connectNamed" : "connectAction", labels), () => begin()) };
  }
}

export function ConnectSettings({ theme, hostId, mailInitially }: { theme: Theme; hostId: string; mailInitially: boolean }) {
  const ui = useConnect(hostId);
  const { t, query } = ui;
  const data = useAssistantData();
  const mail = useMail({ data, id: "", hostId }, true, true);
  const [mailView, setMailView] = useState<"accounts" | "new" | null>(mailInitially ? "accounts" : null);
  const [detailsApp, setDetailsApp] = useState<ConnectApp>();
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
      const panel = present(theme, ui, app, state);
      return <View key={app}>
        <ApplicationRow theme={theme} name={appName(app, t)} detail={t(connectApps[app].description)} icon={connectApps[app].icon}
          controls={<>{panel.status && state.kind !== "starting" && <StateLabel theme={theme} label={panel.status} ok={state.kind === "connected"} />}{panel.controls}
            {state.kind === "connected" && <Button theme={theme} quiet label={t("connectDetails")}
              accessibleLabel={t("connectAppDetails", { app: appName(app, t) })} onPress={() => setDetailsApp(app)} />}
            {state.kind !== "connected" && state.saved && <Button theme={theme} quiet label={t("connectDisconnect")}
              disabled={ui.busy} onPress={() => ui.act({ action: "disconnect", app })} />}</>} />
        {panel.detail && <View accessibilityLiveRegion="polite" style={{ marginTop: 16, padding: 16, gap: 6, borderWidth: 1,
          borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface2 }}>
          <ModalText theme={theme} size="caption" strong wrap>{panel.title}</ModalText>
          <ModalText theme={theme} size="caption" muted wrap>{panel.detail}</ModalText>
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
            <ModalText theme={theme} muted>{t("connectAccount")}</ModalText>
            <ModalText theme={theme} strong wrap>{details.account || t("connectAccountUnavailable")}</ModalText>
          </View>
          <View style={{ ...wrapRow, justifyContent: "space-between" }}>
            <ModalText theme={theme} muted>{t("connectScopeLabel")}</ModalText>
            <ModalText theme={theme} strong wrap>{t("connectScope")}</ModalText>
          </View>
        </View>
        {ui.error && ui.action?.action === "disconnect" && ui.action.app === detailsApp && <Status theme={theme} text={t("connectUnavailable")} />}
        <ActionBar leading={<Button theme={theme} quiet label={t("connectDisconnect")} busy={ui.busy}
          onPress={() => ui.act({ action: "disconnect", app: detailsApp }, { onSuccess: () => setDetailsApp(undefined) })} />}>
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
  const [permissionChecked, setPermissionChecked] = useState(false);
  const needsCheck = data.permission && state?.kind === "connected" && !permissionChecked;
  const panel = needsCheck ? {
    title: t("connectPermission", { app: appName(data.app, t) }), detail: t("connectPermissionHint"),
    controls: <Button theme={theme} primary label={t("connectRecheck")} disabled={query.isFetching} onPress={() => {
      void query.refetch().then((result) => { if (!result.isError) setPermissionChecked(true); });
    }} />,
    secondary: undefined,
  } : state && present(theme, ui, data.app, state, { ...data, agentId });
  const actions = (panel?.controls || query.isError) && <>
    {query.isError && <Button theme={theme} quiet label={t("retry")} onPress={() => void query.refetch()} />}
    {panel?.controls}
  </>;
  return <ConnectionNotice theme={theme} testID="connect-chat-card" icon={connectApps[data.app].icon}
    title={panel?.title ?? appName(data.app, t)} actions={actions}>
    {query.isPending && <ModalLoading theme={theme} label={t("loading")} />}
    {panel?.detail && <ModalText theme={theme} wrap>{panel.detail}</ModalText>}
    {!!panel?.secondary && <ModalText theme={theme} size="caption" muted wrap>{panel.secondary}</ModalText>}
    {state?.kind === "starting" && <ModalText theme={theme} size="caption" muted>{t("loading")}</ModalText>}
    {(ui.failed || query.isError) && <Status theme={theme} text={t(ui.error === "CONNECT_BUSY" ? "connectBusy" : "connectUnavailable")} />}
  </ConnectionNotice>;
}
