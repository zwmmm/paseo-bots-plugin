import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref, type RefObject } from "react";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Platform, Pressable, View, useWindowDimensions, type LayoutChangeEvent, type ScrollView as NativeScrollView, type PressableStateCallbackType, type TextInput as NativeTextInput, type TextInputProps } from "react-native";
import type { Bot } from "../shared/bots";
import { luminance, readableMuted } from "./colors";
import type { AssistantData } from "./data";
import { Alert } from "./rnr/alert";
import { Avatar } from "./rnr/avatar";
import { Button as RnrButton } from "./rnr/button";
import { Card, CardContent, CardFooter, CardHeader } from "./rnr/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./rnr/collapsible";
import { Input as RnrInput } from "./rnr/input";
import { Text } from "./rnr/text";
import { getUiTypography, subscribeToUiTypography } from "./web";

export type Theme = PluginHostProps["theme"];
export const row = { flexDirection: "row" as const, gap: 8, alignItems: "center" as const };
export const wrapRow = { ...row, flexWrap: "wrap" as const };

const uiMetrics = createContext<ReturnType<typeof getUiTypography> & { target: number; inset: number } | null>(null);
export const ReviewControlReveal = createContext<((control: View, focus: boolean) => void) | undefined>(undefined);
export const ModalDismiss = createContext<RefObject<(() => void) | null> | null>(null);

export function UiMetrics({ compact, children }: { compact: boolean; children: ReactNode }) {
  const typography = useSyncExternalStore(subscribeToUiTypography, getUiTypography, getUiTypography);
  const target = Math.max(compact ? 44 : 32, Math.ceil(typography.fontSize * 1.4) + 12);
  return <uiMetrics.Provider value={{ ...typography, target, inset: compact ? 16 : 24 }}>{children}</uiMetrics.Provider>;
}

export function useUiMetrics() {
  return useContext(uiMetrics) ?? { ...getUiTypography(), target: 44, inset: 16 };
}

export function ModalText({ theme, children, muted, strong, size = "body", numberOfLines, color, wrap, compact }: {
  theme: Theme; children: ReactNode; muted?: boolean; strong?: boolean; size?: "body" | "caption" | "title"; numberOfLines?: number; color?: string; wrap?: boolean; compact?: boolean;
}) {
  const { fontFamily, fontSize } = useUiMetrics();
  const sizePoints = size === "title" ? fontSize + 4 : size === "caption" ? Math.max(10, fontSize - (compact ? 3 : 2)) : fontSize - (compact ? 1 : 0);
  const lineHeight = compact ? sizePoints + (size === "caption" ? 3 : 4) : Math.ceil(sizePoints * 1.5);
  return <Text strong={strong} numberOfLines={numberOfLines} style={{ color: color ?? (muted ? theme.colors.foregroundMuted : theme.colors.foreground),
    ...(wrap && Platform.OS === "web" && { overflowWrap: "anywhere" as const }),
    fontFamily, fontSize: sizePoints, lineHeight }}>{children}</Text>;
}

export function ModalLoading({ theme, label }: { theme: Theme; label: string }) {
  return <View accessibilityRole="progressbar" accessibilityLabel={label}
    style={{ minHeight: 128, alignItems: "center", justifyContent: "center" }} testID="paseo-bots-settings-loading">
    <ActivityIndicator color={theme.colors.foregroundMuted} size="small" />
  </View>;
}

export function ConnectionStatus({ theme, color, children, oneLine }: { theme: Theme; color: string; children: ReactNode; oneLine?: boolean }) {
  return <View style={{ ...row, gap: 5, minWidth: 0, flexShrink: 1 }}>
    <View aria-hidden style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, flexShrink: 0 }} />
    <View style={{ flexShrink: 1, minWidth: 0 }}>
      <ModalText theme={theme} color={color} size="caption" compact wrap numberOfLines={oneLine ? 1 : undefined}>{children}</ModalText>
    </View>
  </View>;
}

