import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import type { z } from "zod";
import type { McpAccessInput, McpPreset, McpServer, McpSettingsChange, McpSettingsEntry } from "../shared/private-mcp";
import { AgentSelect } from "./bot-agent-settings";
import { assistantErrorKey, useAssistantData, type AssistantData } from "./data";
import type { privateMcpAuth } from "./private-mcp-timeline";
import { Card } from "./rnr/card";
import { ActionBar, Button, CardTitle, ConfirmDelete, Field, ModalLoading, ModalState, ModalText, Muted, Status, UiMetrics, fieldPadding, wrapRow, type Theme } from "./ui";

const transports = { http: "mcpHttp", stdio: "mcpStdio" } as const;
const statusKeys = { pending: "mcpPending", applied: "mcpApplied", failed: "mcpReopenFailed", unsupported: "mcpUnsupported" } as const;
const initial = { name: "", enabled: true, type: "http" as McpServer["connection"]["type"], url: "", command: "", args: "",
  preset: "custom" as McpPreset | "custom" };
const presets = { custom: "mcpCustom", npx: "mcpNpx", npm: "mcpNpm", node: "mcpNode" } as const;
const presetArgs = { npx: ["--yes"], npm: ["run", "--silent"], node: [] };
const sources = { value: "mcpPlainValue", secret: "mcpSecretValue", host: "mcpHostEnvironment" } as const;
type Row = { id: number; name: string; value: string; saved?: boolean };
type EnvRow = Row & { source: keyof typeof sources };
const columnGap = 10;
const groupPadding = 16;
const selectChromeWidth = 2 * (fieldPadding + 1) + 8 + 13;

export function PrivateMcpAuthNotice({ theme, layout, host, agentId, item: { data: { botId, serverIds } } }:
  PluginTimelineItemProps<z.infer<typeof privateMcpAuth>>) {
  const { t, call } = useAssistantData();
  const { data } = useQuery({
    queryKey: ["assistants", botId, "mcp-auth-notice", host.id, agentId, serverIds], retry: false,
    queryFn: () => call({ op: "mcp", id: botId, hostId: host.id, change: { action: "auth-notice", agentId, serverIds } }),
  });
  const names = data?.mcpNoticeNames;
  const title = names?.length === serverIds.length ? t("mcpAuthFailedNamed", { names: names.join(", ") }) : t("mcpAuthFailed");
  return <UiMetrics compact={layout.compact || layout.platform !== "web"}>
    <Card style={{ padding: 12, gap: 6, borderRadius: 8, borderWidth: 1, backgroundColor: theme.colors.surface1, borderColor: theme.colors.border }}>
      <CardTitle theme={theme} icon="TriangleAlert" tone={theme.colors.statusWarning}>{title}</CardTitle>
      <Muted theme={theme}>{t("mcpAuthRepair")}</Muted>
    </Card>
  </UiMetrics>;
}

