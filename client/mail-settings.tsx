import { connectIcons } from "../shared/connect-icons";
import mailProviderIcons from "./mail-provider-icons.json";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { z } from "zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { copyText, Icon } from "@getpaseo/plugin/client/ui";
import { Image, Linking, Platform, Pressable, View } from "react-native";
import { address, endpoint, mailFilters, mailOperators, mailPresets, mailProvider, mailRule, microsoft, providerForAddress,
  defaultMailExemptions, mailReviewAction, type MailReviewAction, type mailResponse, type MailChange, type MailConnection, type MailDevice, type MailFilters, type MailProvider, type MailRule, type MailStatus, type MailTrigger } from "../shared/mail";
import { Select } from "./rnr/select";
import type { AssistantData } from "./data";
import { ActionBar, Button, CollectionRow, ConfirmDelete, Disclosure, ErrorDescription, Field, FormCard, Message, TextAction, ModalLoading, ModalText, Muted, useUiMetrics, wrapRow, type Theme } from "./ui";

type Props = { theme: Theme; data: AssistantData; id: string; hostId?: string };
type TextFor = AssistantData["t"];
const providerLabel = { outlook: "mailOutlook", m365: "mailM365", gmail: "mailGmail", icloud: "mailICloud",
  qq: "mailQQ", "163": "mail163", custom: "mailCustom" } as const;
export const mailStatusLabel = { listening: "mailListening", reconnecting: "mailReconnecting",
  reauthorize: "mailReauthorize", reset: "mailReset", gap: "mailGap" } as const;
export const mailDeliveryLabel = {
  awaiting_confirmation: "mailAwaitingReview", queued: "mailExecuting", submitted: "mailSubmitted", partial: "mailSendPartial", failed: "mailSendFailed", unknown: "mailSendUnknown", cancelled: "mailDraftCancelled", invalidated: "mailDraftInvalidated",
} as const satisfies Record<MailStatus, string>;
const fieldLabel = { from: "mailFrom", recipients: "mailToCc", subject: "mailSubject", body: "mailBody", attachment: "mailAttachment" } as const;
const operatorLabel = {
  equals: "mailEquals", notEquals: "mailNotEquals", domain: "mailDomain", notDomain: "mailNotDomain",
  contains: "mailContains", notContains: "mailNotContains", startsWith: "mailStartsWith", present: "mailPresent", absent: "mailAbsent",
} as const;
const recipientLabels = { equals: "mailAddressIn", notEquals: "mailAddressNotIn", domain: "mailDomainIn", notDomain: "mailDomainNotIn" } as const;
function operatorText(t: TextFor, field: MailRule["field"], op: MailRule["operator"]) {
  return t(field === "recipients" && op in recipientLabels ? recipientLabels[op as keyof typeof recipientLabels] : operatorLabel[op]);
}

const settingsByHost = new Map<string, () => void>();
export function setMailSettingsNavigation(hostId: string, open: () => void) {
  settingsByHost.set(hostId, open);
  return () => { if (settingsByHost.get(hostId) === open) settingsByHost.delete(hostId); };
}

export function useMail({ data, id, hostId }: Omit<Props, "theme">, enabled = true, settings = false) {
  const { call } = data;
  const cache = useQueryClient();
  const run = useCallback(async (change: MailChange) => {
    const result = await call(settings ? { op: "mail-settings", id: id || undefined, hostId, change } : { op: "mail", id, hostId, change });
    if (settings && change.action !== "list") void cache.invalidateQueries({
      predicate: ({ queryKey }) => queryKey[0] === "assistants" && queryKey[2] === "mail" && queryKey[3] === hostId,
    });
    return result.mail ?? {};
  }, [call, id, hostId, settings, cache]);
  const query = useQuery({
    queryKey: ["assistants", id, settings ? "mail-settings" : "mail", hostId], queryFn: () => run({ action: "list" }), enabled, retry: false, refetchInterval: enabled ? 8_000 : false,
  });
  return { run, query, id, hostId, connections: query.data?.connections ?? [] };
}
type MailSettingsData = ReturnType<typeof useMail>;