export function ModalState({ theme, text, icon, children, error }: {
  theme: Theme; text: string; icon: string; children?: ReactNode; error?: boolean;
}) {
  return <View style={{ paddingVertical: 32, paddingHorizontal: 16, gap: 12, alignItems: "center", justifyContent: "center" }}>
    <View style={{ alignItems: "center", flexDirection: error ? "row" : "column", gap: error ? 8 : 12, maxWidth: "100%" }}>
      <Icon name={icon} size={18} color={error ? theme.colors.statusDanger : theme.colors.foregroundMuted} />
      {error ? <Status theme={theme} text={text} /> : <ModalText theme={theme} muted>{text}</ModalText>}
    </View>
    {children && <View style={{ ...wrapRow, justifyContent: "center", marginTop: 4 }}>{children}</View>}
  </View>;
}


type PortraitGeometry = {
  body: { width: number; height: number; top: number; radius: number; bottomRadius?: number; rotation?: string };
  eyes: { x: number; top: number; width: number; height: number; rightWidth?: number };
};

const portraitGeometry: Record<Bot["portrait"], PortraitGeometry> = {
  bean: { body: { width: .82, height: .76, top: .12, radius: .39, rotation: "-9deg" },
    eyes: { x: .42, top: .34, width: .085, height: .225 } },
  square: { body: { width: .76, height: .76, top: .12, radius: .235, rotation: "6deg" },
    eyes: { x: .54, top: .39, width: .13, height: .21 } },
  cushion: { body: { width: .8, height: .78, top: .11, radius: .26 },
    eyes: { x: .43, top: .32, width: .095, height: .22 } },
  bun: { body: { width: .86, height: .69, top: .16, radius: .39, bottomRadius: .21 },
    eyes: { x: .59, top: .39, width: .205, height: .09 } },
  diamond: { body: { width: .62, height: .62, top: .19, radius: .185, rotation: "43deg" },
    eyes: { x: .5, top: .47, width: .09, height: .15 } },
  arch: { body: { width: .68, height: .77, top: .09, radius: .33, bottomRadius: .165 },
    eyes: { x: .51, top: .47, width: .075, height: .19 } },
  riverStone: { body: { width: .8, height: .73, top: .14, radius: .36, rotation: "-10deg" },
    eyes: { x: .44, top: .31, width: .072, rightWidth: .13, height: .25 } },
  pudding: { body: { width: .84, height: .71, top: .16, radius: .24, bottomRadius: .36 },
    eyes: { x: .47, top: .46, width: .19, rightWidth: .23, height: .12 } },
};

export function Portrait({ bot, size = 36, reading, greeting }: {
  bot: Pick<Bot, "portrait" | "color">; size?: number; reading?: Animated.Value; greeting?: Animated.Value;
}) {
  const { color, portrait } = bot;
  const eyeColor = luminance(color) > 0.18 ? "#15231D" : "#FFFAF3";
  const { body, eyes } = portraitGeometry[portrait];
  const leftEye = Math.max(2, size * eyes.width);
  const rightEye = Math.max(2, size * (eyes.rightWidth ?? eyes.width));
  const eyeGap = size * .09;
  const eyeStyle = { height: Math.max(2, size * eyes.height), borderRadius: 999, backgroundColor: eyeColor };
  const Layer = reading || greeting ? Animated.View : View;
  const gaze = [0, 5, 17, 22, 28, 33, 44, 49, 61, 66, 72, 77, 87, 92, 100];
  const nod = [0, 40, 75, 100];
  return (
    <Layer style={{ transform: reading || greeting ? [
      { translateY: reading?.interpolate({
        inputRange: [0, 6, 19, 25, 31, 44, 50, 56, 69, 75, 81, 94, 100],
        outputRange: [0, -.25, -1.75, -2, -1.75, -.25, 0, -.25, -1.75, -2, -1.75, -.25, 0],
      }) ?? 0 },
      { translateY: greeting?.interpolate({ inputRange: nod, outputRange: [0, 1.5, -.5, 0] }) ?? 0 },
      { scaleX: greeting?.interpolate({ inputRange: nod, outputRange: [1, 1.04, 1, 1] }) ?? 1 },
      { scaleY: greeting?.interpolate({ inputRange: nod, outputRange: [1, .92, 1, 1] }) ?? 1 },
    ] : undefined }}>
      <Avatar accessible={false} size={size}>
        <View style={{ position: "absolute", top: size * body.top, left: size * (1 - body.width) / 2,
          width: size * body.width, height: size * body.height, borderRadius: size * body.radius,
          borderBottomLeftRadius: size * (body.bottomRadius ?? body.radius),
          borderBottomRightRadius: size * (body.bottomRadius ?? body.radius),
          backgroundColor: color, transform: body.rotation ? [{ rotate: body.rotation }] : undefined }} />
        <Layer style={{ position: "absolute", top: size * eyes.top, left: size * eyes.x - (leftEye + eyeGap + rightEye) / 2,
          flexDirection: "row", gap: eyeGap, transform: reading || greeting ? [
            { translateX: reading?.interpolate({ inputRange: gaze, outputRange: [0, -2, -2, 0, 0, 1.5, 1.5, -2, -2, -.5, -.5, 1, 1, 0, 0] }) ?? 0 },
            { translateY: reading?.interpolate({ inputRange: [0, 5, 44, 49, 100], outputRange: [0, -1.75, -1.75, 0, 0] }) ?? 0 },
            { scaleY: greeting?.interpolate({ inputRange: [0, 20, 42, 52, 74, 100], outputRange: [1, 1, .2, .2, 1, 1] }) ?? 1 },
          ] : undefined }}>
          <View style={{ ...eyeStyle, width: leftEye }} />
          <View style={{ ...eyeStyle, width: rightEye }} />
        </Layer>
      </Avatar>
    </Layer>
  );
}

