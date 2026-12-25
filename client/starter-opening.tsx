import { useSidebarRpc } from "./sidebar-host";
import { useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, View, useWindowDimensions, type PressableStateCallbackType } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useAgent, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { retryStarter, starterRpc, starterTitle, type Command } from "../shared/starters";
import { starterComposer } from "./starter-composer";
import { messages } from "./strings";
import { Button, ModalText, row, useUiMetrics, type Theme } from "./ui";
import { Text } from "./rnr/text";

type Props = {
  theme: Theme; agentId?: string; workspaceId?: string; hostId: string; owner: string; name: string; avatar: ReactNode; open(create: boolean): void;
};

export function StarterOpening(props: Props) {
  return props.agentId ? <AgentOpening {...props} agentId={props.agentId} /> : <Opening {...props} />;
}

function AgentOpening(props: Props & { agentId: string }) {
  const { agentId: id, hostId } = props;
  const status = useAgent({ kind: "agent", id, hostId, key: JSON.stringify([hostId, id]) }, a => a.status);
  return <Opening {...props} status={status} />;
}

function Opening({ theme, agentId, workspaceId, hostId, owner, name, avatar, open, status }: Props & { status?: string | null }) {
  const { t } = useTranslation(messages);
  const { target, fontSize, monoFontFamily } = useUiMetrics();
  const { height } = useWindowDimensions();
  const invoke = useSidebarRpc(starterRpc);
  const [hover, setHover] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setRetry] = useState<{ revision: number; id: string }>();
  const lock = useRef(false);
  const card = useRef<View>(null);
  const query = useQuery({ queryKey: ["starters", hostId, owner, "intro", agentId, status], enabled: !sent,
    retry: false, queryFn: () => invoke(agentId ? { op: "intro", owner, agentId } : { op: "get", owner }) });
  const config = query.data?.config;
  if (sent || query.data?.started || status === "running" || status === "closed" || query.isLoading) return null;
  if (!config) return <Button theme={theme} label={t("retry")} onPress={() => void query.refetch()} />;
  const { items, revision } = config;
  const retry = attempt && retryStarter(config, attempt);
  const edit = () => open(!items.length);
  async function send(item: Command) {
    if (lock.current || !item.id) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setRetry(undefined);
    try {
      const submit = Platform.OS === "web" ? starterComposer(card.current) : undefined;
      if (!submit && (Platform.OS === "web" || !agentId)) {
        setError("starterUnsupported");
        return;
      }
      const selection = { owner, id: item.id, revision };
      const result = submit ? await invoke({ op: "prepare", ...selection,
        target: agentId ? { agentId } : { workspaceId: workspaceId! } })
        : await invoke({ op: "send", agentId: agentId!, ...selection });
      if (submit && result.content) {
        if (!await submit(result.content)) setError("starterUnavailable");
        return;
      }
      if (result.started || result.error === "starterStarted") setSent(true);
      else if (result.error === "starterStale") {
        setError(result.error);
        await query.refetch();
      } else if (result.error === "starterUnsupported") setError(result.error);
      else throw Error();
    } catch {
      setError("starterFailed");
      setRetry({ id: item.id, revision });
    } finally { lock.current = false; setBusy(false); }
  }
  const colors = theme.colors;
  // Paseo anchors short native timelines to the bottom of the chat.
  const minHeight = Platform.OS === "web" ? undefined : Math.round(height * 0.54);
  return <View ref={card} testID="bot-starter" style={{ alignSelf: "center", alignItems: "center", width: "100%", maxWidth: 384,
    minHeight, paddingVertical: target === 44 ? 32 : 56 }}>
    {items.length ? <Pressable accessibilityRole="button" accessibilityLabel={t("starterEdit")} onPress={edit}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}>
      {avatar}
      {(hover || target >= 44) && <View style={{ position: "absolute", right: 0, bottom: 2, borderRadius: 12, borderWidth: 1,
        borderColor: colors.border, backgroundColor: colors.surface0, width: 24, height: 24, alignItems: "center", justifyContent: "center" }}>
        <Icon name="Pencil" color={colors.foregroundMuted} size={12} />
      </View>}
    </Pressable> : avatar}
    <Text style={{ marginTop: 10, marginBottom: 22, fontFamily: monoFontFamily, fontSize: fontSize + 2, textAlign: "center", color: colors.foreground }}>
      {t("starterChat", { name })}
    </Text>
    {!items.length && <Button theme={theme} icon="Plus" label={t("starterCreate")} outline onPress={edit} />}
    <View style={{ width: "100%", gap: 8 }}>
      {items.map(item => <Pressable key={item.id} disabled={busy} accessibilityRole="button"
        accessibilityLabel={starterTitle(item)} accessibilityHint={item.content}
        onPress={() => void send(item)}
        style={({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => ({
          ...row, borderWidth: 1, borderRadius: 6,
          borderColor: colors.border, paddingVertical: 9, paddingHorizontal: 12,
          minHeight: Math.max(target, 42), backgroundColor: hovered || pressed ? colors.surface2 : "transparent", opacity: busy ? 0.6 : 1,
        })}>
        <Text style={{ fontSize, fontFamily: monoFontFamily, flexShrink: 1, color: colors.foreground }}>
          {starterTitle(item)}
        </Text>
      </Pressable>)}
      {!!error && <ModalText theme={theme} color={colors.statusDanger}>{t(attempt && !retry ? "starterStale" : error as "starterUnavailable")}</ModalText>}
      {retry && <Button theme={theme} label={t("retry")} onPress={() => void send(retry)} />}
    </View>
  </View>;
}