export function MailRow({ theme, label, children }: { theme: Theme; label: string; children: ReactNode }) {
  return <View style={{ flexDirection: "row", alignItems: "baseline", columnGap: 12, minWidth: 0, maxWidth: "100%" }}>
    <View style={{ flexShrink: 0 }}><ModalText theme={theme} muted>{label}</ModalText></View>
    <View style={{ flexShrink: 1, minWidth: 0 }}><ModalText theme={theme} strong wrap>{children}</ModalText></View>
  </View>;
}
export function MailSelect<Value extends string>({ theme, label, value, choices, onChange, disabled, inline, error, fieldLabel, displayValue, placeholder }: {
  theme: Theme; label: string; value: Value; choices: readonly { value: Value; label: string }[];
  onChange(value: Value): void; disabled?: boolean; inline?: boolean; error?: string; fieldLabel?: ReactNode; displayValue?: string; placeholder?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const errorId = useId();
  return <View style={{ ...(inline && { flexGrow: 1, flexBasis: 135 }), minWidth: 0, gap: 8 }}>
    {fieldLabel ?? <ModalText theme={theme} strong size="caption">{label}</ModalText>}
    <Select {...{ theme, label, value, choices, disabled, onChange, displayValue, placeholder, expanded }}
      error={error} descriptionId={error ? errorId : undefined}
      onToggle={() => setExpanded(!expanded)} onClose={() => setExpanded(false)} />
    {error && <ErrorDescription id={errorId} text={error} />}
  </View>;
}
export function MailConnectForm({ theme, data, mail, initialAddress = "", existing, send = false, write = false, onConnected, onCancel }: Props & {
  mail: { run(change: MailChange): Promise<z.output<typeof mailResponse>>;
    query: { data?: z.output<typeof mailResponse>; refetch(): Promise<unknown> } };
  initialAddress?: string; existing?: MailConnection; send?: boolean; write?: boolean;
  onConnected(connection: MailConnection): void; onCancel?(): void;
}) {
  const { t } = data;
  const [email, setEmail] = useState(existing?.address ?? initialAddress);
  const [provider, setProvider] = useState<MailProvider>(existing?.provider ?? providerForAddress(initialAddress) ?? "custom");
  const [credential, setCredential] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(send ? "465" : "993");
  const [user, setUser] = useState("");
  const [tls, setTls] = useState<"implicit" | "starttls">("implicit");
  const [setupRequired, setSetupRequired] = useState(false);
  const [device, setDevice] = useState<MailDevice>();
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const activeDevice = useRef<MailDevice | undefined>(undefined);
  const resultRef = useRef(onConnected);
  resultRef.current = onConnected;
  const { run, query } = mail;
  const refresh = query.refetch;
  const ms = microsoft(provider);
  const preset = mailPresets[provider as keyof typeof mailPresets];
  const needsMicrosoftSetup = ms && (query.data?.microsoftConfigured === false || setupRequired);
  const label = t(ms ? send ? "mailMicrosoftSend" : "mailMicrosoft" : send ? "mailVerifySmtp" : "mailVerify");

  function accept(connection: MailConnection) {
    activeDevice.current = undefined;
    setDevice(undefined);
    setCredential("");
    resultRef.current(connection);
    void refresh();
  }
  async function link(url: string) {
    try {
      if (typeof openExternalUrl === "function") await openExternalUrl(url);
      else if (Platform.OS === "web") window.open(url, "_blank", "noopener,noreferrer");
      else await Linking.openURL(url);
    } catch (error) { setError(data.label(error)); }
  }
  async function start() {
    setError("");
    const parsed = address.safeParse(email);
    if (!parsed.success) { setError(t("mailAddressInvalid")); return; }
    setBusy(true);
    try {
      if (ms) {
        const result = await run({ action: "device_start", address: parsed.data, provider, id: existing?.id, revision: existing?.revision, send, write });
        if (result.device) {
          activeDevice.current = result.device;
          setDevice(result.device);
          await link(result.device.url);
        }
      } else {
        const config = endpoint.safeParse({
          host: preset ? (send ? preset.smtp : preset.imap) : host,
          port: preset ? send ? preset.port : 993 : Number(port), tls, user: user || parsed.data,
          password: provider === "gmail" ? credential.trim().replace(/\s+/g, "") : credential,
        });
        if (!config.success) { setError(t("mailEndpointInvalid")); return; }
        const result = await run(send && existing ? { action: "smtp", id: existing.id, endpoint: config.data }
          : { action: "imap", address: parsed.data, provider, id: existing?.id, revision: existing?.revision, endpoint: config.data });
        if (result.connection) accept(result.connection);
      }
    } catch (error) {
      if (error instanceof Error && error.message === "MAIL_MICROSOFT_NOT_CONFIGURED") setSetupRequired(true);
      else setError(data.label(error));
    } finally {
      setBusy(false);
    }
  }
  function cancelDevice() {
    if (activeDevice.current) void run({ action: "device_cancel", session: activeDevice.current.id }).catch(() => undefined);
    activeDevice.current = undefined;
    setDevice(undefined);
    setFeedback("");
  }
  useEffect(() => () => {
    if (activeDevice.current) void run({ action: "device_cancel", session: activeDevice.current.id }).catch(() => undefined);
    activeDevice.current = undefined;
  }, [run]);
  useEffect(() => {
    if (!device || device.actualAddress) return;
    let disposed = false;
    const timer = setTimeout(() => {
      void run({ action: "device_poll", session: device.id }).then((result) => {
        if (disposed || activeDevice.current?.id !== device.id) return;
        if (result.connection) accept(result.connection);
        else if (result.device) { activeDevice.current = result.device; setDevice(result.device); }
      }).catch((error) => {
        if (disposed || activeDevice.current?.id !== device.id) return;
        if (Date.now() < device.expiresAt && ["MAIL_RECONNECTING", "MAIL_CONNECTION_FAILED", "MAIL_RATE_LIMITED"].includes((error as Error).message)) {
          setError(data.label(error));
          setDevice({ ...device });
        } else {
          cancelDevice();
          setError(data.label(error));
        }
      });
    }, Math.min(device.interval, Math.max(0, device.expiresAt - Date.now())));
    return () => { disposed = true; clearTimeout(timer); };
  }, [device, run, refresh]);
  async function bind() {
    if (!device) return;
    setBusy(true);
    setError("");
    try {
      const result = await run({ action: "device_poll", session: device.id, bind: true });
      if (result.connection) accept(result.connection);
    } catch (error) {
      cancelDevice();
      setError(data.label(error));
    } finally { setBusy(false); }
  }

  return <View testID="mail-connect-form" style={{ gap: 12 }}>
    {!send && <>
      <Field theme={theme} label={t("mailAddress")} value={email} onChangeText={(value) => {
        setEmail(value);
        const detected = providerForAddress(value);
        if (detected && !existing) setProvider(detected);
      }} editable={!existing && !device && !busy} placeholder={t("mailAddressHint")} code maxLength={320} />
      <MailSelect theme={theme} label={t("mailService")} value={provider}
        choices={mailProvider.options.map((value) => ({ value, label: t(providerLabel[value]) }))}
        disabled={!!existing || !!device || busy} onChange={(value) => { setProvider(value); setError(""); }} />
    </>}
    {!ms && <>
      {preset && <View style={{ alignSelf: "flex-start" }}><Button theme={theme} quiet icon="ExternalLink"
        label={t(provider === "gmail" || provider === "icloud" ? "mailAppPasswordSettings" : "mailOfficialSettings")}
        onPress={() => void link(preset.help)} /></View>}
      {!preset && <>
        <View style={{ ...wrapRow, gap: 10, alignItems: "stretch" }}>
          <View style={{ flexGrow: 1, flexBasis: 135 }}><Field theme={theme} label={t(send ? "mailSmtpHost" : "mailHost")} value={host} onChangeText={setHost}
            placeholder={t(send ? "mailSmtpHostHint" : "mailImapHostHint")} editable={!busy} code maxLength={253} /></View>
          <View style={{ flexGrow: 1, flexBasis: 135 }}><Field theme={theme} label={t("mailPort")} value={port} onChangeText={setPort} placeholder={send ? "465" : "993"} editable={!busy} code maxLength={5} /></View>
        </View>
        <View style={{ ...wrapRow, gap: 10, alignItems: "stretch" }}>
          <View style={{ flexGrow: 1, flexBasis: 135 }}><Field theme={theme} label={t("mailUser")} value={user} onChangeText={setUser} placeholder={email || t("mailAddressHint")} editable={!busy} code maxLength={320} /></View>
          <MailSelect<"implicit" | "starttls"> theme={theme} inline label={t("mailTls")} value={tls} disabled={busy} onChange={setTls}
            choices={[{ value: "implicit", label: t("mailImplicit") }, { value: "starttls", label: t("mailStartTls") }]} />
        </View>
      </>}
      <Field theme={theme} label={t("mailPassword")} placeholder={t("mailPasswordHint")} value={credential}
        onChangeText={setCredential} editable={!busy} secure code />
    </>}
    {needsMicrosoftSetup && <View style={{ gap: 4 }}>
      <ModalText theme={theme} muted>{t("mailMicrosoftSetupHint")}</ModalText>
      <View style={{ alignSelf: "flex-start" }}>
        <TextAction theme={theme} underline label={t("mailOpenEntra")} onPress={() => void link("https://entra.microsoft.com/")} />
      </View>
      <ModalText theme={theme} muted>{t("mailMicrosoftSetupHost")}</ModalText>
    </View>}
    {device && <View accessibilityLiveRegion="polite" style={{ borderRadius: 8, backgroundColor: theme.colors.surface2, padding: 12, gap: 8 }}>
      <ModalText theme={theme} strong>{t(device.actualAddress ? "mailActualAccount" : "mailPendingAuth")}</ModalText>
      {device.actualAddress ? <Button theme={theme} label={t("mailBindActual", { address: device.actualAddress })} busy={busy} onPress={() => void bind()} /> : <>
        <Muted theme={theme}>{t("mailAuthHint")}</Muted>
        <View style={{ ...wrapRow, gap: 8 }}>
          <ModalText theme={theme} strong>{device.code}</ModalText>
          <Button theme={theme} label={t("mailCopyCode")} onPress={() => void copyText(device.code).then(
            () => setFeedback(t("eventCopied")), () => setFeedback(t("eventCopyFailed")))} />
          <Button theme={theme} label={t("mailOpenAuth")} onPress={() => void link(device.url)} />
        </View>
        {feedback && <Muted theme={theme}>{feedback}</Muted>}
      </>}
    </View>}
    {error && <Message theme={theme} text={error} />}
    <ActionBar>
      {(device || onCancel) && <Button theme={theme} outline label={t("cancel")} disabled={busy}
        onPress={() => { if (device) cancelDevice(); else onCancel?.(); }} />}
      {!device && !needsMicrosoftSetup && <Button theme={theme} label={label} primary busy={busy} onPress={() => void start()} />}
    </ActionBar>
  </View>;
}

export function NewMailboxForm({ theme, data, id, hostId, mail, initialAddress, addressFirst, onDone, onCancel }: Props & {
  mail: Pick<MailSettingsData, "run" | "query">; initialAddress?: string; addressFirst?: boolean;
  onDone(connection: MailConnection): void; onCancel(): void;
}) {
  const { t } = data;
  const [connected, setConnected] = useState<MailConnection>();
  const [send, setSend] = useState(false);
  const [email, setEmail] = useState(initialAddress ?? "");
  const [confirmedAddress, confirmAddress] = useState<string>();
  const [invalidAddress, setInvalidAddress] = useState(false);
  if (addressFirst && !confirmedAddress) return <View style={{ maxWidth: 650, gap: 8 }} testID="mail-connect-address">
    <ModalText theme={theme} strong>{t("mailConnect")}</ModalText>
    <View style={{ padding: 16, borderRadius: 8, gap: 8, backgroundColor: theme.colors.surface2 }}>
      <Field theme={theme} label={t("mailAddress")} value={email} onChangeText={(value) => { setEmail(value); setInvalidAddress(false); }}
        placeholder={t("mailAddressHint")} maxLength={320} />
      <ModalText theme={theme} muted size="caption">{t("connectMailAddressHint")}</ModalText>
      {invalidAddress && <Message theme={theme} text={t("mailAddressInvalid")} />}
    </View>
    <ActionBar>
      <Button theme={theme} quiet label={t("cancel")} onPress={onCancel} />
      <Button theme={theme} primary label={t("connectMailNext")} onPress={() => {
        const parsed = address.safeParse(email);
        if (parsed.success) confirmAddress(parsed.data);
        else setInvalidAddress(true);
      }} />
    </ActionBar>
  </View>;
  if (connected && !send) return <FormCard theme={theme} icon="Send" title={t("mailOfferSending")}>
    <MailRow theme={theme} label={t("mailConnected")}>{mailboxLabel(connected)}</MailRow>
    <ActionBar>
      <Button theme={theme} outline label={t("mailSendLater")} onPress={() => onDone(connected)} />
      <Button theme={theme} primary label={t("mailSendAuth")} onPress={() => setSend(true)} />
    </ActionBar>
  </FormCard>;
  return <FormCard theme={theme} icon={send ? "Send" : "Mail"} title={t(send ? "mailSendAuth" : "mailConnect")}>
    <MailConnectForm key={send ? "send" : "receive"} {...{ theme, data, id, hostId, mail, send }} initialAddress={confirmedAddress ?? initialAddress} existing={connected}
      onConnected={(connection) => { if (send || connection.send) onDone(connection); else setConnected(connection); }}
      onCancel={() => { if (connected) onDone(connected); else onCancel(); }} />
  </FormCard>;
}

export function MailSettingsLink({ theme, t, hostId, beforeOpen }: { theme: Theme; t: TextFor; hostId?: string; beforeOpen?(): void }) {
  const open = hostId ? settingsByHost.get(hostId) : settingsByHost.values().next().value;
  return open
    ? <TextAction theme={theme} label={t("mailOpenSettings")} onPress={() => { beforeOpen?.(); open(); }} />
    : <Muted theme={theme}>{t("mailOpenSettings")}</Muted>;
}
export function mailboxLabel({ alias, address }: Pick<MailConnection, "alias" | "address">) {
  return alias ? alias + " · " + address : address;
}

export function MailboxFields({ data, theme, mail, value, folder, onChange, initialAddress, requestedFolder, locked, hostId, beforeOpen }: Props & {
  mail: MailSettingsData; value: string; folder: string; onChange(connection: string, folder: string): void;
  initialAddress?: string; requestedFolder?: string; locked?: boolean; beforeOpen?(): void;
}) {
  const { t } = data;
  const available = mail.connections.filter(({ folders, status }) => folders.length && status !== "reauthorize");
  const selected = mail.connections.find(({ id }) => id === value);
  const connection = available.find(({ id }) => id === value);
  const emptyReason = selected?.status === "reauthorize" || !available.length &&
      mail.connections.some(({ status, folders }) => status === "reauthorize" && folders.length)
    ? "mailReauthorize"
    : selected && !selected.folders.length || !available.length && mail.connections.length > 0
      ? "mailNoEventGrant"
      : !available.length || value && !connection ? "mailNoEventMailbox"
        : connection && folder && !connection.folders.some(({ id }) => id === folder) ? "mailEventFolderUnavailable" : undefined;
  const preferredFolder = useCallback((mailbox: MailConnection) => requestedFolder ? mailbox.folders.find(({ id, name }) =>
    [id, name].some((label) => label.toLowerCase() === requestedFolder.toLowerCase()))?.id ?? ""
    : mailbox.folders.find(({ inbox }) => inbox)?.id ?? "", [requestedFolder]);
  useEffect(() => {
    if (value) return;
    const preferred = initialAddress ? available.find(({ address }) => address === initialAddress) : available.length === 1 ? available[0] : undefined;
    if (preferred) onChange(preferred.id, preferredFolder(preferred));
  }, [value, mail.connections, initialAddress, preferredFolder, onChange]);
  if (mail.query.isPending) return <ModalLoading theme={theme} label={t("loading")} />;
  if (mail.query.isError) return <View style={{ gap: 8 }}>
    <Message theme={theme} text={data.label(mail.query.error)} />
    <Button theme={theme} label={t("retry")} onPress={() => void mail.query.refetch()} />
  </View>;
  return <View style={{ gap: 8 }}>
    {(available.length > 0 || value) && <View style={{ ...wrapRow, gap: 10, alignItems: "stretch" }}>
      <MailSelect theme={theme} inline label={t("mailSource")} value={value} disabled={locked}
        placeholder={t("mailChoose")} displayValue={value && !connection ? selected ? mailboxLabel(selected) : t("mailAccountUnavailable") : undefined}
        choices={available.map((item) => ({ value: item.id, label: mailboxLabel(item) }))}
        onChange={(id) => { const next = available.find((connection) => connection.id === id); onChange(id, next ? preferredFolder(next) : ""); }} />
      <MailSelect theme={theme} inline label={t("mailFolder")} value={folder} disabled={!connection || locked}
        placeholder={t("mailFolderHint")}
        displayValue={folder && !connection?.folders.some(({ id }) => id === folder) ? t("mailFolderUnavailable") : undefined}
        choices={connection?.folders.map(({ id, name }) => ({ value: id, label: name })) ?? []}
        onChange={(folder) => onChange(value, folder)} />
    </View>}
    {emptyReason && <>
      <Muted theme={theme}>{t(emptyReason)}</Muted>
      <MailSettingsLink {...{ theme, t, hostId, beforeOpen }} />
    </>}
  </View>;
}

const newRule: MailRule = { field: "from", operator: "equals", value: "" };
export function useMailFilterEditor(initial: MailFilters) {
  const [filters, setFilters] = useState(initial);
  const [invalidRules, setInvalidRules] = useState<ReadonlySet<MailRule>>(() => new Set());
  const valid = mailFilters.safeParse(filters).success;

  function onChange(next: MailFilters) {
    setFilters(next);
    setInvalidRules((shown) => new Set(next.flat().filter((rule) => shown.has(rule))));
  }

  function validateRule(rule: MailRule) {
    if (!mailRule.safeParse(rule).success) setInvalidRules((shown) => new Set([...shown, rule]));
  }

  function revealErrors() {
    setInvalidRules(new Set(filters.flat().filter((rule) => !mailRule.safeParse(rule).success)));
  }

  return { filters, onChange, invalidRules, validateRule, valid, revealErrors };
}

export function MailFilterEditor({ theme, t, filters, onChange, invalidRules, validateRule, disabled }: {
  theme: Theme; t: TextFor; disabled?: boolean;
} & Pick<ReturnType<typeof useMailFilterEditor>, "filters" | "onChange" | "invalidRules" | "validateRule">) {
  const [width, setWidth] = useState(0);
  const { fontSize } = useUiMetrics();
  const stacked = width > 0 && width < Math.max(300, fontSize * 22);
  const narrow = width > 0 && width < Math.max(410, fontSize * 30);
  const edit = (group: number, rule: number, value?: MailRule) => onChange(filters.map((rules, index) =>
    index === group ? value ? rules.map((item, index) => rule === index ? value : item) : rules.filter((_, index) => index !== rule) : rules).filter((rules) => rules.length));
  if (!filters.length) return <View style={{ alignItems: "center" }}>
    <Button theme={theme} outline icon="Plus" label={t("mailAddRule")} disabled={disabled} onPress={() => onChange([[{ ...newRule }]])} />
  </View>;
  return <View style={{ gap: 12 }} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
    {filters.map((rules, group) => <View key={group} style={{ gap: 12, borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 8 }}>
      <View style={{ ...wrapRow, justifyContent: "space-between", gap: 8 }}>
        <ModalText theme={theme} strong>{t(group ? "mailOrGroup" : "mailAndGroup")}</ModalText>
        <Button theme={theme} quiet label={t("mailAddRule")} disabled={disabled || rules.length >= 20}
          onPress={() => onChange(filters.map((item, index) => index === group ? [...item, { ...newRule }] : item))} />
      </View>
      {rules.map((rule, index) => {
        const value = rule.field !== "attachment" && <Field theme={theme} label={t("mailRuleValue")} value={rule.value ?? ""}
          placeholder={t(rule.operator === "domain" || rule.operator === "notDomain" ? "mailDomainHint"
            : rule.field === "from" || rule.field === "recipients" ? "mailRuleAddressHint" : "mailRuleTextHint")}
          error={invalidRules.has(rule) ? t("mailInvalidRuleValue") : undefined} onBlur={() => validateRule(rule)}
          onChangeText={(value) => edit(group, index, { ...rule, value })} editable={!disabled} maxLength={500} />;
        const field = <MailSelect theme={theme} label={t("mailRuleField")} value={rule.field} disabled={disabled}
          choices={(Object.keys(fieldLabel) as MailRule["field"][]).map((field) => ({ value: field, label: t(fieldLabel[field]) }))}
          onChange={(field) => edit(group, index, { field, operator: mailOperators[field][0], value: "" })} />;
        const operator = <MailSelect<MailRule["operator"]> theme={theme} label={t("mailRuleOperator")} value={rule.operator} disabled={disabled}
          choices={mailOperators[rule.field].map((value) => ({ value, label: operatorText(t, rule.field, value) }))}
          onChange={(operator) => edit(group, index, { ...rule, operator })} />;
        const remove = <Button theme={theme} quiet iconOnly icon="X" label={t("mailRemoveRule")} disabled={disabled} onPress={() => edit(group, index)} />;
        return <View key={index} style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
              {stacked ? <>{field}{operator}</> : <View style={{ flexDirection: "row", gap: 10 }}>
                <View style={{ flex: 1, minWidth: 0 }}>{field}</View>
                <View style={{ flex: 1, minWidth: 0 }}>{operator}</View>
                {!narrow && value && <View style={{ flex: 1.5, minWidth: 0 }}>{value}</View>}
              </View>}
              {narrow && value}
            </View>
            <View style={{ marginTop: Math.ceil(Math.max(10, fontSize - 2) * 1.5) + 8 }}>{remove}</View>
          </View>
        </View>;
      })}
    </View>)}
    <View style={{ alignSelf: "flex-start" }}><Button theme={theme} quiet label={t("mailAddGroup")} disabled={disabled || filters.length >= 10}
      onPress={() => onChange([...filters, [{ ...newRule }]])} /></View>
  </View>;
}

export function filterSummary(t: TextFor, filters: MailFilters) {
  return filters.length ? t("mailFilterSummary", { groups: filters.length, terms: filters.reduce((count, rules) => count + rules.length, 0) }) : t("mailAll");
}
export function filterDescription(t: TextFor, filters: MailFilters) {
  return !filters.length ? t("mailAll") : filters.map((group) =>
    group.map((rule) => [t(fieldLabel[rule.field]), operatorText(t, rule.field, rule.operator), rule.field !== "attachment" && rule.value].filter(Boolean).join(" ")).join(" · ")
  ).join(" / ");
}

export function useMailPreview(mail: MailSettingsData, trigger: MailTrigger, automatic = false) {
  const scope = useId();
  const valid = !!trigger.connectionId && !!trigger.folder && mailFilters.safeParse(trigger.filters).success;
  const clean = { source: trigger.source, event: trigger.event, connectionId: trigger.connectionId, folder: trigger.folder, filters: trigger.filters };
  const query = useQuery({ queryKey: ["mail-preview", scope, mail.hostId, mail.id, clean], enabled: automatic && valid, gcTime: 0, retry: false,
    queryFn: async () => (await mail.run({ action: "preview", trigger: clean })).matches ?? [] });
  return { query, valid };
}

export function MailPreview({ data, theme, trigger, automatic, showFilterError, result: { query: preview, valid }, children }: {
  data: AssistantData; theme: Theme; trigger: MailTrigger; automatic?: boolean;
  showFilterError?: boolean; result: ReturnType<typeof useMailPreview>; children?: ReactNode;
}) {
  const { t } = data;
  return <View style={{ gap: 8 }}>
    {automatic ? preview.isFetching ? <ModalLoading theme={theme} label={t("loading")} />
      : !valid ? showFilterError && <Message theme={theme} text={t("mailFilterInvalid")} />
      : preview.isError ? <Button theme={theme} label={t("retry")} onPress={() => void preview.refetch()} /> : null
      : <View style={{ alignSelf: "flex-start" }}><Button theme={theme} outline label={t("mailPreview")} busy={preview.isFetching} disabled={!valid}
        onPress={() => void preview.refetch()} /></View>}
    {children}
    {preview.isError && <Message theme={theme} text={data.label(preview.error)} />}
    {preview.data && <View style={{ gap: 8, backgroundColor: theme.colors.surface0, borderColor: theme.colors.border, borderRadius: 8, borderWidth: 1, padding: 10 }}>
      {!preview.data.length && <Muted theme={theme}>{t("mailPreviewEmpty")}</Muted>}
      {preview.data.map((item, index) => <View key={index} style={{ ...wrapRow, alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexGrow: 1, flexShrink: 1 }}>
          <ModalText theme={theme}>{item.subject || t("mailNoSubject")}</ModalText><Muted theme={theme}>{item.from}</Muted>
        </View>
        <ModalText theme={theme} size="caption" muted color={(item.groups.length || !trigger.filters.length) ? theme.colors.statusSuccess : undefined}>
          {item.groups.length ? t("mailMatchGroup", { groups: item.groups.join(", ") }) : !trigger.filters.length ? t("mailMatch")
            : t(item.unknown ? "mailUnknownMatch" : "mailNoMatch")}
        </ModalText>
      </View>)}
    </View>}
  </View>;
}

export function MailManagement(props: Props & { onClose?(): void; startConnecting?: boolean; onCatalogBack?(): void }) {
  const { theme, data, id, hostId, onClose, startConnecting, onCatalogBack } = props;
  const connectCatalog = Boolean(onCatalogBack);
  const { t } = data;
  const mail = useMail({ data, id, hostId }, true, true);
  const [editing, setEditing] = useState<string>();
  const bots = mail.query.data?.bots ?? [];
  const usage = mail.query.data?.usage ?? [];
  const [selected, setSelected] = useState<true | MailConnection | undefined>(startConnecting ? true : undefined);
  const [send, setSend] = useState(false);
  const [write, setWrite] = useState(false);
  const [merging, setMerging] = useState<{ source: MailConnection; target: MailConnection }>();
  const [removing, setRemoving] = useState<MailConnection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operationData = { ...data, pending: busy, error, setError };
  async function apply(change: MailChange) {
    setError(""); setBusy(true);
    try { await mail.run(change); await mail.query.refetch(); return true; }
    catch (error) { setError(data.label(error)); return false; }
    finally { setBusy(false); }
  }
  if (merging) return <FormCard theme={theme} icon="Mail" title={t("mailMerge")}>
    <MailRow theme={theme} label={t("mailMergeFrom")}>{merging.source.alias || merging.source.address}</MailRow>
    <MailRow theme={theme} label={t("mailMergeInto")}>{merging.target.alias || merging.target.address}</MailRow>
    <Muted theme={theme}>{t("mailMergeHint")}</Muted>
    {mailImpact(merging.source, bots, usage).map((line, index) => <Muted key={index} theme={theme}>{line}</Muted>)}
    {error && <Message theme={theme} text={error} />}
    <ActionBar>
      <Button theme={theme} label={t("cancel")} disabled={busy} onPress={() => setMerging(undefined)} />
      <Button theme={theme} label={t("mailMerge")} primary busy={busy} onPress={() => void apply({
        action: "merge", id: merging.source.id, revision: merging.source.revision ?? "",
        target: merging.target.id, targetRevision: merging.target.revision ?? "",
      }).then((saved) => { if (saved) { setMerging(undefined); setEditing(undefined); } })} />
    </ActionBar>
  </FormCard>;
  if (removing) return <ConfirmDelete theme={theme} data={operationData} title={t("mailRemoveTitle")} description={[t("mailRemoveHint"), ...mailImpact(removing, bots, usage)].join("\n")}
    onCancel={() => setRemoving(undefined)} onDelete={() => void apply({ action: "remove", id: removing.id, revision: removing.revision }).then((done) => { if (done) setRemoving(undefined); })} />;
  if (selected === true) return <View style={{ gap: 8 }}>
    {connectCatalog && <View style={{ alignSelf: "flex-start" }}><Button theme={theme} quiet icon="ArrowLeft"
      label={t("mailSource")} onPress={() => setSelected(undefined)} /></View>}
    <NewMailboxForm {...{ theme, data, id, hostId, mail }} addressFirst={connectCatalog}
      onDone={() => setSelected(undefined)} onCancel={() => setSelected(undefined)} />
  </View>;
  if (selected) return <FormCard theme={theme} icon={send ? "Send" : "Mail"}
    title={t(send ? "mailSendAuth" : write ? "mailWriteAuth" : "mailReconnect")}>
    <MailConnectForm {...{ theme, data, id, hostId, mail, send, write }} existing={selected}
      onConnected={() => setSelected(undefined)} onCancel={() => setSelected(undefined)} />
  </FormCard>;
  return <View style={{ gap: 16 }}>
    {onCatalogBack && <View style={{ alignSelf: "flex-start" }}><Button theme={theme} quiet icon="ArrowLeft"
      label={t("connectMailBack")} onPress={onCatalogBack} /></View>}
    {!connectCatalog && <Muted theme={theme}>{t("mailSharedHint")}</Muted>}
    {mail.query.isPending && <ModalLoading theme={theme} label={t("loading")} />}
    {mail.query.isError && <Message theme={theme} text={data.label(mail.query.error)} />}
    <View style={{ ...wrapRow, justifyContent: connectCatalog ? "space-between" : "flex-start" }}>
      {connectCatalog && <ModalText theme={theme} strong>{t("mailSource")}</ModalText>}
      <Button theme={theme} primary label={t("mailConnect")} icon="Plus" onPress={() => { setSend(false); setWrite(false); setSelected(true); }} />
    </View>
    <View>{mail.connections.map((connection, index) => {
      const { id: mailboxId, address, alias, provider, status, activity, syncedAt } = connection;
      const open = editing === mailboxId;
      const title = alias || address;
      const syncMode = status === "ready" ? activity : undefined;
      const health = t(syncMode ? syncMode === "idle" ? "mailListening" : "mailPolling"
        : status === "ready" ? "mailConnected" : mailStatusLabel[status]);
      const healthColor = status === "ready" ? theme.colors.statusSuccess : theme.colors.statusWarning;
      const detail = [
        connectCatalog || title.toLowerCase() !== address.toLowerCase() ? address : undefined,
        connectCatalog ? t(providerLabel[provider]) : undefined,
        syncMode && syncedAt ? new Date(syncedAt).toLocaleString(data.locale, {
          month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
        }) : undefined,
      ].filter(Boolean).join(" · ");
      const meta = <View style={{ ...wrapRow, gap: 6, minWidth: 0 }}>
        {connectCatalog && !!detail && <ModalText theme={theme} size="caption" muted wrap>{detail}</ModalText>}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View aria-hidden style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: healthColor }} />
          <ModalText theme={theme} size="caption" color={healthColor}>{health}</ModalText>
        </View>
        <Muted theme={theme}>{t(connection.send ? "mailSendingEnabled" : "mailSendingDisabled")}</Muted>
        {!connectCatalog && !!detail && <View style={{ flexShrink: 1, minWidth: 0 }}><ModalText theme={theme} size="caption" muted wrap>{detail}</ModalText></View>}
      </View>;
      return <View key={mailboxId}>
        {connectCatalog ? <View style={{ ...wrapRow, minHeight: 72, gap: 12, paddingVertical: 13, borderBottomWidth: 1, borderColor: theme.colors.border }}>
          <View style={{ width: 28, alignItems: "center" }}>
            <MailProviderIcon key={provider} {...{ theme, provider }} size={provider === "custom" ? 28 : 22} />
          </View>
          <View style={{ flex: 1, minWidth: 130, gap: 3 }}><ModalText theme={theme} strong wrap>{title}</ModalText>{meta}</View>
          <Button theme={theme} quiet icon="Pencil" label={t("connectManageAccount")} accessibleLabel={t("mailEditNamed", { name: title })}
            disabled={busy} onPress={() => { setEditing(open ? undefined : mailboxId); setError(""); }} />
        </View> : <CollectionRow {...{ theme, index, title, meta }} strong tooltip leading={<MailProviderIcon key={provider} {...{ theme, provider }} />}
          editLabel={t("mailEditNamed", { name: title })}
          onEdit={() => { if (!busy) { setEditing(open ? undefined : mailboxId); setError(""); } }} />}
        {open && <View style={{ gap: 8, marginBottom: 12 }}>
          <MailConnectionEditor {...{ theme, data, connection, bots, usage, busy, apply }}>
            {!!connection.mergeCandidates?.length && <MailSelect theme={theme} label={t("mailMerge")}
              value="" disabled={busy} placeholder={t("mailChoose")} choices={mail.connections
                .filter(({ id }) => connection.mergeCandidates?.includes(id))
                .map(({ id, alias, address: emailAddress }) => ({ value: id, label: (alias || emailAddress) + " · " + id.slice(0, 8) }))}
              onChange={(id) => { const target = mail.connections.find((item) => item.id === id); if (target) setMerging({ source: connection, target }); }} />}
            <ActionBar leading={<Button theme={theme} primary danger label={t("mailRemove")} disabled={busy}
              onPress={() => setRemoving(connection)} />}>
              <Button theme={theme} outline label={t("mailRefreshFolders")} disabled={busy}
                onPress={() => void apply({ action: "folders", id: mailboxId })} />
              {microsoft(connection.provider) && !connection.writable && <Button theme={theme} outline label={t("mailWriteAuth")} disabled={busy}
                onPress={() => { setSend(false); setWrite(true); setSelected(connection); }} />}
              <Button theme={theme} outline={status === "ready"} primary={status !== "ready"}
                label={t("mailReconnect")} disabled={busy} onPress={() => { setSend(false); setWrite(false); setSelected(connection); }} />
              <Button theme={theme} outline={status !== "ready" || connection.send} primary={status === "ready" && !connection.send}
                label={t(connection.send ? "mailRevokeSend" : "mailSendAuth")} disabled={busy}
                onPress={() => connection.send ? void apply({ action: "revoke_send", id: mailboxId }) : (setSend(true), setWrite(false), setSelected(connection))} />
            </ActionBar>
          </MailConnectionEditor>
          <MailExemptions {...{ theme, data, connection, bots, busy, apply }} />
        </View>}
      </View>;
    })}</View>
    {error && <Message theme={theme} text={error} />}
    {onClose && <ActionBar><Button theme={theme} label={t("reviewClose")} onPress={onClose} /></ActionBar>}
  </View>;
}

