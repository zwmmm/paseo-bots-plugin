import { useSidebarRpc } from "./sidebar-host";
import { useEffect, useRef, useState } from "react";
import { Pressable, View, type PressableStateCallbackType } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { problem, starterRpc, starterTitle, type Command, type StarterConfig } from "../shared/starters";
import { messages } from "./strings";
import { ActionBar, Button, Field, FieldGroup, ModalLoading, ModalText, row, useUiMetrics, type Theme } from "./ui";

export function StarterValue({ theme, item, compact }: { theme: Theme; item: Command; compact?: boolean }) {
  return <View style={{ minWidth: 0, flexShrink: 1, gap: 2 }}>
    <ModalText theme={theme} strong numberOfLines={compact ? 1 : undefined}>{starterTitle(item)}</ModalText>
    {!!item.name && <ModalText theme={theme} muted size={compact ? "caption" : "body"} numberOfLines={compact ? 1 : undefined}>{item.content}</ModalText>}
  </View>;
}
export function StarterFields({ theme, item, change, cancel, done, remove, error, pending, asking = false, ask }: {
  theme: Theme; item: Command; change(item: Command): void; cancel(): void; done(): void;
  remove?: () => void; asking?: boolean; ask?(value: boolean): void; error?: string; pending: boolean;
}) {
  const { t } = useTranslation(messages);

  return <View style={{ gap: 10, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0 }}>
    {asking && remove ? <>
      <ModalText theme={theme} strong>{t("starterRemoveAsk")}</ModalText>
      <StarterValue {...{ theme, item }} />
      <ActionBar>
        <Button theme={theme} label={t("cancel")} onPress={() => ask?.(false)} />
        <Button theme={theme} label={t("starterRemoveConfirm")} danger onPress={remove} />
      </ActionBar>
    </> : <>
      <Field theme={theme} label={t("starterName")} placeholder={t("starterPlaceholder")} editable={!pending}
        value={item.name} onChangeText={name => change({ ...item, name })} />
      <Field theme={theme} label={t("starterContent")} placeholder={t("starterExample")} editable={!pending}
        value={item.content} multiline onChangeText={content => change({ ...item, content })} error={error} />
      <ActionBar leading={remove && <Button theme={theme} quiet compact danger icon="Trash2" label={t("starterRemove")}
        onPress={() => ask?.(true)} disabled={pending} />}>
        <Button theme={theme} compact quiet label={t("cancel")} onPress={cancel} disabled={pending} />
        <Button theme={theme} compact label={t("teamDone")} onPress={done} busy={pending} />
      </ActionBar>
    </>}
  </View>;
}
export type StarterTab = "list" | "create";
export function StarterSettings({ theme, owner, hostId, close, initial }: {
  theme: Theme; owner: string; hostId: string; close(): void; initial?: StarterTab;
}) {
  const { t } = useTranslation(messages);
  const invoke = useSidebarRpc(starterRpc);
  const cache = useQueryClient();
  const { target } = useUiMetrics();
  const query = useQuery({ queryKey: ["starters", hostId, owner, "get"], retry: false, queryFn: async () => {
    const result = await invoke({ op: "get", owner, hostId });
    if (!result.config) throw Error("starterUnavailable");
    return result.config;
  } });
  const [draft, setDraft] = useState<StarterConfig>();
  const [editing, setEditing] = useState<{ index: number; item: Command }>();
  const [removing, ask] = useState(false);
  const create = useRef(initial === "create");
  useEffect(() => {
    if (!create.current || !query.data || query.isFetching) return;
    create.current = false;
    if (!query.data.items.length) {
      setDraft(query.data);
      setEditing({ index: 0, item: { name: "", content: "" } });
    }
  }, [query.data, query.isFetching]);
  const [error, setError] = useState("");
  const [pending, busy] = useState(false);
  const locked = useRef(false);
  const config = draft ?? query.data;
  if (!config) return query.isLoading ? <ModalLoading theme={theme} label={t("loading")} /> :
    <View style={row}><ModalText theme={theme}>{t("starterUnavailable")}</ModalText>
      <Button theme={theme} label={t("retry")} onPress={() => void query.refetch()} /></View>;
  const { items, revision } = config;
  const index = editing?.index;
  function cancel() { ask(false); setEditing(undefined); setError(""); }
  function edited() {
    if (!editing) return items;
    const next = [...items];
    next[editing.index] = { ...editing.item, name: editing.item.name.trim(), content: editing.item.content.trim() };
    const issue = problem(next);
    if (issue) { setError(issue); return; }
    return next;
  }
  function edit(i: number) {
    const next = edited();
    if (!next || pending) return;
    setDraft({ revision, items: next });
    setError("");
    setEditing({ index: i, item: next[i] ?? { name: "", content: "" } });
  }
  function finish(next?: Command[]) {
    if (!next) return;
    setDraft({ revision, items: next });
    cancel();
  }
  async function save() {
    const next = edited();
    if (!next || locked.current) return;
    locked.current = true;
    busy(true);
    setError("");
    try {
      const result = await invoke({ op: "save", owner, hostId, items: next, revision });
      if (!result.config) return setError(result.error ?? "starterUnavailable");
      await cache.invalidateQueries({ queryKey: ["starters", hostId, owner] });
      close();
    } catch { setError("starterUnavailable"); }
    finally { busy(false); locked.current = false; }
  }
  const editor = editing && <StarterFields key={index} asking={removing} ask={ask} {...{ theme, pending, cancel }} item={editing.item}
    change={item => { setEditing({ ...editing, item }); setError(""); }}
    done={() => finish(edited())} remove={editing.index < items.length ? () => finish(items.filter((_, i) => i !== index)) : undefined}
    error={error && error !== "starterStale" ? t(error as "starterUnavailable") : undefined} />;
  return <View style={{ gap: 12 }}>
    <ModalText theme={theme} muted>{t("starterHint")}</ModalText>
    <FieldGroup theme={theme}>
      <View style={{ gap: 6 }}>
        {items.map((item, i) => i === index ? editor : <Pressable key={item.id ?? i} accessibilityRole="button"
          accessibilityLabel={t("edit") + " " + starterTitle(item)} onPress={() => edit(i)} disabled={pending || removing}
          style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => ({ ...row, minHeight: Math.max(48, target), paddingVertical: 8, paddingHorizontal: 10,
            justifyContent: "space-between", borderRadius: 7, borderWidth: 1, borderColor: theme.colors.border,
            backgroundColor: pressed || hovered ? theme.colors.surface1 : theme.colors.surface0 })}>
          <StarterValue {...{ theme, item }} compact /><Icon name="Pencil" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>)}
        {index === items.length && editor}
        {!editing && <View style={{ ...row, minHeight: target, justifyContent: "space-between" }}>
          {items.length < 3 ? <Button theme={theme} quiet compact icon="Plus" label={t("starterAdd")} disabled={pending} onPress={() => edit(items.length)} />
            : <ModalText theme={theme} muted size="caption">{t("starterLimit")}</ModalText>}
          <ModalText theme={theme} muted size="caption">{items.length} / 3</ModalText>
        </View>}
      </View>
    </FieldGroup>
    {!!error && (!editing || error === "starterStale") && <ModalText theme={theme} color={theme.colors.statusDanger}>{t(error as "starterUnavailable")}</ModalText>}
    {!removing && <ActionBar leading={error === "starterStale" && <Button theme={theme} label={t("starterReload")} onPress={async () => {
      const result = await query.refetch();
      if (result.isSuccess) { setDraft(undefined); cancel(); }
    }} />}>
      <Button theme={theme} label={t("cancel")} onPress={close} disabled={pending} />
      <Button theme={theme} label={t("save")} primary busy={pending} onPress={save} />
    </ActionBar>}
  </View>;
}
