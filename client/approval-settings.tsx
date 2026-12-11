import { useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { approvalSettings } from "../shared/approval-settings";
import { globalContextLimit, globalContextSettings } from "../shared/global-context";
import type { z } from "zod";
import { messages } from "./strings";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useAssistantData } from "./data";
import { ConnectSettings } from "./connect";
import { Field, ModalText, Muted, wrapRow, useUiMetrics, ModalLoading } from "./ui";

type GeneralValues = z.output<typeof approvalSettings.schema>;

const approvalToggles = [
  { key: "approveSkillChanges" },
  { key: "approveTaskChanges", hint: "approveTaskChangesHint" },
  { key: "approveMcpChanges", hint: "approveMcpChangesHint" },
  { key: "autoExtractMemories", hint: "autoExtractHint" },
] as const;

function GeneralSettings({ theme, layout }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const settings = useSettings(approvalSettings);
  const previousContext = useSettings(globalContextSettings);
  const [draft, setDraft] = useState<{ changes: Partial<GeneralValues>; saveAt: number }>();
  const [contextText, setContextText] = useState<string>();
  const flush = useRef<(() => void) | undefined>(undefined);
  const saving = useRef(false);

  useEffect(() => {
    flush.current = undefined;
    if (!draft || settings.status !== "ready" || settings.saving || settings.saveError) return;
    const changes = { ...draft.changes };
    if (changes.globalContext !== undefined) changes.globalContext = changes.globalContext.trim();
    const keys = Object.keys(changes) as (keyof GeneralValues)[];
    const commit = () => {
      clearTimeout(timer);
      flush.current = undefined;
      if (saving.current) return;
      const clearSaved = () => setDraft((current) => {
        if (!current) return;
        const remaining = { ...current.changes };
        for (const key of keys) {
          if (remaining[key] === draft.changes[key]) delete remaining[key];
        }
        return Object.keys(remaining).length ? { ...current, changes: remaining } : undefined;
      });
      if (keys.every((key) => settings.values[key] === changes[key])) {
        clearSaved();
        return;
      }
      saving.current = true;
      void settings.save({ ...settings.values, ...changes }, settings.revision).then((ok) => {
        saving.current = false;
        if (ok) clearSaved();
      });
    };
    const timer = setTimeout(commit, Math.max(0, draft.saveAt - Date.now()));
    flush.current = commit;
    return () => clearTimeout(timer);
  }, [draft, settings]);

  useEffect(() => () => flush.current?.(), []);

  function edit(changes: Partial<GeneralValues>, delay = 0) {
    setDraft((current) => ({ changes: { ...current?.changes, ...changes }, saveAt: Date.now() + delay }));
  }

  if (settings.status === "loading" ||
      (settings.status === "ready" && settings.values.globalContext === undefined && previousContext.status === "loading")) {
    return <ModalLoading theme={theme} label={t("loading")} />;
  }
  if (settings.status !== "ready") return <SettingsAction label={t("failed")} actionLabel={t("retry")} onPress={settings.reload} />;
  if (settings.values.globalContext === undefined && previousContext.status !== "ready") {
    return <SettingsAction label={t("failed")} actionLabel={t("retry")} onPress={previousContext.reload} />;
  }

  const values = { ...settings.values, ...draft?.changes };
  const context = contextText ?? values.globalContext ?? (previousContext.status === "ready" ? previousContext.values.instructions : "");

  return <View style={{ gap: 16 }}>
    {settings.saveError && <SettingsAction label={t("generalSettingsSaveFailed")} actionLabel={t("retry")}
      onPress={() => { void settings.reload().then(() => setDraft((current) => current && { ...current, saveAt: Date.now() })); }} />}
    <View style={{ padding: layout.compact ? 12 : 16, borderRadius: 8, gap: 8, backgroundColor: theme.colors.surface2 }}>
      <Field theme={theme} label={t("globalContext")} placeholder={t("globalContextExample")} value={context}
        maxLength={globalContextLimit} multiline onChangeText={(globalContext) => {
          setContextText(globalContext);
          edit({ globalContext }, 500);
        }} onBlur={() => {
          setContextText(undefined);
          setDraft((current) => current && { ...current, saveAt: Date.now() });
        }} />
      <Muted theme={theme}>{t("globalContextHint")}</Muted>
    </View>
    <SettingsSection title={t("approvals")}>
      <SettingsCard>
        {approvalToggles.map(({ key, ...option }) => <SettingsSwitch key={key} label={t(key)}
          hint={"hint" in option ? t(option.hint) : undefined} value={values[key]}
          onValueChange={(value) => edit({ [key]: value })} />)}
        <SettingsRow label={t("approvalScope")} />
      </SettingsCard>
    </SettingsSection>
  </View>;
}

export function BotPluginSettings(props: PluginSurfaceProps & { mailInitially?: boolean }) {
  const { theme, host, mailInitially } = props;
  const data = useAssistantData();
  const { t } = data;
  const { target } = useUiMetrics();
  const [mail, setMail] = useState(!!mailInitially);
  useEffect(() => { if (mailInitially) setMail(true); }, [mailInitially]);
  return <View style={{ gap: 16 }}>
    <View accessibilityRole="tablist" accessibilityLabel={t("pluginSettings")} style={wrapRow}>
      {[false, true].map((value) => <Pressable key={String(value)} accessibilityRole="tab"
        accessibilityState={{ selected: mail === value }} onPress={() => setMail(value)}
        style={{ minHeight: target, justifyContent: "center", padding: 8, borderRadius: 8, backgroundColor: mail === value ? theme.colors.surface2 : "transparent" }}>
        <ModalText theme={theme} strong={mail === value}>{t(value ? "connectApps" : "pluginBasics")}</ModalText>
      </Pressable>)}
    </View>
    <View role="tabpanel" style={mail ? { display: "none" } : undefined}>
      <GeneralSettings key={host.id} {...props} />
    </View>
    {mail && <View role="tabpanel" style={{ paddingBottom: 16 }}>
      <ConnectSettings key={host.id + String(mailInitially)} theme={theme} hostId={host.id} mailInitially={!!mailInitially} />
    </View>}
  </View>;
}