function MailProviderIcon({ theme, provider, size = 18 }: { theme: Theme; provider: MailProvider; size?: number }) {
  const [failed, setFailed] = useState(false);
  const uri = provider === "custom" ? connectIcons.mail : microsoft(provider) ? connectIcons.outlook : mailProviderIcons[provider];
  return <View aria-hidden style={{ width: size, height: size, flexShrink: 0 }}>
    {uri && !failed ? <Image source={{ uri }} style={{ width: size, height: size }} resizeMode="contain" onError={() => setFailed(true)} />
      : <Icon name="Mail" size={18} color={theme.colors.foregroundMuted} />}
  </View>;
}

type MailBot = { id: string; name: string };
type MailUsage = { connectionId: string; botId: string; name: string };
const exemptionLabel = {
  markRead: "mailExemptMarkRead", bulkMarkRead: "mailBulkRead", trash: "mailGrantTrash",
  sendChat: "mailExemptSendChat", sendSchedule: "mailExemptSendSchedule", sendEvent: "mailExemptSendEvent",
} as const;

export function mailImpact(connection: MailConnection, bots: MailBot[], usage: MailUsage[]) {
  const names = new Map(bots.map(({ id, name }) => [id, name]));
  return usage.filter(({ connectionId }) => connectionId === connection.id)
    .map(({ botId, name }) => (names.get(botId) ?? botId) + " · " + name);
}

