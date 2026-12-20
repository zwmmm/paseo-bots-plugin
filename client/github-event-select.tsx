import { View } from "react-native";
import { githubChoices, normalizeChoices, type GitHubChoice } from "../shared/github-events";
import type { AssistantData } from "./data";
import { Select } from "./rnr/select";
import { ModalText, type Theme } from "./ui";

function labelKey(event: GitHubChoice) {
  return event === "issues.opened" ? "eventIssue" : event === "pull_request.opened" ? "eventPr" : `github_${event}` as const;
}

export function githubNames(events: GitHubChoice[], t: AssistantData["t"]) {
  return events.map((event) => t(labelKey(event))).join(", ");
}

export function GitHubEventSelect({ theme, t, events, onChange, narrow, open, setOpen, disabled }: {
  theme: Theme; t: AssistantData["t"]; events: GitHubChoice[]; onChange(events: GitHubChoice[]): void;
  narrow: boolean; open?: string; setOpen(value?: string): void; disabled?: boolean;
}) {
  const label = t("eventType");
  const expanded = open === "event";
  return <View style={{ flex: narrow ? undefined : 1, minWidth: 0, gap: 8 }}>
    <ModalText theme={theme} strong size="caption">{label}</ModalText>
    <Select<GitHubChoice> multiple theme={theme} label={label} value={events} disabled={disabled} expanded={expanded}
      choices={githubChoices.map((value) => ({ value, label: t(labelKey(value)) }))}
      placeholder={t("githubChoose")} countLabel={t("githubCount").replace("{count}", String(events.length))}
      closeLabel={t("reviewClose")} minPopupWidth={280}
      onToggle={() => setOpen(expanded ? undefined : "event")} onClose={() => setOpen(undefined)}
      onChange={(next) => {
        const removed = events.find((event) => !next.includes(event));
        onChange(normalizeChoices(next.filter((event) => event + ".opened" !== removed)));
      }} />
  </View>;
}
