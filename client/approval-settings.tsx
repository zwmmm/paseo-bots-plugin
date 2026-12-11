import { useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { approvalSettings } from "../shared/approval-settings";
import { globalContextLimit, globalContextSettings } from "../shared/global-context";
import type { z } from "zod";
import { messages } from "./strings";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { useAssistantData } from "./data";
import { ConnectSettings } from "./connect";
import { ActionBar, Button, Field, ModalText, Muted, Status, wrapRow, useUiMetrics, ModalLoading } from "./ui";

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
  const [draft, setDraft] = useState<{ changes: Partial<GeneralValues>; revision?: string }>();
  const [saved, setSaved] = useState(false);
  if (settings.status === "loading" ||
      (settings.status === "ready" && settings.values.globalContext === undefined && previousContext.status === "loading")) {
    return <ModalLoading theme={theme} label={t("loading")} />;
  }
  if (settings.status !== "ready") return <SettingsAction label={t("failed")} actionLabel={t("retry")} onPress={settings.reload} />;
  if (settings.values.globalContext === undefined && previousContext.status !== "ready") {
    return <SettingsAction label={t("failed")} actionLabel={t("retry")} onPress={previousContext.reload} />;
  }

  const current = {
    ...settings.values,
    globalContext: settings.values.globalContext ?? (previousContext.status === "ready" ? previousContext.values.instructions : ""),
  };
  const values = { ...current, ...draft?.changes };
  const next = { ...values, globalContext: values.globalContext.trim() };
  const changed = (Object.keys(current) as (keyof typeof current)[]).some((key) => current[key] !== next[key]);
  const { revision } = settings;
  const changedElsewhere = draft?.revision !== undefined && draft.revision !== revision;
  const error = changedElsewhere ? t("generalSettingsChanged") : settings.saveError ? t("generalSettingsSaveFailed") : undefined;

  function edit(changes: Partial<GeneralValues>) {
    setDraft((draft) => ({ changes: { ...draft?.changes, ...changes }, revision: draft?.revision ?? revision }));
    setSaved(false);
  }

  return <View style={{ gap: 16 }}>
    <View>
      <Status theme={theme} text={error} />
      <ActionBar>
        {saved && <View accessibilityLiveRegion="polite"><Muted theme={theme}>{t("generalSettingsSaved")}</Muted></View>}
        {error && <Button theme={theme} label={t("generalSettingsReload")} outline onPress={() => {
          void settings.reload().then(() => setDraft((current) => current && { changes: current.changes }));
        }} />}
        <Button theme={theme} label={t("save")} primary busy={settings.saving}
          disabled={changedElsewhere || !changed} onPress={() => {
            void settings.save(next, revision).then((ok) => {
              if (ok) { setDraft(undefined); setSaved(true); }
            });
          }} />
      </ActionBar>
    </View>
    <View style={{ padding: layout.compact ? 12 : 16, borderRadius: 8, gap: 8, backgroundColor: theme.colors.surface2 }}>
      <Field theme={theme} label={t("globalContext")} placeholder={t("globalContextExample")} value={values.globalContext}
        maxLength={globalContextLimit} multiline editable={!settings.saving} onChangeText={(globalContext) => edit({ globalContext })} />
      <Muted theme={theme}>{t("globalContextHint")}</Muted>
    </View>
    <SettingsSection title={t("approvals")}>
      <SettingsCard>
        {approvalToggles.map(({ key, ...option }) => <SettingsSwitch key={key} label={t(key)}
          hint={"hint" in option ? t(option.hint) : undefined} value={values[key]} disabled={settings.saving}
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
    <View role="tabpanel" style={mail ? { paddingBottom: 16 } : undefined}>{mail ? <ConnectSettings key={host.id + String(mailInitially)} theme={theme} hostId={host.id} mailInitially={!!mailInitially} />
      : <GeneralSettings key={host.id} {...props} />}</View>
  </View>;
}