function MailConnectionEditor({ theme, data, connection, bots, usage, busy, apply, children }: {
  theme: Theme; data: AssistantData; connection: MailConnection; bots: MailBot[]; usage: MailUsage[]; busy: boolean;
  children: ReactNode; apply(change: MailChange): Promise<boolean>;
}) {
  const { t } = data;
  const [alias, setAlias] = useState(connection.alias ?? "");
  const revision = connection.revision ?? "";
  const events = mailImpact(connection, bots, usage);
  async function saveName() {
    if (!busy && alias.trim() !== (connection.alias ?? "")) await apply({ action: "rename", id: connection.id, revision, alias });
  }
  return <>
    <View style={{ ...wrapRow, alignItems: "flex-end", padding: 12, borderRadius: 8, backgroundColor: theme.colors.surface2 }}>
      <View style={{ flexGrow: 1, flexBasis: 170, minWidth: 0 }}>
        <Field theme={theme} label={t("mailAlias")} value={alias} onChangeText={setAlias} maxLength={120} editable={!busy}
          onSubmitEditing={() => void saveName()} />
      </View>
      <Button theme={theme} label={t("save")} outline matchField disabled={busy || alias.trim() === (connection.alias ?? "")}
        onPress={() => void saveName()} />
    </View>
    <Disclosure theme={theme} icon="Settings" title={t("mailConnectionSettings")}>
      {!!events.length && <View style={{ gap: 4 }}>
        <ModalText theme={theme} strong size="caption">{t("mailEventUsage")}</ModalText>
        {events.map((event, index) => <Muted key={index} theme={theme}>{event}</Muted>)}
      </View>}
      <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 4 }}>{children}</View>
    </Disclosure>
  </>;
}

