import { useId, useRef, useState } from "react";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, View } from "react-native";
import { githubChoices, normalizeChoices, type GitHubChoice } from "../shared/github-events";
import type { AssistantData } from "./data";
import { SelectTrigger } from "./rnr/select";
import { SelectPopup } from "./select-popup";
import { translations } from "./strings";
import { Field, ModalText, TextAction, useFieldStyle, useUiMetrics, wrapRow, type Theme } from "./ui";

function labelKey(event: GitHubChoice) {
  return event === "issues.opened" ? "eventIssue" : event === "pull_request.opened" ? "eventPr" : `github_${event}` as const;
}

export function matchingEvents(query: string) {
  const search = query.trim().toLowerCase();
  return githubChoices.filter((event) =>
    [event, ...translations[labelKey(event)]].some((name) => name?.toLowerCase().includes(search)));
}

export function githubNames(events: GitHubChoice[], t: AssistantData["t"]) {
  return events.map((event) => t(labelKey(event))).join(", ");
}

export function GitHubEventSelect({ theme, t, events, onChange, narrow, open, setOpen, disabled }: {
  theme: Theme; t: AssistantData["t"]; events: GitHubChoice[]; onChange(events: GitHubChoice[]): void;
  narrow: boolean; open?: string; setOpen(value?: string): void; disabled?: boolean;
}) {
  const anchor = useRef<View>(null);
  const id = useId();
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const expanded = open === "event" && !disabled;
  const { target } = useUiMetrics();
  const { frame, text } = useFieldStyle(theme, focused || expanded);
  const names = githubNames(events, t) || t("githubChoose");
  const choices = matchingEvents(query);
  const label = t("eventType");
  function toggle(event: GitHubChoice) {
    onChange(events.includes(event)
      ? events.filter((item) => item !== event && item + ".opened" !== event)
      : normalizeChoices([...events, event]));
  }
  return <View style={{ flex: narrow ? undefined : 1, minWidth: 0, gap: 8 }}>
    <ModalText theme={theme} strong size="caption">{label}</ModalText>
    <SelectTrigger ref={anchor} iconColor={theme.colors.foregroundMuted} style={frame} disabled={disabled}
      accessibilityLabel={label} accessibilityValue={{ text: names }} accessibilityState={{ expanded, disabled }}
      aria-haspopup="dialog" aria-controls={expanded ? id : undefined}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onPress={() => { setQuery(""); setOpen(expanded ? undefined : "event"); }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View aria-hidden pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, opacity: 0 }}
          onLayout={({ nativeEvent }) => setOverflow(nativeEvent.layout.height > text.lineHeight + 1)}>
          <ModalText theme={theme} wrap>{names}</ModalText>
        </View>
        <ModalText theme={theme} muted={!events.length} numberOfLines={1}>
          {overflow && events.length ? t("githubCount").replace("{count}", String(events.length)) : names}
        </ModalText>
      </View>
    </SelectTrigger>
    {expanded && <SelectPopup dialog anchor={anchor} id={id} label={label} theme={theme} minWidth={280}
      desiredHeight={360} onClose={() => setOpen(undefined)}>
      <View style={{ padding: 8 }}>
        <Field theme={theme} hideLabel label={t("githubSearch")} placeholder={t("githubSearch")} value={query} onChangeText={setQuery} />
        <View style={wrapRow}>
          <TextAction theme={theme} label={t("githubAll")} onPress={() => onChange([...githubChoices])} />
          <TextAction theme={theme} label={t("githubClear")} onPress={() => onChange([])} />
          <TextAction theme={theme} label={t("githubDone")} onPress={() => setOpen(undefined)} />
        </View>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled">
        {!choices.length && <ModalText theme={theme} muted>{t("githubEmpty")}</ModalText>}
        {choices.map((event) => {
          const checked = events.includes(event);
          const name = t(labelKey(event));
          return <Pressable key={event} accessibilityRole="checkbox" accessibilityLabel={name}
            accessibilityState={{ checked }} onPress={() => toggle(event)}
            style={{ flexDirection: "row", alignItems: "center", minHeight: target, paddingHorizontal: 8, gap: 8 }}>
            <Icon name={checked ? "SquareCheck" : "Square"} size={15} color={checked ? theme.colors.accent : theme.colors.foregroundMuted} />
            <View style={{ flex: 1 }}><ModalText theme={theme}>{name}</ModalText></View>
          </Pressable>;
        })}
      </ScrollView>
    </SelectPopup>}
  </View>;
}