export function Button({ theme, label, onPress, icon, primary, danger, disabled, iconOnly, busy, quiet, outline, accessibleLabel, compact, matchField, fullWidth }: {
  theme: Theme; label: string; onPress(): void; icon?: string; primary?: boolean; danger?: boolean;
  disabled?: boolean; iconOnly?: boolean; busy?: boolean; quiet?: boolean; outline?: boolean; accessibleLabel?: string; compact?: boolean; matchField?: boolean; fullWidth?: boolean;
}) {
  const { colors } = theme;
  const { fontFamily, fontSize, target } = useUiMetrics();
  const size = matchField ? fieldMinHeight(target, fontSize) : compact ? Math.max(28, Math.ceil(fontSize * 1.4)) : target;
  const [focused, setFocused] = useState(false);
  const filled = primary && !danger;
  const tint = filled ? colors.accentForeground : danger ? colors.statusDanger
    : quiet || iconOnly ? colors.foregroundMuted : colors.foreground;
  return (
    <RnrButton accessibilityLabel={accessibleLabel ?? label} accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy} hitSlop={compact ? 8 : undefined} onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => ({
        ...(fullWidth && { alignSelf: "stretch" as const, width: "100%" as const }),
        maxWidth: "100%", minHeight: size, minWidth: size, paddingHorizontal: iconOnly ? 0 : compact ? 8 : 12,
        backgroundColor: filled ? colors.accent : pressed || hovered ? colors.surface2 : iconOnly || quiet || outline ? "transparent" : colors.surface1,
        borderWidth: 1, borderRadius: 8,
        borderColor: focused && !primary ? colors.accent : danger && primary ? colors.statusDanger : iconOnly || quiet || filled ? "transparent" : outline ? colors.foregroundMuted : colors.border,
        opacity: disabled && !busy ? .5 : filled && (pressed || hovered) ? .86 : 1,
      })}>
      {primary && focused && <View pointerEvents="none" aria-hidden style={{
        position: "absolute", top: -4, bottom: -4, left: -4, right: -4,
        borderWidth: 2, borderRadius: 11, borderColor: colors.foreground,
      }} />}
      {busy ? <ActivityIndicator size={14} color={tint} /> : icon && <Icon name={icon} size={16} color={tint} />}
      {!iconOnly && <Text style={{ flexShrink: 1, textAlign: "center", ...(Platform.OS === "web" && { overflowWrap: "anywhere" as const }),
        color: tint, fontWeight: primary ? "600" : "500", fontFamily,
        fontSize: compact ? Math.max(10, fontSize - 2) : fontSize }}>{label}</Text>}
    </RnrButton>
  );
}

