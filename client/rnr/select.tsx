// Adapted from React Native Reusables select.tsx at 7df9e76. See LICENSE.
import { useCallback, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, View, type ViewStyle } from "react-native";

import { SelectPopup } from "../select-popup";
import { Button, ErrorDescription, InfoLabel, ModalText, useFieldStyle, useUiMetrics, type Theme } from "../ui";

const row: ViewStyle = { flexDirection: "row", alignItems: "center", gap: 8 };

function SelectValue({ style, ...props }: ComponentProps<typeof View>) {
  return <View {...props} style={[{ flex: 1, minWidth: 0 }, style]} />;
}

function SelectTrigger({ style, children, iconColor, ...props }: Omit<ComponentProps<typeof Pressable>, "style" | "children"> & {
  style?: ViewStyle; iconColor: string; children?: ReactNode;
}) {
  return <Pressable {...props} accessibilityRole="button" style={[row, style]}>
    {children}
    <Icon name="ChevronDown" aria-hidden size={13} color={iconColor} />
  </Pressable>;
}

function SelectViewport({ children }: { children: ComponentProps<typeof View>["children"] }) {
  return Platform.OS === "web" ? children : <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView>;
}

function SelectItem({ label, selected, onSelect, children, minHeight, activeColor, indicatorColor }: {
  label: string; selected: boolean; onSelect(): void; children: ComponentProps<typeof View>["children"];
  minHeight: number; activeColor: string; indicatorColor: string;
}) {
  const web = Platform.OS === "web";
  return <Pressable role={web ? "option" : "button"} tabIndex={web ? -1 : undefined}
    accessibilityLabel={label} aria-selected={web ? selected : undefined} accessibilityState={{ selected }}
    ref={web ? (node) => (node as unknown as HTMLElement | null)?.setAttribute("title", label) : undefined}
    onPress={onSelect}
    style={({ hovered, pressed, focused }: { hovered?: boolean; pressed: boolean; focused?: boolean }) => ({
      ...row, minHeight, paddingStart: 8, paddingEnd: 32,
      backgroundColor: hovered || pressed || focused ? activeColor : "transparent",
      outlineOffset: web ? -2 : undefined,
    })}>
    {children}
    {selected && <View aria-hidden pointerEvents="none" style={{ position: "absolute", end: 8 }}>
      <Icon name="Check" size={13} color={indicatorColor} />
    </View>}
  </Pressable>;
}

export type SelectProps<Value extends string> = {
  theme: Theme; label: string; value: Value; choices: readonly { value: Value; label: string }[];
  onChange(value: Value): void; disabled?: boolean; expanded: boolean; onToggle(): void; onClose(): void;
  controlRef?: Ref<View>; descriptionId?: string; error?: string; fillHeight?: boolean;
  displayValue?: string; placeholder?: string; minPopupWidth?: number;
};

type MultiSelectProps<Value extends string> = Omit<SelectProps<Value>, "value" | "onChange"> & {
  multiple: true; value: readonly Value[]; onChange(value: Value[]): void; countLabel: string; closeLabel: string;
};