export function McpSettings({ theme, data, id, hostId, hasChat }: {
  theme: Theme; data: AssistantData; id: string; hostId?: string; hasChat: boolean;
}) {
  const { t } = data;
  const query = useQuery({
    queryKey: ["assistants", id, "mcp", hostId],
    queryFn: () => data.call({ op: "mcp", id, hostId, change: { action: "list" } }),
    retry: false,
  });
  const [entry, setEntry] = useState<McpSettingsEntry | null>();
  const [form, setForm] = useState(initial);
  const [headers, setHeaders] = useState<Row[]>([]);
  const [env, setEnv] = useState<EnvRow[]>([]);
  const nextRow = useRef(0);
  const launchers = useQuery({
    queryKey: ["assistants", id, "mcp-launchers", hostId],
    queryFn: () => data.call({ op: "mcp", id, hostId, change: { action: "launchers" } }),
    enabled: entry !== undefined && form.type === "stdio",
    retry: false,
  });
  const [error, setError] = useState<ReturnType<typeof assistantErrorKey> | "mcpPresetTarget">();
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [menu, setMenu] = useState<string | number>();
  const [formWidth, setFormWidth] = useState(0);
  const [httpLabelWidth, setHttpLabelWidth] = useState(0);
  const servers = query.data?.mcpServers ?? [];
  const state = query.data?.mcpStatus;

  function open(item: McpSettingsEntry | null) {
    setEntry(item);
    setError(undefined);
    setDeleting(false);
    setMenu(undefined);
    const access = item?.access;
    setHeaders(access?.type === "http" ? access.headers.map((name) => ({ id: nextRow.current++, name, value: "", saved: true })) : []);
    setEnv(access?.type === "stdio" ? access.env.map((row) => ({ id: nextRow.current++, name: row.name, source: row.source,
      value: row.source === "host" ? row.variable : row.source === "value" ? row.value : "", saved: row.source === "secret" })) : []);
    if (!item) setForm(initial);
    else {
      const { name, enabled, connection } = item;
      setForm({ ...initial, name, enabled, type: connection.type, ...(connection.type === "http"
        ? { url: connection.url } : { command: connection.command, args: connection.args.length ? JSON.stringify(connection.args) : "",
          preset: access?.type === "stdio" ? access.preset ?? "custom" : "custom" }) });
    }
  }

  function clearForm() {
    setEntry(undefined);
    setForm(initial);
    setHeaders([]);
    setEnv([]);
    setMenu(undefined);
  }

  async function change(change: McpSettingsChange | { action: "reopen" }) {
    setBusy(true);
    setError(undefined);
    try {
      await data.call({ op: "mcp", id, hostId, change });
      clearForm();
      setDeleting(false);
    } catch (error) {
      setError(assistantErrorKey(error instanceof Error ? error.message : ""));
    } finally {
      await query.refetch();
      setBusy(false);
    }
  }

  function save() {
    let args: string[] = [];
    if (form.type === "stdio" && form.args.trim()) {
      try {
        const value: unknown = JSON.parse(form.args);
        if (!Array.isArray(value) || value.some((arg) => typeof arg !== "string")) throw new Error();
        args = value;
      } catch {
        setError("mcpArgsHint");
        return;
      }
    }
    if (form.type === "stdio" && form.preset !== "custom") {
      const prefix = launchers.data?.mcpLaunchers?.[form.preset]?.prefix ?? [];
      const targets = args.slice(prefix.length + (form.preset === "npm" ? 1 : 0));
      if (!targets.some((arg) => arg.trim() && !arg.startsWith("-"))) {
        setError("mcpPresetTarget");
        return;
      }
    }
    const server: McpServer = {
      name: form.name, enabled: form.enabled,
      connection: form.type === "http" ? { type: "http", url: form.url } : { type: "stdio", command: form.command, args },
    };
    if (!server.name.trim() || (form.type === "http" ? !form.url.trim() : !form.command.trim())) {
      setError("mcpInvalid");
      return;
    }
    let access: McpAccessInput | undefined;
    if (form.type === "http" && (headers.length || entry?.access)) {
      access = { type: "http", headers: headers.map(({ name, value, saved }) => ({ name: name.trim(),
        ...(value || !saved ? { value } : {}) })) };
    } else if (form.type === "stdio" && (env.length || form.preset !== "custom" || entry?.access)) {
      access = { type: "stdio", ...(form.preset === "custom" ? {} : { preset: form.preset }),
        env: env.map(({ name, source, value, saved }) => source === "host" ? { name: name.trim(), source, variable: value.trim() }
          : source === "secret" && saved && !value ? { name: name.trim(), source } : { name: name.trim(), source, value }) };
    }
    if (access && (access.type === "http" ? access.headers : access.env).some(({ name }) => !name)) {
      setError("mcpInvalidAccess");
      return;
    }
    void change(entry ? { action: "edit", id: entry.id, version: entry.version, patch: server, access }
      : { action: "create", server, access });
  }

  if (!query.data) {
    if (!query.isError) return <ModalLoading theme={theme} label={t("loading")} />;
    return <ModalState theme={theme} text={data.label(query.error)} icon="CircleAlert" error>
      <Button theme={theme} label={t("retry")} onPress={() => void query.refetch()} />
    </ModalState>;
  }
  if (entry && deleting) return <ConfirmDelete theme={theme} data={{ t, error: error ? t(error) : "", pending: busy }}
    title={t("mcpDeleteTitle")} description={entry.name} onCancel={() => { setDeleting(false); setError(undefined); }}
    onDelete={() => void change({ action: "delete", id: entry.id, version: entry.version })} />;
  if (entry !== undefined) {
    const narrow = !httpLabelWidth ||
      formWidth < 2 * (groupPadding + Math.ceil(httpLabelWidth) + selectChromeWidth) + columnGap;
    const transportLabel = t("mcpTransport");
    const choices = (["http", "stdio"] as const).map((value) => ({ value, label: t(transports[value]) }));
    const patch = (value: Partial<typeof form>) => { setForm((previous) => ({ ...previous, ...value })); setError(undefined); };
    const fieldError = (key: typeof error) => error && error === key ? t(error) : undefined;
    const connectionField = form.type === "http" ? "mcpUrlHint" : "mcpCommandHint";
    const selectMenu = (key: string | number) => ({ expanded: menu === key,
      onToggle: () => setMenu((current) => current === key ? undefined : key), onClose: () => setMenu(undefined) });
    const presetChoices = (Object.keys(presets) as (keyof typeof presets)[])
      .filter((value) => value === "custom" || value === form.preset || launchers.data?.mcpLaunchers?.[value])
      .map((value) => ({ value, label: t(presets[value]) }));
    const sourceChoices = (Object.keys(sources) as (keyof typeof sources)[]).map((value) => ({ value, label: t(sources[value]) }));
    const rowField = { flex: 1, minWidth: 0 };
    const headerMode = form.type === "http";
    const rows = headerMode ? headers : env;
    const removeRow = (row: Row) => <Button theme={theme} label={t("remove")} accessibleLabel={`${t("remove")} ${row.name || t(headerMode ? "mcpHeaderName" : "mcpEnvName")}`}
      icon="Trash2" iconOnly quiet danger disabled={busy} onPress={() => {
        if (headerMode) setHeaders((items) => items.filter(({ id }) => id !== row.id));
        else setEnv((items) => items.filter(({ id }) => id !== row.id));
        setError(undefined);
      }} />;
    function updateHeader(id: number, value: Partial<Row>) {
      setHeaders((items) => items.map((row) => row.id === id ? { ...row, ...value } : row));
      setError(undefined);
    }
    function updateEnv(id: number, value: Partial<EnvRow>) {
      setEnv((items) => items.map((row) => row.id === id ? { ...row, ...value } : row));
      setError(undefined);
    }
    return <View style={{ gap: 16 }}>
      <ModalText theme={theme} strong size="title">{t(entry ? "mcpEdit" : "mcpAdd")}</ModalText>
      <View onLayout={({ nativeEvent }) => setFormWidth(nativeEvent.layout.width)}
        style={{ gap: 12, padding: narrow ? 12 : groupPadding, borderRadius: 8, backgroundColor: theme.colors.surface2 }}>
        <View aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
          style={{ position: "absolute", left: 0, right: 0, flexDirection: "row", opacity: 0 }}>
          <View style={{ flexShrink: 0 }} onLayout={({ nativeEvent }) => setHttpLabelWidth(nativeEvent.layout.width)}>
            <ModalText theme={theme} numberOfLines={1}>{t("mcpHttp")}</ModalText>
          </View>
        </View>
        <View style={{ flexDirection: narrow ? "column" : "row", gap: narrow ? 12 : columnGap }}>
          <View style={narrow ? undefined : { flex: 1, minWidth: 0 }}><Field theme={theme} label={t("name")}
            value={form.name} placeholder={t("mcpNamePlaceholder")} onChangeText={(name) => patch({ name })}
            maxLength={80} editable={!busy} autoFocus /></View>
          <View style={{ ...(narrow ? {} : { flex: 1 }), minWidth: 0, gap: 8 }}>
            <ModalText theme={theme} strong size="caption">{transportLabel}</ModalText>
            <AgentSelect key={narrow ? "column" : "row"} theme={theme} fillHeight={!narrow}
              field={{ key: "transport", label: transportLabel, value: form.type, choices,
              disabled: busy, change: (type) => patch({ type }) }}
              {...selectMenu("transport")} />
          </View>
        </View>
        {form.type === "http" ? <Field theme={theme} label={t("mcpUrl")} value={form.url}
          placeholder="https://example.com/mcp" onChangeText={(url) => patch({ url })} keyboardType="url"
          editable={!busy} code error={fieldError("mcpUrlHint")} /> : <>
          <View style={{ gap: 8 }}>
            <ModalText theme={theme} strong size="caption">{t("mcpPreset")}</ModalText>
            <AgentSelect theme={theme} field={{ key: "preset", label: t("mcpPreset"), value: form.preset, choices: presetChoices, disabled: busy,
              change: (preset) => {
                if (preset === form.preset) return;
                if (preset === "custom") { patch({ preset }); return; }
                const launcher = launchers.data?.mcpLaunchers?.[preset];
                if (launcher) patch({ preset, command: launcher.command, args: JSON.stringify([...launcher.prefix, ...presetArgs[preset]]) });
              } }} {...selectMenu("preset")} />
            {launchers.isError && <View style={wrapRow}><Muted theme={theme}>{t("mcpPresetUnavailable")}</Muted>
              <Button theme={theme} label={t("retry")} quiet disabled={busy} onPress={() => void launchers.refetch()} /></View>}
          </View>
          <Field theme={theme} label={t("mcpCommand")}
          value={form.command} placeholder="/usr/local/bin/mcp-server" onChangeText={(command) => patch({ command })}
          editable={!busy} code error={fieldError("mcpCommandHint")} /></>}
        {error !== connectionField && <Muted theme={theme}>{t(connectionField)}</Muted>}
        {form.type === "stdio" && <>
          <Field theme={theme} label={t("mcpArgs")} value={form.args} placeholder={'["--mode", "read-only"]'}
            onChangeText={(args) => patch({ args })} editable={!busy} code multiline error={fieldError("mcpArgsHint")} />
          {error !== "mcpArgsHint" && <Muted theme={theme}>{t("mcpArgsHint")}</Muted>}
          {form.preset === "npm" && <Muted theme={theme}>{t("mcpNpmCwd")}</Muted>}
        </>}
        <SettingsSwitch label={t("mcpEnabled")} value={form.enabled} disabled={busy} onValueChange={(enabled) => patch({ enabled })} />
      </View>
      <View style={{ gap: 12, padding: narrow ? 12 : groupPadding, borderRadius: 8, backgroundColor: theme.colors.surface2 }}>
        <View style={{ ...wrapRow, justifyContent: "space-between" }}>
          <ModalText theme={theme} strong>{t(headerMode ? "mcpHeaders" : "mcpEnv")}</ModalText>
          <Button theme={theme} label={t(headerMode ? "mcpAddHeader" : "mcpAddEnv")} icon="Plus" quiet disabled={busy || rows.length >= 32}
            onPress={() => {
              const row = { id: nextRow.current++, name: "", value: "" };
              if (headerMode) setHeaders((items) => [...items, row]);
              else setEnv((items) => [...items, { ...row, source: "value" }]);
              setError(undefined);
            }} />
        </View>
        {headerMode && headers.some(({ saved }) => saved) && <Muted theme={theme}>{t("mcpKeepSaved")}</Muted>}
        {headerMode ? headers.map((row) => <View key={row.id} style={{ flexDirection: "row", alignItems: "flex-end", gap: columnGap }}>
          <View style={rowField}><Field theme={theme} label={t("mcpHeaderName")} value={row.name} code editable={!busy}
            placeholder="Authorization" onChangeText={(name) => updateHeader(row.id, { name })} maxLength={128} /></View>
          <View style={rowField}><Field theme={theme} label={t("mcpRowValue")} value={row.value} code secure editable={!busy}
            placeholder={row.saved ? t("mcpSaved") : "Bearer …"} onChangeText={(value) => updateHeader(row.id, { value })} maxLength={8192} /></View>
          {removeRow(row)}
        </View>) : env.map((row) => <View key={row.id} style={{ gap: 12 }}>
          <View style={{ flexDirection: narrow ? "column" : "row", gap: columnGap }}>
            <View style={narrow ? undefined : rowField}><Field theme={theme} label={t("mcpEnvName")} value={row.name} code editable={!busy}
              placeholder="MCP_MODE" onChangeText={(name) => updateEnv(row.id, { name })} maxLength={128} /></View>
            <View style={{ ...(narrow ? {} : rowField), gap: 8 }}>
              <ModalText theme={theme} strong size="caption">{t("mcpValueSource")}</ModalText>
              <AgentSelect theme={theme} field={{ key: String(row.id), label: t("mcpValueSource"), value: row.source, choices: sourceChoices, disabled: busy,
                change: (source) => { if (source !== row.source) updateEnv(row.id, { source, value: "", saved: false }); } }} {...selectMenu(row.id)} />
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: columnGap }}>
            <View style={rowField}><Field theme={theme} label={t(row.source === "host" ? "mcpHostVariable" : "mcpRowValue")} value={row.value}
              placeholder={row.source === "host" ? "MCP_API_KEY" : row.saved ? t("mcpKeepSaved") : undefined}
              code secure={row.source === "secret"} editable={!busy} onChangeText={(value) => updateEnv(row.id, { value })}
              maxLength={row.source === "host" ? 128 : 8192} /></View>
            {removeRow(row)}
          </View>
        </View>)}
      </View>
      {error && error !== connectionField && error !== "mcpArgsHint" && <Status theme={theme} text={t(error)} />}
      <ActionBar leading={entry && <Button theme={theme} label={t("remove")} danger quiet disabled={busy}
        onPress={() => { setError(undefined); setDeleting(true); }} />}>
        <Button theme={theme} label={t("cancel")} outline disabled={busy} onPress={() => { clearForm(); setError(undefined); }} />
        <Button theme={theme} label={t("save")} primary busy={busy} onPress={save} />
      </ActionBar>
    </View>;
  }
  const add = <Button theme={theme} label={t("mcpAdd")} icon="Plus" primary disabled={busy} onPress={() => open(null)} />;
  return <View style={{ gap: 16 }}>
    {servers.length ? <>
      <View style={{ ...wrapRow, justifyContent: "space-between" }}>
        <ModalText theme={theme} strong size="title">{t("mcpTitle")}</ModalText>{add}
      </View>
      <View style={{ gap: 8 }}>
        {servers.map((server) => <View key={server.id} style={{ ...wrapRow, padding: 12, borderRadius: 8,
          backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <ModalText theme={theme} strong>{server.name}</ModalText>
            <Muted theme={theme}>{t(transports[server.connection.type])} · {t(server.enabled ? "mcpEnabled" : "mcpDisabled")}</Muted>
          </View>
          <Button theme={theme} label={t("edit")} accessibleLabel={t("edit") + " " + server.name} quiet disabled={busy}
            onPress={() => open(server)} />
        </View>)}
      </View>
    </> : <ModalState theme={theme} text={t("mcpEmpty")} icon="Plug">{add}</ModalState>}
    {state && <View style={{ ...wrapRow, alignItems: "center", justifyContent: "space-between" }}>
      <View style={{ flex: 1, minWidth: 160 }}>{state === "failed" || state === "unsupported"
        ? <Status theme={theme} text={t(statusKeys[state])} />
        : <Muted theme={theme}>{t(statusKeys[state])}</Muted>}</View>
      {hasChat && state !== "applied" && <Button theme={theme} label={t("mcpReopen")}
        outline busy={busy} onPress={() => void change({ action: "reopen" })} />}
    </View>}
    {error && error !== (state && statusKeys[state]) && <Status theme={theme} text={t(error)} />}
    <Muted theme={theme}>{t("mcpStandaloneScheduleNote")}</Muted>
  </View>;
}