export function TextAction({ theme, label, onPress, accessibleLabel, underline }: {
  theme: Theme; label: string; onPress(): void; accessibleLabel?: string; underline?: boolean;
}) {
  const { colors } = theme;
  const { target, fontFamily, fontSize } = useUiMetrics();
  const [focused, setFocused] = useState(false);
  return <RnrButton accessibilityLabel={accessibleLabel ?? label} onPress={onPress}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }: PressableStateCallbackType) => ({
      minHeight: target, flexDirection: "column", alignItems: "stretch", justifyContent: "center", borderRadius: 2, flexShrink: 0,
      opacity: pressed ? .7 : 1, ...(Platform.OS === "web" && { outlineColor: colors.accent }),
    })}>
    <Text style={{ color: colors.accent, fontFamily, fontSize, textDecorationLine: underline || focused ? "underline" : "none" }}>{label}</Text>
  </RnrButton>;
}

export function CardTitle({ theme, icon, tone, children }: {
  theme: Theme; icon: string; tone?: string; children: ReactNode;
}) {
  return <View style={row}>
    <View aria-hidden style={{ flexShrink: 0 }}><Icon name={icon} size={16} color={tone ?? theme.colors.foregroundMuted} /></View>
    <View style={{ flexShrink: 1, minWidth: 0 }}><ModalText theme={theme} strong wrap>{children}</ModalText></View>
  </View>;
}

export function NoticeCard({ theme, testID, title, icon = "Zap", tone, action, subtitle, children }: {
  theme: Theme; testID: string; title: string; icon?: string; tone?: string; action?: ReactNode; subtitle?: string; children?: ReactNode;
}) {
  const { fontSize, inset } = useUiMetrics();
  const [narrow, setNarrow] = useState(inset === 16);
  const subtitleHeight = Math.ceil(fontSize * 1.5);
  return <Card testID={testID} accessibilityLiveRegion="polite" onLayout={({ nativeEvent }) => setNarrow(nativeEvent.layout.width < 440)} style={{
    gap: 8, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0, padding: narrow ? 12 : 16,
  }}>
    <View style={{ ...wrapRow, columnGap: 12, rowGap: 8 }}>
      <View testID={testID + "-title"} style={{
        flexDirection: "column", flexGrow: 1, flexShrink: 1, minWidth: 0, maxWidth: "100%",
        ...(subtitle && { paddingBottom: subtitleHeight + 4, position: "relative" }),
      }}>
        <CardTitle {...{ theme, icon, tone }}>{title}</CardTitle>
        {subtitle && <View style={{ position: "absolute", start: 0, end: 0, bottom: 0 }}>
          <ModalText theme={theme} muted numberOfLines={1}>{subtitle}</ModalText>
        </View>}
      </View>
      {action && <View testID={testID + "-action"} style={{ flexShrink: 0, maxWidth: "100%", marginStart: "auto" }}>{action}</View>}
    </View>
    {children && <View testID={testID + "-body"} style={{ gap: 4 }}>{children}</View>}
  </Card>;
}