function MailExemptions({ theme, data, connection, bots, busy, apply }: {
  theme: Theme; data: AssistantData; connection: MailConnection; bots: MailBot[]; busy: boolean;
  apply(change: MailChange): Promise<boolean>;
}) {
  const { t } = data;
  const { target } = useUiMetrics();
  const [draft, setDraft] = useState<{ botId: string; actions: MailReviewAction[]; revision: string; existing: boolean }>();
  const saved = connection.reviewExemptions ?? [];
  const available = bots.filter(({ id }) => !saved.some(({ botId }) => botId === id));
  const name = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;
  function edit(botId: string, actions: readonly MailReviewAction[], existing: boolean) {
    setDraft({ botId, actions: [...actions], revision: connection.revision ?? "", existing });
  }

  const add = !!available.length && <Button theme={theme} primary icon="Plus" label={t("mailAddReviewExemption")}
    disabled={busy} onPress={() => edit("", defaultMailExemptions, false)} />;
  return <Disclosure theme={theme} icon="Shield" title={t("mailReviewExemptions")}>
    {draft ? <>
      {draft.existing ? <ModalText theme={theme} strong>{name(draft.botId)}</ModalText>
        : <MailSelect theme={theme} label={t("mailGrantTarget")} value={draft.botId} disabled={busy} placeholder={t("mailChooseReviewBot")}
          choices={available.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(botId) => setDraft({ ...draft, botId })} />}
      <View>
        {mailReviewAction.options.map((action) => {
          const checked = draft.actions.includes(action);
          return <Pressable key={action} accessibilityRole="checkbox" accessibilityState={{ checked }} disabled={busy}
            style={{ ...wrapRow, gap: 8, minHeight: target }} onPress={() => setDraft({
              ...draft, actions: checked ? draft.actions.filter((entry) => entry !== action) : [...draft.actions, action],
            })}>
            <Icon name={checked ? "SquareCheck" : "Square"} size={16} color={checked ? theme.colors.accent : theme.colors.foregroundMuted} />
            <ModalText theme={theme}>{t(exemptionLabel[action])}</ModalText>
          </Pressable>;
        })}
      </View>
      {draft.revision !== connection.revision && <Message theme={theme} text={t("mailChanged")} />}
      <ActionBar>
        <Button theme={theme} outline label={t("cancel")} disabled={busy} onPress={() => setDraft(undefined)} />
        <Button theme={theme} primary label={t("save")} busy={busy}
          disabled={!draft.botId || draft.revision !== connection.revision || (!draft.existing && !available.some(({ id }) => id === draft.botId))}
          onPress={() => void apply({ action: "review_exemptions", id: connection.id, revision: draft.revision,
            exemption: { botId: draft.botId, actions: draft.actions } }).then((done) => { if (done) setDraft(undefined); })} />
      </ActionBar>
    </> : saved.length ? <>
      <View style={{ ...wrapRow, justifyContent: "space-between" }}>
        <View style={{ flexShrink: 1, minWidth: 0 }}><Muted theme={theme}>{t("mailReviewExemptionsHint")}</Muted></View>
        {add}
      </View>
      <View>{saved.map(({ botId, actions }, index) => <CollectionRow
        key={botId} {...{ theme, index }} title={name(botId)} strong tooltip
        meta={actions.length ? actions.map((action) => t(exemptionLabel[action])).join(" · ") : t("mailAllOperationsReviewed")}
        editLabel={t("mailEditNamed", { name: name(botId) })} onEdit={() => { if (!busy) edit(botId, actions, true); }} />)}</View>
    </> : add && <View style={{ alignItems: "center", paddingVertical: 12 }}>{add}</View>}
  </Disclosure>;
}