export function Select<Value extends string>(props: (SelectProps<Value> & { multiple?: false }) | MultiSelectProps<Value>) {
  const { theme, label, value, choices, disabled, expanded, onToggle, onClose,
    controlRef, descriptionId, error, fillHeight, displayValue, placeholder, minPopupWidth } = props;
  const { target } = useUiMetrics();
  const anchor = useRef<View>(null);
  const [focused, setFocused] = useState(false);
  const options = placeholder === undefined ? choices : choices.filter(({ value }) => value !== "");
  const inactive = disabled || options.length === 0;
  const visible = expanded && !inactive;
  const web = Platform.OS === "web";
  const [overflow, setOverflow] = useState(false);
  const selected = (item: Value) => props.multiple ? props.value.includes(item) : value === item;
  const selectedLabel = displayValue ?? (props.multiple
    ? props.value.map((item) => options.find((choice) => choice.value === item)?.label ?? item).join(", ") || undefined
    : options.find((choice) => selected(choice.value))?.label);
  const showingPlaceholder = selectedLabel === undefined && !value.length;
  const valueLabel = selectedLabel ?? ((!props.multiple && props.value) || placeholder || "—");
  const { frame, text } = useFieldStyle(theme, focused || visible, !!error);
  const setAnchor = useCallback((node: View | null) => {
    anchor.current = node;
    if (web && node) (node as unknown as HTMLElement).setAttribute("title", valueLabel);
    if (typeof controlRef === "function") return controlRef(node);
    if (controlRef) controlRef.current = node;
  }, [controlRef, valueLabel, web]);
  const popupId = useId();
  useLayoutEffect(() => {
    if (expanded && inactive) onClose();
  }, [expanded, inactive, onClose]);
  const line = (text: string, muted = false): ReactNode => <SelectValue>
    <ModalText theme={theme} numberOfLines={1} muted={muted}>{text}</ModalText>
  </SelectValue>;
  return <>
    <SelectTrigger ref={setAnchor} accessibilityLabel={label} accessibilityValue={{ text: valueLabel }}
      iconColor={theme.colors.foregroundMuted}
      aria-describedby={descriptionId} aria-invalid={!!error || undefined} accessibilityHint={!web ? error : undefined}
      aria-haspopup={web && options.length ? "listbox" : undefined} aria-controls={web && visible ? popupId : undefined}
      accessibilityState={{ expanded: visible, disabled: inactive }} disabled={inactive} onPress={onToggle}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={{ ...frame, flexGrow: fillHeight ? 1 : undefined, opacity: inactive ? 0.55 : 1 }}>
      {props.multiple && value.length > 0 ? <SelectValue>
        <View aria-hidden pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, opacity: 0 }}
          onLayout={({ nativeEvent }) => setOverflow(nativeEvent.layout.height > text.lineHeight + 1)}>
          <ModalText theme={theme} wrap>{valueLabel}</ModalText>
        </View>
        <ModalText theme={theme} numberOfLines={1}>{overflow ? props.countLabel : valueLabel}</ModalText>
      </SelectValue> : line(valueLabel, showingPlaceholder)}
    </SelectTrigger>
    {visible && <SelectPopup anchor={anchor} id={popupId} label={label} theme={theme} onClose={onClose} minWidth={minPopupWidth}
      multiple={props.multiple} closeLabel={props.multiple ? props.closeLabel : undefined}
      desiredHeight={Math.min(props.multiple ? 320 : 180, options.length * target + 2)}>
      <SelectViewport>
        {options.map((item) =>
          <SelectItem key={item.value} label={item.label} selected={selected(item.value)}
            minHeight={target} activeColor={theme.colors.surface1} indicatorColor={theme.colors.accent}
            onSelect={() => {
              if (props.multiple) {
                props.onChange(selected(item.value)
                  ? props.value.filter((entry) => entry !== item.value) : [...props.value, item.value]);
                return;
              }
              if (web) (anchor.current as unknown as HTMLElement)?.focus({ preventScroll: true });
              if (item.value !== value) props.onChange(item.value);
              onClose();
            }}>
            {line(item.label)}
          </SelectItem>)}
      </SelectViewport>
    </SelectPopup>}
  </>;
}

export function SelectField<Value extends string>({ inline, fieldLabel, ...props }: Pick<SelectProps<Value>,
  "theme" | "label" | "value" | "choices" | "onChange" | "disabled" | "error" | "displayValue" | "placeholder"
> & { inline?: boolean; fieldLabel?: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const errorId = useId();
  return <View style={{ ...(inline && { flexGrow: 1, flexBasis: 135 }), minWidth: 0, gap: 8 }}>
    {fieldLabel ?? <ModalText theme={props.theme} strong size="caption">{props.label}</ModalText>}
    <Select {...props} expanded={expanded} descriptionId={props.error ? errorId : undefined}
      onToggle={() => setExpanded(!expanded)} onClose={() => setExpanded(false)} />
    {props.error && <ErrorDescription id={errorId} text={props.error} />}
  </View>;
}

export function AgentModelSelect({ theme, labels, profiles, profileId, pending, unavailable, retry, prefillProfiles, help, onChange, children }: {
  theme: Theme;
  labels: { field: string; manual: string };
  profiles: readonly { id: string; name: string }[];
  prefillProfiles?: boolean;
  help?: { label: string; text: string };
  profileId?: string; pending?: boolean; unavailable?: string; retry?: { label: string; run(): void };
  onChange(reference: { profileId: string } | undefined): void; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const profile = profiles.find(({ id }) => id === profileId);
  const choices = profiles.map(({ id, name }) => ({ value: "profile:" + id, label: name }));
  return <View style={{ gap: 8 }}>
    {help ? <InfoLabel theme={theme} label={labels.field} help={help} compact />
      : <ModalText theme={theme} strong size="caption">{labels.field}</ModalText>}
    <Select theme={theme} label={labels.field} value={profileId ? "profile:" + profileId : "manual"}
      choices={[...choices, { value: "manual", label: labels.manual }]}
      displayValue={profileId ? profile?.name ?? profileId : undefined}
      error={unavailable} disabled={pending} expanded={expanded}
      onToggle={() => setExpanded((value) => !value)} onClose={() => setExpanded(false)}
      onChange={(value) => onChange(value === "manual" ? undefined : { profileId: value.slice("profile:".length) })} />
    {unavailable && <ModalText theme={theme} size="caption">{unavailable}</ModalText>}
    {retry && <View style={{ alignItems: "flex-start" }}>
      <Button theme={theme} label={retry.label} outline onPress={retry.run} />
    </View>}
    {(!profileId || prefillProfiles) && children}
  </View>;
}