export function SettingsTabs<T extends string>({ theme, tabs, label, selected, onSelect, accessibilityLabel }: {
  theme: Theme; tabs: readonly T[]; label(tab: T): string; selected: T; onSelect(tab: T): void; accessibilityLabel?: string;
}) {
  const { target } = useUiMetrics();
  const scroll = useRef<NativeScrollView>(null);
  const [width, setWidth] = useState(0);
  const positions = useRef(new Map<T, { x: number; width: number }>());
  function reveal(tab: T) {
    const item = positions.current.get(tab);
    if (width && item) scroll.current?.scrollTo({ x: Math.max(0, item.x + (item.width - width) / 2), animated: false });
  }
  useLayoutEffect(() => reveal(selected), [selected, width]);
  return <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist"
    accessibilityLabel={accessibilityLabel} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    style={{ flexGrow: 0, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}
    contentContainerStyle={{ flexGrow: 1, gap: 4 }}>
    {tabs.map((tab) => <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: selected === tab }}
      onLayout={({ nativeEvent }) => {
        positions.current.set(tab, nativeEvent.layout);
        if (tab === selected) reveal(tab);
      }}
      onPress={() => onSelect(tab)} onFocus={() => reveal(tab)}
      style={({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => ({
        minHeight: target, flexGrow: 1, alignItems: "center", justifyContent: "center",
        padding: 4, borderBottomWidth: 2, borderBottomColor: selected === tab ? theme.colors.foreground : "transparent",
        backgroundColor: hovered || pressed ? theme.colors.surface1 : "transparent",
      })}>
      <ModalText theme={theme} numberOfLines={1} muted={selected !== tab} strong={selected === tab}>{label(tab)}</ModalText>
    </Pressable>)}
  </ScrollView>;
}

export function useFieldLayout() {
  const { inset, fontSize } = useUiMetrics();
  const { fontScale = 1 } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const narrow = width ? width < 396 * Math.max(1, fontSize * fontScale / 14) : inset === 16;
  const onLayout = ({ nativeEvent }: LayoutChangeEvent) => setWidth(nativeEvent.layout.width);
  return { narrow, onLayout };
}

export function FieldRow({ narrow, children }: { narrow: boolean; children: ReactNode }) {
  return <View style={{ flexDirection: narrow ? "column" : "row", columnGap: 10, rowGap: 12 }}>{children}</View>;
}

export function FieldGroup({ theme, narrow, title, testID, children }: {
  theme: Theme; narrow?: boolean; title?: string; testID?: string; children: ReactNode;
}) {
  const { inset } = useUiMetrics();
  return <Card testID={testID} style={{ backgroundColor: theme.colors.surface2, borderRadius: 8, padding: (narrow ?? inset === 16) ? 12 : 16, gap: 12 }}>
    {title && <ModalText theme={theme} strong>{title}</ModalText>}
    {children}
  </Card>;
}

export function ReadField({ theme, label, children, column, labelWidth }: {
  theme: Theme; label: string; children: ReactNode; column?: boolean; labelWidth?: number;
}) {
  const { foregroundMuted, foreground, surface2 } = theme.colors;
  return <View style={{
    flexDirection: "row", alignItems: "baseline", ...(column && { flex: 1 }), gap: labelWidth ? 12 : 8, minWidth: 0, maxWidth: "100%",
  }}>
    <View style={{ flexShrink: 0, width: labelWidth, maxWidth: "60%" }}>
      <ModalText theme={theme} wrap color={readableMuted(foregroundMuted, foreground, surface2)}>{label}</ModalText>
    </View>
    <View style={{ flexShrink: 1, minWidth: 0 }}>{children}</View>
  </View>;
}

export function FormCard({ theme, title, icon, headingAction, testID, children }: {
  theme: Theme; title: string; icon: string; headingAction?: ReactNode; testID?: string; children: ReactNode;
}) {
  return <Card testID={testID} style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0, minWidth: 0 }}>
    <CardHeader style={{ ...row, borderBottomWidth: 1, borderColor: theme.colors.border, paddingHorizontal: 16, paddingVertical: 12 }}>
      <View style={{ flexShrink: 1, minWidth: 0 }}><CardTitle {...{ theme, icon }}>{title}</CardTitle></View>
      {headingAction}
    </CardHeader>
    <CardContent style={{ paddingVertical: 16, gap: 12, minWidth: 0 }}>{children}</CardContent>
  </Card>;
}

const settingsCardWidth = createContext<number | "100%">("100%");
const settingsCardGap = 12;
const settingsCardMinWidth = 264;

export function SettingsCardGrid({ children }: { children: ReactNode }) {
  const [width, setWidth] = useState(0);
  const columns = Math.max(1, Math.floor((width + settingsCardGap) / (settingsCardMinWidth + settingsCardGap)));
  const cardWidth = columns === 1 ? "100%" : Math.floor((width - (columns - 1) * settingsCardGap) / columns);
  return <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    style={{ flexDirection: "row", flexWrap: "wrap", gap: settingsCardGap }}>
    <settingsCardWidth.Provider value={cardWidth}>{children}</settingsCardWidth.Provider>
  </View>;
}

export function SettingsCard({ theme, testID, children }: { theme: Theme; testID?: string; children: ReactNode }) {
  const width = useContext(settingsCardWidth);
  const [hovered, setHovered] = useState(false);
  const { border, foregroundMuted, surface2 } = theme.colors;
  return <Card testID={testID}
    onPointerEnter={({ nativeEvent }) => { if (nativeEvent.pointerType !== "touch") setHovered(true); }}
    onPointerLeave={() => setHovered(false)}
    style={{ width, flexShrink: 0, paddingHorizontal: 12, paddingVertical: 11, gap: 6,
      borderRadius: 10, borderWidth: 1, borderColor: hovered ? foregroundMuted : border, backgroundColor: surface2 }}>
    {children}
  </Card>;
}

