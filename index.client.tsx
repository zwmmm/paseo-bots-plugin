import { MeetingCard, MeetingRecapCard } from "./client/meetings";
import { meetingCard, meetingCardKind, meetingRecap, meetingRecapKind } from "./shared/meetings";
import { DraftStarters } from "./client/draft-starters";
import { StarterChat } from "./client/starter-chat";
import { STARTER_ROW, starterRow } from "./shared/starters";
import { TeamRow } from "./client/teams";
import { TEAM_ROW, teamRow } from "./shared/teams";
import { ObsidianReview } from "./client/obsidian-review";
import { obsidianReviewCard, obsidianReviewKind } from "./shared/obsidian";
import { ConnectCard } from "./client/connect";
import { connectCard, connectCardKind } from "./shared/connect";
import { MAIL_CARD_KIND, mailCard } from "./shared/mail";
import { setMailSettingsNavigation } from "./client/mail-settings";
import { MailCard } from "./client/mail-card";
import { mailConnectionTimeline } from "./client/mail-timeline";
import type { ZodType } from "zod";
import { useEffect } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { type PluginClientContext, type PluginTimelineRendererContribution, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { identifySidebarHost, registerSidebar, SidebarClient, useSidebarHost } from "./client/sidebar-host";
import { AssistantSidebar } from "./client/sidebar";
import { connectAssistantHost } from "./client/data";
import { messages } from "./client/strings";
import { UiMetrics } from "./client/ui";
import { installReviews } from "./client/reviews";
import { BotPluginSettings } from "./client/approval-settings";
import { REVIEW_KIND, reviewRow, scheduledResult, SCHEDULE_RESULT_KIND } from "./shared/bots";
import { ScheduledResult } from "./client/schedule-result";
import { BOT_DELEGATION_ATTACHMENT, botDelegationSearch, DELEGATION_STARTED_KIND, delegationStarted } from "./shared/delegation";
import { CompactDelegationComposer, DelegationComposerItem, DelegationStarted } from "./client/delegation";
import { delegationTimeline } from "./client/delegation-timeline";
import { registerBotShortcuts } from "./client/bot-shortcuts";
import { PrivateMcpAuthNotice } from "./client/private-mcp";
import { privateMcpAuth, privateMcpAuthKind, privateMcpTimeline } from "./client/private-mcp-timeline";

function OpenChat({ navigation, params }: PluginScreenProps) {
  // Paseo 0.17 exposes native Agent navigation to screens, but not to sidebar items.
  const { agentId, serverId } = params;
  useEffect(() => {
    if (navigation && agentId && serverId) navigation.openAgent({ agentId, serverId });
  }, [navigation, agentId, serverId]);
  return null;
}

export default function contribute(client: PluginClientContext) {
  let mailRequest: { resume?: () => void } | undefined;
  let removeSettingsNavigation: (() => void) | undefined;
  const openPluginSettings = typeof client.openSettings === "function" ? () => client.openSettings("approvals") : undefined;
  const { cache, disconnect } = connectAssistantHost(client, hostId => {
    identifySidebarHost(installation, hostId);
    if (openPluginSettings) {
      removeSettingsNavigation = setMailSettingsNavigation(hostId, resume => {
        mailRequest = { resume };
        openPluginSettings();
      });
    }
  });
  const reviews = installReviews(client, cache);
  const removeShortcuts = registerBotShortcuts(client);
  function Sidebar(props: PluginSidebarItemProps) {
    const { active, host } = useSidebarHost(installation, props.host);
    const compact = props.layout.compact || props.layout.platform !== "web";
    const reviewScopes = active.useScopes() ?? undefined;
    return <QueryClientProvider client={cache}>
      <SidebarClient.Provider value={active === installation ? undefined : active.client}>
        <UiMetrics compact={compact}>
          {props.layout.platform === "web" && <DraftStarters key={host.id} theme={props.theme} host={host}
            navigate={agentId => active.client.openScreen({ screenId: "open-chat", params: { agentId, serverId: host.id } })} />}
          {compact && <CompactDelegationComposer />}
          <AssistantSidebar {...props} host={host} subscriptionHostId={props.host.id} composerClient={active.client}
            reviewScopes={reviewScopes} shortcutsEnabled={Boolean(removeShortcuts)} onOpenPluginSettings={active.openSettings} />
        </UiMetrics>
      </SidebarClient.Provider>
    </QueryClientProvider>;
  }

  const installation = { client, useScopes: reviews.useScopes, openSettings: openPluginSettings,
    register: () => client.addSidebarHeaderItem({ id: "assistants", title: messages.message("assistants"), Component: Sidebar }) };
  const removeSidebar = registerSidebar(installation);
  function Settings(props: import("@getpaseo/plugin/client").PluginSurfaceProps) {
    const initial = mailRequest;
    useEffect(() => {
      mailRequest = undefined;
      return initial?.resume;
    }, [props.host.id]);
    return <QueryClientProvider client={cache}>
      <UiMetrics compact={props.layout.compact || props.layout.platform !== "web"}>
        <BotPluginSettings {...props} mailInitially={!!initial} />
      </UiMetrics>
    </QueryClientProvider>;
  }
  const removeSettings = client.addSettingsScreen({
    id: "approvals", title: messages.message("pluginSettings"), icon: "ClipboardCheck", Component: Settings,
  });
  const removeNavigation = client.addScreen({ id: "open-chat", title: messages.message("assistants"), Component: OpenChat });
  function cachedCard<S extends ZodType>(kind: string, schema: S, Card: PluginTimelineRendererContribution<S>["Component"]) {
    return client.addTimelineRenderer({ kind, version: 1, schema,
      Component: props => <QueryClientProvider client={cache}><Card {...props} /></QueryClientProvider>,
    });
  }
  const navigate = (serverId: string) => (agentId: string) =>
    client.openScreen({ screenId: "open-chat", params: { agentId, serverId } });
  const removeStarters = client.addTimelineRenderer({
    kind: STARTER_ROW, version: 1, schema: starterRow,
    Component: props => <QueryClientProvider client={cache}><UiMetrics compact={props.layout.compact || props.layout.platform !== "web"}>
      <StarterChat {...props} data={props.item.data} navigate={navigate(props.host.id)} />
    </UiMetrics></QueryClientProvider>,
  });
  const removeTeamRow = client.addTimelineRenderer({
    kind: TEAM_ROW, version: 1, schema: teamRow,
    Component: props => <QueryClientProvider client={cache}><UiMetrics compact={props.layout.compact || props.layout.platform !== "web"}>
      <TeamRow {...props} navigate={navigate(props.host.id)} intro={team =>
        <StarterChat {...props} data={{ owner: "team:" + team.id }} navigate={navigate(props.host.id)} />} />
    </UiMetrics></QueryClientProvider>,
  });
  const removeResult = client.addTimelineRenderer({
    kind: SCHEDULE_RESULT_KIND, version: 1, schema: scheduledResult,
    Component: (props) => <QueryClientProvider client={cache}><ScheduledResult {...props} openScreen={client.openScreen} /></QueryClientProvider>,
  });
  const removeMail = cachedCard(MAIL_CARD_KIND, mailCard, MailCard);
  const removeConnect = cachedCard(connectCardKind, connectCard, ConnectCard);
  const removeMeeting = cachedCard(meetingCardKind, meetingCard, MeetingCard);
  const removeMeetingRecap = client.addTimelineRenderer({
    kind: meetingRecapKind, version: 1, schema: meetingRecap, Component: MeetingRecapCard,
  });
  const removeObsidianReview = cachedCard(obsidianReviewKind, obsidianReviewCard, ObsidianReview);
  const removeReview = client.addTimelineRenderer({
    kind: REVIEW_KIND, version: 1, schema: reviewRow, Component: reviews.Timeline,
  });
  const removeDelegationSource = client.addAttachmentSource?.({
    id: BOT_DELEGATION_ATTACHMENT, title: messages.message("delegationSourceTitle"), icon: "Bot",
    pickerTitle: messages.message("delegationAdd"), searchPlaceholder: messages.message("delegationSearch"),
    search: botDelegationSearch,
  });
  const removeDelegation = client.addComposerItem?.({ id: "bot-delegation", Component: DelegationComposerItem });
  const removeDelegationStarted = client.addTimelineRenderer({
    kind: DELEGATION_STARTED_KIND, version: 1, schema: delegationStarted,
    Component: (props) => <DelegationStarted {...props} openRun={(agentId) => {
      client.openScreen({ screenId: "open-chat", params: { agentId, serverId: props.host.id } });
    }} />,
  });
  const removeDelegationTimeline = client.addTimelineTransformer?.(delegationTimeline);
  const removeMailTimeline = client.addTimelineTransformer?.(mailConnectionTimeline);
  const removeMcpTimeline = client.addTimelineTransformer?.(privateMcpTimeline);
  const removeMcpAuth = cachedCard(privateMcpAuthKind, privateMcpAuth, PrivateMcpAuthNotice);
  return () => { removeStarters(); removeTeamRow(); removeSettingsNavigation?.(); removeShortcuts?.(); removeMcpTimeline?.(); removeMcpAuth(); removeMailTimeline?.(); removeDelegationTimeline?.(); removeDelegationStarted(); removeDelegation?.(); removeDelegationSource?.(); reviews.dispose(); removeReview(); removeObsidianReview(); removeMeeting(); removeMeetingRecap(); removeConnect(); removeMail(); removeSidebar(); removeSettings(); removeNavigation(); removeResult(); disconnect(); };
}
