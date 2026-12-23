import { useRef, useState } from "react";
import { View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type PluginHostProps, useHosts, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { reviewEditProblem, type StarterEdit, staleDraft, starterRpc, starterTitle } from "../shared/starters";
import { useAssistantData, useAssistantList } from "./data";
import { messages } from "./strings";
import { StarterOpening } from "./starter-opening";
import { AssistantSettings } from "./settings";
import { StarterFields, StarterValue, type StarterTab } from "./starter-settings";
import { TeamAvatar, TeamEditor, useTeams } from "./teams";
import { ActionBar, Button, FormCard, FieldGroup, ModalText, ModalDismiss, Portrait, row, useUiMetrics, type Theme } from "./ui";

export function StarterChat({ theme, host, data, agentId, workspaceId, navigate }:
  Pick<PluginHostProps, "theme" | "host"> & { data: { owner: string; draftId?: string }; navigate(id: string): void } &
  ({ agentId: string; workspaceId?: never } | { workspaceId: string; agentId?: never })) {
  const { owner, draftId } = data;
  const [kind, id] = owner.split(":");
  const assistant = useAssistantData();
  const hosts = useHosts();
  const { inset } = useUiMetrics();
  const [starterTab, show] = useState<StarterTab>();
  const [adding, add] = useState(false);
  const childDismiss = useRef<(() => void) | null>(null);
  const close = () => show(undefined);
  const list = useAssistantList(assistant, host.id, hosts);
  const bots = list.data?.bots?.filter(b => (b.hostId ?? host.id) === host.id) ?? [];
  const bot = bots.find(b => b.id === id);
  const { teams, run } = useTeams(host.id);
  const team = kind === "team" ? teams?.find(x => x.id === id) : undefined;
  const name = team?.name ?? bot?.name;
  if (!name || team?.archivedAt || bot?.archivedAt) return null;
  const avatar = (size: number) => team ? <TeamAvatar faces={team.members.flatMap(member => bots.filter(b => b.id === member))} size={size} />
    : bot && <Portrait bot={bot} size={size} />;
  const open = (create = false) => show(create ? "create" : "list");
  const dismiss = () => {
    if (childDismiss.current) childDismiss.current();
    else if (adding) add(false);
    else close();
  };
  return <>
    {draftId && agentId ? <StarterReview {...{ theme, agentId, owner, draftId, name, navigate, open }} hostId={host.id} avatar={avatar(24)} />
      : <StarterOpening {...{ theme, agentId, workspaceId, owner, name, open }} hostId={host.id} avatar={avatar(72)} />}
    {team && starterTab && <TeamEditor {...{ theme, team, bots, starterTab, close }} hostId={host.id}
      open={id => void run({ op: "open", id }).then(result => { if (result?.main) navigate(result.main); })} addBot={() => add(true)} />}
    {(adding || (!team && starterTab)) && <Modal open title={adding ? assistant.t("add") : name}
      icon={!adding ? avatar(24) : undefined} onOpenChange={value => { if (!value) dismiss(); }}>
      <Modal.Content contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 20 }}>
        <ModalDismiss.Provider value={childDismiss}>
          <AssistantSettings theme={theme} id={adding ? undefined : id} hostId={host.id} hosts={hosts} live={false}
            currentHostId={host.id} currentHostLabel={host.label} starterTab={adding ? undefined : starterTab}
            reachableHostIds={new Set(list.data?.reachableHostIds ?? [host.id])}
            registeredHostIds={new Set(list.data?.registeredHostIds ?? [host.id])} onClose={dismiss} />
        </ModalDismiss.Provider>
      </Modal.Content>
    </Modal>}
  </>;
}