export function ActionBar({ leading, children }: { leading?: ReactNode; children: ReactNode }) {
  return <CardFooter style={{ ...wrapRow,
    justifyContent: leading ? "space-between" : "flex-end", paddingTop: 8 }}>
    {leading && <View style={{ ...wrapRow, maxWidth: "100%" }}>{leading}</View>}
    <View style={{ ...wrapRow, justifyContent: "flex-end", maxWidth: "100%", marginStart: "auto" }}>{children}</View>
  </CardFooter>;
}

export function ConfirmDelete({ theme, data, title, description, onCancel, onDelete, hideTitle, confirmLabel }: {
  theme: Theme; data: Pick<AssistantData, "t" | "error" | "pending">;
  title?: string; description?: string; hideTitle?: boolean; confirmLabel?: string; onCancel(): void; onDelete(): void;
}) {
  const { t, error, pending } = data;
  return <View style={{ gap: 16 }}>
    {!hideTitle && <ModalText theme={theme} strong>{title ?? t("removeItem")}</ModalText>}
    {description && <Muted theme={theme}>{description}</Muted>}
    <Status theme={theme} text={error} />
    <ActionBar>
      <Button theme={theme} quiet label={t("cancel")} disabled={pending} onPress={onCancel} />
      <Button theme={theme} label={confirmLabel ?? t("remove")} primary danger busy={pending} onPress={onDelete} />
    </ActionBar>
  </View>;
}

export const fieldPadding = 12;
const fieldMinHeight = (target: number, fontSize: number) => Math.max(target, Math.ceil(fontSize * 1.5) + 18, 36);

export function useFieldStyle(theme: Theme, focused = false, invalid = false) {
  const { fontFamily, fontSize, target } = useUiMetrics();
  const { colors } = theme;
  return {
    frame: {
      minHeight: fieldMinHeight(target, fontSize),
      paddingHorizontal: fieldPadding, paddingVertical: 8, borderWidth: 1, borderRadius: 8,
      backgroundColor: colors.surface0, borderColor: invalid ? focused && Platform.OS === "web"
        ? `color-mix(in srgb, ${colors.statusDanger} 72%, ${colors.foreground})` : colors.statusDanger
        : focused ? colors.accent : colors.foregroundMuted,
      ...(Platform.OS === "web" && { outlineWidth: 0, boxShadow: "none" }),
    },
    text: { color: colors.foreground, fontFamily, fontSize, lineHeight: Math.ceil(fontSize * 1.5) },
  };
}

export function Input({ theme, invalid, ref, style, onFocus, onBlur, ...props }: TextInputProps & {
  theme: Theme; invalid?: boolean; ref?: Ref<NativeTextInput>;
}) {
  const [focused, setFocused] = useState(false);
  const { frame, text } = useFieldStyle(theme, focused, invalid);
  return <RnrInput {...props} ref={ref} style={[frame, text, style]}
    aria-invalid={invalid || undefined}
    onFocus={(event) => { setFocused(true); onFocus?.(event); }}
    onBlur={(event) => { setFocused(false); onBlur?.(event); }} />;
}

export function Field({ theme, label, placeholder, value, onChangeText, multiline, code, maxLength,
  autoFocus, editable, keyboardType, onSubmitEditing, onBlur, invalid, icon, describedBy, hideLabel, inputRef, error, errorMessage, secure }: {
  theme: Theme; label: string; value: string; onChangeText(value: string): void;
  placeholder?: string; multiline?: boolean; code?: boolean; maxLength?: number;
  autoFocus?: boolean; editable?: boolean; keyboardType?: "url"; onSubmitEditing?(): void;
  onBlur?: TextInputProps["onBlur"];
  invalid?: boolean; icon?: string; describedBy?: string; hideLabel?: boolean;
  inputRef?: Ref<NativeTextInput>; error?: string; errorMessage?: boolean; secure?: boolean;
}) {
  const { fontSize, monoFontFamily } = useUiMetrics();
  const errorId = useId();
  return (
    <View style={{ gap: 8 }}>
      {!hideLabel && <ModalText theme={theme} strong size="caption">{label}</ModalText>}
      <View>
        <Input theme={theme} invalid={invalid || !!error} ref={inputRef} accessibilityLabel={label} value={value} onChangeText={onChangeText} multiline={multiline}
          autoFocus={autoFocus} editable={editable} keyboardType={keyboardType} inputMode={keyboardType}
          secureTextEntry={secure} autoComplete={secure ? "new-password" : keyboardType === "url" ? "off" : undefined} spellCheck={keyboardType === "url" ? false : undefined}
          onSubmitEditing={onSubmitEditing} onBlur={onBlur}
          aria-describedby={error ? errorId : describedBy} returnKeyType={onSubmitEditing ? "go" : undefined}
          placeholder={placeholder} placeholderTextColor={theme.colors.foregroundMuted}
          autoCapitalize={code ? "none" : "sentences"} autoCorrect={!code} textAlignVertical={multiline ? "top" : "center"}
          maxLength={maxLength} style={{
            ...(code && !secure && { fontFamily: monoFontFamily }),
            ...(multiline && { minHeight: Math.max(96, Math.ceil(fontSize * 6)) }),
            ...(icon && { paddingStart: 36 }),
          }} />
        {icon && <View pointerEvents="none" aria-hidden style={{ position: "absolute", start: 12, top: 0, bottom: 0, justifyContent: "center" }}>
          <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
      </View>}
      </View>
      {error && <View nativeID={errorId}>
        {errorMessage ? <Message theme={theme} text={error} /> : <Status theme={theme} text={error} />}
      </View>}
    </View>
  );
}

const DisclosureParent = createContext(false);

export function Disclosure({ theme, title, icon, summary, summaryError, compactSummary, children, narrow = false, testID,
  expanded: controlled, onToggle, buttonRef }: {
  theme: Theme; title: string; icon: string; summary?: string; summaryError?: string; compactSummary?: boolean;
  children: ReactNode; narrow?: boolean; testID?: string;
  expanded?: boolean; onToggle?(): void; buttonRef?: Ref<View>;
}) {
  const [open, setOpen] = useState(false);
  const expanded = controlled ?? open;
  const singleLineSummary = compactSummary && !summaryError;
  const bodyId = useId();
  const { target } = useUiMetrics();
  const nested = useContext(DisclosureParent);
  const padding = nested ? 0 : narrow ? 12 : 16;
  const [mounted, setMounted] = useState(expanded);
  const [height, setHeight] = useState(0);
  const progress = useRef<Animated.Value | null>(null);
  if (!progress.current) progress.current = new Animated.Value(expanded ? 1 : 0);
  const size = progress.current;
  const [natural, setNatural] = useState(expanded);
  const reduceMotion = useRef(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (active) reduceMotion.current = value; });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => { reduceMotion.current = value; });
    return () => { active = false; subscription.remove(); };
  }, []);
  useLayoutEffect(() => {
    if ((!expanded && !mounted) || (expanded && natural)) return;
    if (expanded && !height) { setMounted(true); return; }
    const reduce = Platform.OS === "web" ? globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches : reduceMotion.current;
    const finish = () => {
      setNatural(expanded);
      if (!expanded) { setMounted(false); setHeight(0); }
    };
    if (reduce || !height) { size.setValue(expanded ? 1 : 0); finish(); return; }
    setNatural(false);
    const animation = Animated.timing(size, { toValue: expanded ? 1 : 0, duration: 180,
      easing: Easing.out(Easing.cubic), useNativeDriver: false });
    animation.start(({ finished }) => { if (finished) finish(); });
    return () => animation.stop();
  }, [expanded, height, mounted, size]);

  return <Collapsible testID={testID} style={nested ? undefined : { backgroundColor: theme.colors.surface2, borderRadius: 8 }}>
    <CollapsibleTrigger ref={buttonRef} expanded={expanded} accessibilityLabel={summaryError ? title + " · " + summaryError : title} aria-controls={bodyId}
      onPress={onToggle ?? (() => setOpen(!expanded))}
      style={{ ...row, minHeight: target + 8, paddingHorizontal: padding, paddingVertical: 4 }}>
      <View aria-hidden style={{ flexShrink: 0 }}><Icon name={icon} size={16} color={theme.colors.foregroundMuted} /></View>
      <View style={{ flex: 1, minWidth: 0 }}><ModalText theme={theme} strong>{title}</ModalText></View>
      {(summaryError || summary) && <View style={{ flexShrink: 1, minWidth: 0, maxWidth: "52%" }}>
        <ModalText theme={theme} muted color={summaryError ? theme.colors.statusDanger : undefined}
          size={singleLineSummary ? "caption" : "body"} numberOfLines={singleLineSummary ? 1 : undefined}
          wrap={!singleLineSummary}>{summaryError || summary}</ModalText>
      </View>}
      <Animated.View aria-hidden style={{ transform: [{ rotate: size.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "180deg"] }) }] }}>
        <Icon name="ChevronDown" size={15} color={theme.colors.foregroundMuted} />
      </Animated.View>
    </CollapsibleTrigger>
    <CollapsibleContent nativeID={bodyId} expanded={expanded}
      style={natural && expanded ? undefined : { height: size.interpolate({ inputRange: [0, 1], outputRange: [0, height] }), overflow: "hidden" }}>
      {(expanded || mounted) && <View onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}
        style={{ flexShrink: 0, gap: 12, paddingTop: 4, paddingHorizontal: padding, paddingBottom: nested ? 12 : padding }}>
        <DisclosureParent.Provider value>{children}</DisclosureParent.Provider>
      </View>}
    </CollapsibleContent>
  </Collapsible>;
}