function StarterReview({ theme, hostId, owner, agentId, draftId, name, avatar, navigate, open }: {
  theme: Theme; hostId: string; owner: string; agentId: string; draftId: string; name: string;
  avatar: React.ReactNode; navigate(id: string): void; open(): void;
}) {
  const { t } = useTranslation(messages);
  const invoke = useRpc(starterRpc);
  const cache = useQueryClient();
  const [editing, edit] = useState<StarterEdit>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const opening = useRef<string | null>(null);
  const scope = { owner, agentId, draftId };
  const query = useQuery({ queryKey: ["starters", hostId, owner, "review", agentId, draftId],
    queryFn: () => invoke({ op: "review", ...scope }), retry: false });
  const { draft, config } = query.data ?? {};
  if (!draft || !config) return query.isLoading ? null : <View style={row}>
    <ModalText theme={theme}>{t("starterUnavailable")}</ModalText>
    <Button theme={theme} label={t("retry")} onPress={() => void query.refetch()} />
  </View>;
  const { before, after, status, version } = draft;
  const { revision, items } = config;
  const latest = before && items.find(x => x.id === before.id);
  const stale = staleDraft(config, draft);
  const issue = reviewEditProblem(config, draft, { version, revision, item: after });
  async function act(op: "confirm" | "revise" | "discard" | "open", item = after) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const response = op === "open"
        ? await invoke({ ...scope, op, requestId: opening.current ??= Date.now() + "-" + Math.random().toString(36).slice(2) })
        : await invoke({ ...scope, op, version, revision, item });
      if (response.error) setError(response.error);
      if (response.agentId) {
        opening.current = null;
        navigate(response.agentId);
      }
      if (!response.error || response.error === "starterStale") edit(undefined);
      await cache.invalidateQueries({ queryKey: ["starters", hostId, owner] });
    } catch { setError("starterUnavailable"); }
    finally { lock.current = false; setPending(false); }
  }
  const message = (code: string) => <ModalText theme={theme} color={theme.colors.statusDanger}>{t(code as "starterUnavailable")}</ModalText>;
  return <FormCard theme={theme} icon="Zap" title={t(before ? "starterChange" : "starterNewDraft")}
    headingAction={<View style={{ ...row, marginLeft: "auto" }}>{avatar}<ModalText theme={theme} muted>{name}</ModalText></View>}>
    {status === "pending" ? <>
      {stale && latest && message("starterStale")}
      {before && <FieldGroup theme={theme} title={t(stale && latest ? "starterLatest" : "starterBefore")}>
        <StarterValue theme={theme} item={latest ?? before} />
      </FieldGroup>}
      <FieldGroup theme={theme} title={t(before ? "starterAfter" : "starterNewValue")}>
        <StarterValue theme={theme} item={after} />
      </FieldGroup>
      {issue && message(issue)}
      <ActionBar>
        <Button theme={theme} label={t("starterDiscard")} disabled={pending} onPress={() => void act("discard")} />
        {issue === "starterFull" ? <Button theme={theme} primary label={t("starterManage")} onPress={() => open()} /> : issue !== "starterDeleted" && <Button theme={theme} label={t("teamEdit")} disabled={pending}
          onPress={() => { setError(""); edit({ version, revision, item: after }); }} />}
        {!issue && <Button theme={theme} primary label={t(stale ? "starterCompare" : "starterConfirm")}
          busy={pending} onPress={() => void act(stale ? "revise" : "confirm")} />}
      </ActionBar>
    </> : <>
      <ModalText theme={theme}>{status === "applied" ? t("starterApplied", { name: starterTitle(after) }) : t("starterDiscarded")}</ModalText>
      <ActionBar><Button theme={theme} label={t("starterOpen")} onPress={() => void act("open")} busy={pending} /></ActionBar>
    </>}
    {!!error && !editing && message(error)}
    {editing && <Modal open title={t("teamEdit")} onOpenChange={v => { if (!v) edit(undefined); }}>
      <Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}>
        <ModalText theme={theme} muted>{t("starterDraftHint")}</ModalText>
        <StarterFields theme={theme} item={editing.item} change={item => { setError(""); edit({ ...editing, item }); }} pending={pending}
          error={error ? t(error as "starterUnavailable") : undefined} cancel={() => edit(undefined)}
          done={() => {
            const issue = reviewEditProblem(config, draft, editing);
            if (issue) setError(issue);
            else void act("revise", editing.item);
          }} />
      </Modal.Content>
    </Modal>}
  </FormCard>;
}