export function CollectionRow({ theme, index, title, body, meta, pinned, strong, editLabel, onEdit, leading, trailing, tooltip }: {
  theme: Theme; index: number; title: string; body?: string; meta: ReactNode; pinned?: boolean; strong?: boolean;
  editLabel: string; onEdit(): void; leading?: ReactNode; trailing?: ReactNode; tooltip?: boolean;
}) {
  return <View style={{ ...row, borderTopWidth: index > 0 ? 1 : 0, borderTopColor: theme.colors.border }}>
    <RnrButton accessibilityLabel={editLabel} onPress={onEdit}
      ref={tooltip && Platform.OS === "web"
        ? (node) => (node as unknown as HTMLElement | null)?.setAttribute("title", editLabel) : undefined}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        ...row, justifyContent: "flex-start", flex: 1, minWidth: 0, gap: leading ? 10 : 16, paddingVertical: 12, paddingHorizontal: 8,
        backgroundColor: hovered || pressed ? theme.colors.surface1 : "transparent",
      })}>
      {leading}
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <View style={{ ...row, gap: 6 }}>
          {pinned && <Icon name="Pin" size={13} color={theme.colors.accent} />}
          <View style={{ flex: 1, minWidth: 0 }}><ModalText theme={theme} strong={strong}>{title}</ModalText></View>
        </View>
        {!!body && <ModalText theme={theme} muted numberOfLines={2}>{body}</ModalText>}
        {typeof meta === "string" ? <Muted theme={theme}>{meta}</Muted> : meta}
      </View>
      <Icon name="Pencil" size={14} color={theme.colors.foregroundMuted} />
    </RnrButton>
    {trailing}
  </View>;
}

export function Muted({ theme, children }: { theme: Theme; children: ReactNode }) {
  return <ModalText theme={theme} size="caption" muted>{children}</ModalText>;
}

export function Status({ theme, text }: { theme: Theme; text?: string }) {
  const { fontFamily, fontSize } = useUiMetrics();
  return text ? <Text accessibilityRole="alert" style={{ flexShrink: 1, color: theme.colors.statusDanger, fontFamily, fontSize }}>{text}</Text> : null;
}

export function Message({ theme, text }: { theme: Theme; text: string }) {
  return <Alert accessibilityLiveRegion="polite" icon="CircleAlert" iconColor={theme.colors.statusDanger}
    style={{ backgroundColor: theme.colors.surface0 }}>
    <ModalText theme={theme} size="caption">{text}</ModalText>
  </Alert>;
}

export function useFloatingMessage() {
  const toast = useToast();
  return (text: string) => toast.error(text);
}

export function ErrorDescription({ id, text }: { id: string; text: string }) {
  return Platform.OS === "web" ? <Text nativeID={id} style={{ display: "none" }}>{text}</Text> : null;
}
