import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { RisingSheet } from "./RisingSheet";
import { useSegmentHighlight } from "./SegmentHighlight";
import {
  type TextInputInstance,
  ActivityIndicator,
  Animated,
  Image,
  ImageSourcePropType,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextProps,
  TextStyle,
  useWindowDimensions,
  View,
  ViewStyle,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { font, radius, space, typeScale } from "../theme/tokens";
import { shadowStyle } from "../theme/shadow";
import { cardSurface, listCard } from "../theme/card";
import { TAP_FLOOR } from "./touchTarget";
import type { Palette, ThemeName } from "../theme/palette";
import { useTheme } from "../context/ThemeContext";
import { formatMoney, type AlertKind } from "../lib/money";
import * as haptics from "../lib/haptics";
import { useReducedMotion } from "../lib/useReducedMotion";

/**
 * Shared primitives, mirroring the web design system.
 *
 * ACCESSIBILITY: no text style here sets `allowFontScaling={false}`, so every
 * label respects the system font-size setting. Containers use minHeight rather
 * than fixed height for the same reason — when a user scales type up, rows grow
 * instead of clipping.
 */

// ---------------------------------------------------------------- Text

type Variant = "titleLg" | "title" | "heading" | "body" | "label" | "caption";

/*
 * These are type styles, not semantics. `heading` says "semibold sans at 15px";
 * it does not say "this is a section header". Hanging
 * accessibilityRole="header" off the variant would mean the next person who
 * reaches for `heading` because of how it looks quietly changes where a screen
 * reader is allowed to jump to. The components that are headings by
 * construction — ScreenHeader, EmptyState, and charts' ChartFrame — declare the
 * role themselves, where it describes the thing rather than its font.
 */
/*
 * `title` is 18, not 20. Before this scale existed, 16 of the 21 screens that
 * used `variant="title"` overrode it to 18 and only two left 20 standing — so
 * 18 was already the app's screen title in practice and 20 was a number nobody
 * had gone back to fix. `titleLg` exists for the one genuine hero (the auth
 * screens' headline), which is the only place 26 was ever wanted.
 *
 * Titles and interface copy share Plex Sans. Semibold marks ordinary section
 * titles; bold is reserved for the larger headline. Explicit leading lets
 * headings and labels wrap consistently alongside body copy.
 */
/*
 * A function of the palette rather than a constant, because the COLOUR in each
 * variant moves with the theme while the family and the size do not. Cached
 * per mode below (see `useStyles`) so the objects stay stable across renders —
 * a fresh style object every render would defeat React Native's own style
 * diffing for no benefit.
 */
const textVariants = (t: Palette): Record<Variant, TextStyle> => ({
  // Large type is tracked slightly tighter, as display faces are set; body keeps the face's own spacing.
  titleLg: { fontFamily: font.displayBold, fontSize: typeScale.titleLg, color: t.brandHeading, lineHeight: 32, letterSpacing: -0.4 },
  title: { fontFamily: font.display, fontSize: typeScale.title, color: t.brandHeading, lineHeight: 24, letterSpacing: -0.2 },
  heading: { fontFamily: font.sansSemibold, fontSize: typeScale.body, color: t.textSecondary, lineHeight: 22 },
  body: { fontFamily: font.sans, fontSize: typeScale.body, color: t.textSecondary, lineHeight: 24 },
  label: { fontFamily: font.sansMedium, fontSize: typeScale.label, color: t.textMuted, lineHeight: 18 },
  caption: { fontFamily: font.sans, fontSize: typeScale.caption, color: t.textMuted, lineHeight: 16 },
});

export function T({
  variant = "body",
  style,
  children,
  ...rest
}: TextProps & { variant?: Variant; children?: ReactNode }) {
  const { text } = useStyles();
  const base = text[variant];
  /*
   * A LARGER SIZE BRINGS ITS OWN LINE HEIGHT.
   *
   * `body` sets lineHeight 22 for 15pt text. A caller that enlarges the text
   * through `style` (a 34pt figure, say) without restating the line height
   * kept that 22, and Android clips a glyph to its line box: "PHP 25,225.00"
   * lost the bottom of every digit, and its commas read as full stops. The
   * web build does not clip, so it never showed there. Here a size the
   * inherited line height cannot hold gets one in proportion; anything the
   * caller sets explicitly still wins.
   */
  const flat = StyleSheet.flatten(style);
  const grown =
    flat?.fontSize !== undefined &&
    flat.lineHeight === undefined &&
    base.lineHeight !== undefined &&
    base.lineHeight < flat.fontSize * LINE_RATIO
      ? { lineHeight: Math.round(flat.fontSize * LINE_RATIO) }
      : null;
  return (
    <Text style={[base, style, grown]} {...rest}>
      {children}
    </Text>
  );
}

/** Line height per point of type, for text enlarged past its variant's line box. */
const LINE_RATIO = 1.3;

/**
 * A peso amount. Monospaced with tabular figures — so a column of amounts
 * lines up and the app reads like a ledger.
 *
 * THE FACE IS WHAT DOES THE ALIGNING, not `fontVariant`. In React Native
 * 0.86 `fontVariant` is declared on `TextStyleIOS` only
 * (Libraries/StyleSheet/StyleSheetTypes.d.ts) — it is a no-op on Android. A
 * proportional face here therefore aligns on iOS and silently stops aligning
 * on Android, which is where the Records list, the dashboard tiles and the
 * daily-coverage rows are read. IBM Plex Mono is fixed-advance on both, so
 * the columns hold either way; `fontVariant` stays as the belt to that
 * braces on iOS. Do not swap these for `font.sans*`.
 */
export function Money({
  value,
  bare = false,
  size = typeScale.body,
  color,
  weight = "medium",
  style,
}: {
  value: number;
  bare?: boolean;
  size?: number;
  color?: string;
  weight?: "regular" | "medium" | "semibold";
  style?: TextStyle;
}) {
  const t = useTheme();
  const family =
    weight === "semibold" ? font.monoSemibold : weight === "medium" ? font.monoMedium : font.mono;
  return (
    <Text
      style={[
        // Defaulted here rather than in the signature: the default is the
        // theme's primary text colour, which a module-level default parameter
        // could not have named.
        { fontFamily: family, fontSize: size, color: color ?? t.textPrimary, fontVariant: ["tabular-nums"] },
        style,
      ]}
    >
      {formatMoney(value, { bare })}
    </Text>
  );
}

// ---------------------------------------------------------------- Button

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type ButtonVariant = "primary" | "brand" | "secondary" | "ghost" | "danger";

export function Button({
  title,
  onPress,
  variant = "brand",
  disabled,
  loading,
  style,
  accessibilityLabel = title,
  testID,
  focusRingColor,
}: {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
  accessibilityLabel?: string;
  testID?: string;
  focusRingColor?: string;
}) {
  const t = useTheme();
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  const focusStyle: ViewStyle = Platform.OS === "web" && focusRingColor && focused
    ? { outlineColor: focusRingColor, outlineWidth: 2, outlineStyle: "solid", outlineOffset: -2 }
    : {};

  // primary = the amber accent, with DARK ink on it. White on amber measures
  // 2.04:1 and fails; this is the same rule the web app follows — and it
  // holds in Dark too, which is why ACCENT.fill/onFill do not move.
  const bg = {
    primary: t.ACCENT.fill,
    brand: t.brandFill,
    secondary: t.surface,
    ghost: "transparent",
    danger: t.surface,
  }[variant];
  const fg = {
    primary: t.ACCENT.onFill,
    brand: t.onBrandFill,
    secondary: t.textSecondary,
    ghost: t.textMuted,
    // statusText.critical, not a one-off red — this used to be an
    // independent Tailwind red scale (b91c1c/fca5a5) sitting beside the
    // token this app already has for "critical", the exact drift this
    // skill's token table warns about.
    danger: t.statusText.critical,
  }[variant];
  const border =
    variant === "secondary"
      ? t.borderStrong
      : variant === "danger"
        ? t.statusText.critical + "40"
        : "transparent";
  // A pressed button deepens its own fill instead of fading, so it reads as pushed, not disabled.
  const pressedBg = {
    primary: t.ACCENT.fillStrong,
    brand: t.brandFillPressed,
    secondary: t.surfaceMuted,
    ghost: t.surfaceMuted,
    danger: t.statusSurface.critical,
  }[variant];
  const inactive = !!disabled || !!loading;
  const filled = variant === "primary" || variant === "brand";
  const lift = filled && !inactive
    ? shadowStyle({ color: t.shadow, offsetY: 2, opacity: 0.14 * t.shadowStrength, blurRadius: 6, elevation: 2 })
    : null;

  const reduceMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const [pressed, setPressed] = useState(false);
  const springTo = (to: number) => {
    setPressed(to < 1);
    if (reduceMotion) return;
    Animated.spring(scale, { toValue: to, useNativeDriver: Platform.OS !== "web", speed: 40, bounciness: 0 }).start();
  };

  return (
    <AnimatedPressable
      testID={testID}
      accessibilityRole="button"
      /*
       * THE NAME IS STATED, NOT INFERRED.
       *
       * With no label, a Pressable's accessible name comes from the Text it
       * contains — and `loading` swaps that Text out for an ActivityIndicator,
       * which has no text at all. So a reader parked on a button at the exact
       * moment it becomes busy lost the name of the control it was on: it
       * announced the busy state of *something*, with nothing to say what.
       * Defaulting the label to `title` makes the name survive the visual swap.
       *
       * It is set unconditionally rather than only while loading, because a
       * name that appears and disappears is its own bug. By default it follows
       * the visible title; callers can add row context when several actions
       * would otherwise have the same spoken name.
       */
      accessibilityLabel={accessibilityLabel}
      /*
       * `busy` is what carries the loading state now. `disabled` stays true as
       * well because the button genuinely cannot be pressed while loading, and
       * a reader that offers to activate it would be lying.
       */
      accessibilityState={{ disabled: !!disabled || !!loading, busy: !!loading }}
      onPress={onPress}
      onFocus={focusRingColor ? () => setFocused(true) : undefined}
      onBlur={focusRingColor ? () => setFocused(false) : undefined}
      onPressIn={() => springTo(0.97)}
      onPressOut={() => springTo(1)}
      disabled={disabled || loading}
      style={[
        styles.button,
        { backgroundColor: pressed ? pressedBg : bg, borderColor: border, opacity: inactive ? 0.5 : 1 },
        lift,
        style,
        focusStyle,
        { transform: [{ scale }] },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={{ flexShrink: 1, textAlign: "center", fontFamily: font.sansSemibold, fontSize: typeScale.body, letterSpacing: 0.1, color: fg }}>
          {title}
        </Text>
      )}
    </AnimatedPressable>
  );
}

// ---------------------------------------------------------------- Form

type FieldProps = {
  label: string;
  /** Marks the label with a "*"; on forms that use it, a field without one is optional. */
  required?: boolean;
  value: string;
  onChangeText: (v: string) => void;
  /** Optional leading symbol from the app's Ionicons family. */
  icon?: keyof typeof Ionicons.glyphMap;
  /**
   * What is wrong with this field, shown under it.
   *
   * The forms had no way to say this at all: a rejected registration showed
   * one sentence at the bottom of the screen and left the owner to work out
   * which of six boxes it meant. Wiring it into `Field` rather than into each
   * screen is what makes the border, the message and the announcement agree
   * — the same argument the web app's own Field makes at the top of its file.
   */
  error?: string | null;
  /** One line under the label saying what to enter — web Field's `hint`. */
  hint?: string;
  /** An InfoTip beside the label; kept out of the label text so the input's name stays the label. */
  labelInfo?: ReactNode;
} & React.ComponentProps<typeof TextInput>;

/**
 * A labelled text input — the field every form in the app is built from.
 *
 * It is a forwardRef so a form can hand the keyboard on from one field to the
 * next: `onSubmitEditing` needs a ref to call `focus()` on, and a plain
 * function component swallows `ref` silently.
 *
 * `onFocus`/`onBlur` are pulled out of `rest` deliberately. `{...rest}` is
 * spread last so callers can override anything, which means a caller's own
 * `onFocus` would otherwise replace the one driving the focus border rather
 * than run alongside it. Pulling them out lets both run.
 *
 * Note `style` is still overridable and would replace the input's styling
 * wholesale, focus border included. No caller passes one today; if one ever
 * needs to, compose it as an array here rather than at the call site.
 */
export const Field = forwardRef<TextInputInstance, FieldProps>(function Field(
  { label, required, value, onChangeText, onFocus, onBlur, secureTextEntry, error, icon, hint, labelInfo, ...rest },
  ref,
) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);

  /*
   * Whether a password is currently readable.
   *
   * DEFAULT OFF, and reset on every mount, so nothing is ever shown that the
   * owner did not just ask to see. It exists because a password field is the
   * one input in the app that gives no feedback at all, and it is also the
   * one people most often get wrong — on a phone keyboard, with a capital
   * letter they cannot see. The alternative to revealing it is a failed login
   * nobody can diagnose, which on the login screen is indistinguishable from
   * a wrong account.
   *
   * The state lives here rather than at the call site because `Field` is what
   * knows how to lay the control out, and a toggle bolted on from outside is
   * how the button ends up overlapping the text on the one screen nobody
   * re-checked.
   */
  const [revealed, setRevealed] = useState(false);

  /*
   * The eye appears only once there is something to reveal.
   *
   * An empty password box has nothing to show, so a control sitting in it is
   * a button that does nothing — and on the login screen it is the first
   * thing the eye lands on, competing with the field it decorates. It arrives
   * with the first character.
   *
   * Clearing the field also re-hides: someone who reveals a password, clears
   * it and types a new one would otherwise have the new one on screen without
   * ever asking, because the reveal state outlived the value it described.
   */
  const isPassword = secureTextEntry === true;
  const hasText = value.length > 0;
  const showing = revealed && hasText;

  return (
    <View style={{ marginBottom: space.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs, marginBottom: 4 }}>
        <T variant="label" style={{ flexShrink: 1, color: t.textSecondary }}>
          {label}
          {required ? <T accessibilityElementsHidden importantForAccessibility="no" style={{ color: t.statusText.critical }}> *</T> : null}
        </T>
        {labelInfo}
      </View>
      {hint ? (
        <T variant="caption" accessibilityElementsHidden importantForAccessibility="no" style={{ marginTop: -2, marginBottom: 6, color: t.textMuted }}>
          {hint}
        </T>
      ) : null}
      <View style={{ justifyContent: "center" }}>
        {icon ? (
          <Ionicons
            name={icon}
            size={20}
            color={error ? t.statusText.critical : focused ? t.brandText : t.textMuted}
            style={{ position: "absolute", left: space.md, zIndex: 1 }}
            accessibilityElementsHidden
            importantForAccessibility="no"
          />
        ) : null}
        <TextInput
          ref={ref}
          value={value}
          onChangeText={onChangeText}
          placeholderTextColor={t.textFaint}
          secureTextEntry={isPassword && !showing}
          // Programmatically ties the input to the `label` text above it —
          // React Native has no `htmlFor`, so the input's own accessible name
          // has to carry the label. A caller with a more specific reading
          // (e.g. naming which line of a receipt this is for) can still
          // override it through `rest`.
          //
          // THE ERROR IS PART OF THE NAME while there is one. A failed submit
          // moves focus to the first invalid field (see AuthScreens'
          // focusFirstInvalid), and the message below is a POLITE live region
          // — which queues behind the focus announcement and, in practice,
          // gets cut off by it. The owner was landed on a box that said
          // "Email, edit box" and nothing about why they were sent there.
          accessibilityLabel={error ? `${label}, ${error}` : label}
          accessibilityHint={hint}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          style={{
            minHeight: TAP_FLOOR,
            // Width stays at 1 either way: a thicker focus border would reflow
            // every field below it each time focus moves. Colour alone carries it.
            borderWidth: 1,
            // An error outranks focus: the field an owner is fixing is the
            // one they are in, and losing the red the moment they tap it
            // takes the marker away exactly when it is being acted on.
            borderColor: error ? t.statusText.critical : focused ? t.brand[600] : t.borderStrong,
            borderRadius: radius.md,
            paddingHorizontal: space.md,
            paddingLeft: icon ? 44 : space.md,
            // Room for the reveal button, so a long password never runs
            // underneath it.
            paddingRight: isPassword && hasText ? 48 : space.md,
            paddingVertical: space.sm,
            fontFamily: font.sans,
            fontSize: typeScale.body,
            color: t.textPrimary,
            backgroundColor: t.surface,
          }}
          {...rest}
        />
        {isPassword && hasText ? (
          <Pressable
            onPress={() => setRevealed((r) => !r)}
            accessibilityRole="button"
            /*
             * The label states the ACTION, and accessibilityState carries the
             * current state. A label describing the state instead would leave
             * a screen-reader user unable to tell what pressing it would do —
             * and an icon on its own says nothing at all.
             */
            accessibilityLabel={showing ? "Hide password" : "Show password"}
            accessibilityState={{ selected: showing }}
            hitSlop={10}
            style={({ pressed }) => [{
              position: "absolute",
              right: 4,
              paddingHorizontal: space.sm,
              paddingVertical: space.sm,
            }, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons
              name={showing ? "eye-off-outline" : "eye-outline"}
              size={20}
              color={t.textMuted}
            />
          </Pressable>
        ) : null}
      </View>
      {/*
        `accessibilityLiveRegion` so a message that appears after a failed
        submit is spoken, rather than sitting silently under a field the
        owner has already moved past. The glyph is there because severity is
        never carried by colour alone — the same rule Alert and Callout follow.
      */}
      {error ? <FieldError>{error}</FieldError> : null}
    </View>
  );
});

/** What is wrong with a field, under it. Also used by controls that are not a `Field` (the category picker). */
export function FieldError({ children }: { children: ReactNode }) {
  const t = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ flexDirection: "row", gap: 5, marginTop: 5, alignItems: "flex-start" }}
    >
      <Ionicons
        name="alert-circle-outline"
        size={16}
        color={t.statusText.critical}
        accessibilityElementsHidden
        importantForAccessibility="no"
      />
      <T style={{ flex: 1, fontSize: typeScale.caption, lineHeight: 17, color: t.statusText.critical }}>{children}</T>
    </View>
  );
}

/**
 * A labelled checkbox.
 *
 * Its own component because a checkbox's label sits BESIDE the control rather
 * than above it, which is the one shape `Field` cannot express — and
 * hand-rolling it at the call site is how the hit area ends up being the 20px
 * box instead of the whole row. The whole row is the target here, label
 * included.
 */
export function Checkbox({
  label,
  hint,
  checked,
  onChange,
  style,
  disabled = false,
}: {
  label: string;
  /** Optional line under the label, for saying what the choice actually does. */
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  style?: ViewStyle;
  disabled?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={() => onChange(!checked)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      disabled={disabled}
      style={({ pressed }) => [[
        {
          flexDirection: "row",
          alignItems: "flex-start",
          gap: space.sm,
          minHeight: TAP_FLOOR,
          paddingVertical: space.sm,
          marginBottom: space.md,
        },
        style,
      ], { opacity: pressed ? 0.7 : 1 }]}
    >
      <View
        style={{
          width: 20,
          height: 20,
          marginTop: 1,
          borderRadius: 5,
          borderWidth: checked ? 0 : 1.5,
          borderColor: t.ink[300],
          backgroundColor: checked ? t.brandFill : t.surface,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {/* The tick is not the only signal — the fill carries it too. */}
        {checked ? <Ionicons name="checkmark" size={14} color={t.onBrandFill} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>{label}</T>
        {hint ? (
          <T variant="caption" style={{ marginTop: 2 }}>
            {hint}
          </T>
        ) : null}
      </View>
    </Pressable>
  );
}

// ---------------------------------------------------------------- Selection

/**
 * One choice out of a list, behind a dropdown.
 *
 * WHY THIS EXISTS ALONGSIDE `SelectChip`. Chips are right when the options
 * are few and the owner benefits from seeing them all at once — a period
 * filter, a record type. They are wrong for categories on an itemised
 * receipt, which is where they were being used: a business with a dozen
 * categories renders a dozen chips wrapping over three or four lines, and
 * then does it AGAIN for every line on the receipt. A nine-item receipt put
 * roughly a hundred chips on one screen, which is most of why that screen was
 * unreadable.
 *
 * A dropdown trades one tap for a constant, scannable row. The list itself
 * gets a sheet with room to breathe, which is also where a long category list
 * stops being a wall.
 *
 * Deliberately not a native picker: `@react-native-picker/picker` renders as
 * a system control that takes no styling on Android, so it would be the one
 * input in the app that ignores the design system entirely.
 */
const recentCategoryChoices = new Map<string, number[]>();

export function CategorySelect<Option extends { id: number; name: string; kind?: "business" | "personal"; detail?: string | null }>({
  openRef,
  onClear,
  onOpenChange,
  suggestedIds,
  options,
  value,
  onChange,
  placeholder = "Choose a category",
  /** What this selects FOR — read out after the value, never shown. */
  accessibilityContext,
  sheetTitle = "Choose a category",
  disabled,
}: {
  openRef?: Ref<() => void>;
  onClear?: () => void;
  onOpenChange?: (open: boolean) => void;
  suggestedIds?: readonly number[];
  options: readonly Option[];
  value: number | null;
  onChange: (id: number) => void;
  placeholder?: string;
  accessibilityContext?: string;
  sheetTitle?: string;
  disabled?: boolean;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
      onOpenChange?.(false);
    }
  }, [disabled, open, onOpenChange]);
  useImperativeHandle(openRef, () => () => {
    if (disabledRef.current) return;
    setOpen(true);
    onOpenChange?.(true);
  }, [onOpenChange]);
  // Store IDs only, separated by the business's available category set.
  const recentScope = options.map((option) => option.id).sort((a, b) => a - b).join(",");

  const selected = options.find((o) => o.id === value) ?? null;
  const personal = selected?.kind === "personal";
  // Personal categories are marked in words wherever they appear, so a
  // household purchase is never mistaken for a business cost at a glance.
  const sheetOptions = options.map((option) => ({ ...option, detail: option.detail ?? (option.kind === "personal" ? "Personal" : null) }));

  return (
    <>
      <Pressable
        onPress={() => {
          if (disabledRef.current) return;
          haptics.tapped();
          setOpen(true);
          onOpenChange?.(true);
        }}
        disabled={disabled}
        accessibilityRole="button"
        /*
         * The value first, then what it is for. A screen reader moving down
         * an itemised receipt hears "Inventory, category for Rice 25kg" —
         * "Inventory" alone would not say which line it files.
         */
        accessibilityLabel={
          `${selected ? selected.name : placeholder}` +
          (personal ? ", personal" : "") +
          (accessibilityContext ? `, category for ${accessibilityContext}` : ", category")
        }
        accessibilityState={{ disabled: !!disabled, expanded: open }}
        style={({ pressed }) => ({
          minHeight: TAP_FLOOR,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: space.sm,
          borderWidth: 1,
          borderColor: selected ? t.borderStrong : t.status.warning,
          borderRadius: radius.md,
          backgroundColor: t.surface,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          opacity: disabled ? 0.6 : pressed ? 0.85 : 1,
        })}
      >
        <T
          numberOfLines={1}
          style={{
            flex: 1,
            fontSize: typeScale.bodySm,
            // An unset category is not a placeholder to be styled away — it is
            // the thing standing between the owner and saving, so it is
            // written in the colour the rest of the app uses for "needs you".
            color: selected ? t.textPrimary : t.statusText.warning,
          }}
        >
          {selected ? selected.name : placeholder}
        </T>
        {personal ? <T variant="caption">Personal</T> : null}
        <Ionicons name="chevron-down" size={16} color={t.textMuted} />
      </Pressable>

      <OptionSheet
        visible={open && !disabled}
        title={sheetTitle}
        options={sheetOptions}
        value={value}
        onChoose={(id) => {
          if (disabledRef.current) return;
          const recent = recentCategoryChoices.get(recentScope) ?? [];
          recentCategoryChoices.set(recentScope, [id, ...recent.filter((entry) => entry !== id)].slice(0, 4));
          // Session-only convenience, bounded even when owners switch businesses.
          if (recentCategoryChoices.size > 20) recentCategoryChoices.delete(recentCategoryChoices.keys().next().value!);
          onChange(id);
        }}
        onClose={() => { setOpen(false); onOpenChange?.(false); }}
        onClear={value !== null ? onClear : undefined}
        emptyText="No categories yet. Close this and add one first."
        searchPlaceholder="Search categories"
        recentIds={recentCategoryChoices.get(recentScope)}
        suggestedIds={suggestedIds}
      />
    </>
  );
}


/**
 * One option out of a set the owner can pick from — a filter, a category, a
 * CSV column.
 *
 * Five screens had each grown their own copy of this chip. They were already
 * pixel-identical, so nothing here is a redesign; what differed was the parts
 * you cannot see. Some declared `accessibilityState`, some declared nothing,
 * and not one of them gave any feedback on touch. Those are exactly the
 * details that get forgotten on the sixth copy, which is the argument for
 * there being only one.
 *
 * Deliberately presentational. Toggle-to-clear, an "Any" option, single
 * versus multi select — all of that stays at the call-site, because it
 * genuinely differs per screen and a chip that owned it would need a flag for
 * each variation.
 */
export function SelectChip({
  label,
  selected,
  onPress,
  accessibilityLabel,
  disabled,
  haptic = true,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  disabled?: boolean;
  haptic?: boolean;
}) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => {
        // The chip fires its own selection haptic so no call-site has to
        // remember to. `haptic={false}` exists for the caller that already
        // fires one of its own and would otherwise buzz twice.
        if (haptic) haptics.tapped();
        onPress();
      }}
      style={({ pressed }) => [
        styles.chip,
        {
          borderColor: selected ? t.selectFill : t.borderStrong,
          backgroundColor: selected ? t.selectFill : pressed ? t.surfaceMuted : t.surface,
          opacity: disabled ? 0.6 : 1,
        },
      ]}
    >
      <T
        style={{
          fontSize: typeScale.caption,
          fontFamily: selected ? font.sansSemibold : font.sansMedium,
          color: selected ? t.onSelectFill : t.textSecondary,
        }}
      >
        {label}
      </T>
    </Pressable>
  );
}

/**
 * A short list of mutually exclusive options, all visible at once — a period
 * switcher, a pair of tabs.
 *
 * The track behind the segments is the whole point of the form: it draws the
 * group as ONE control with a marker moving between fixed slots, rather than
 * as several separate things that happen to sit next to each other. That is
 * also why the segments carry no borders of their own — the track already
 * says where the control begins and ends, and a border on each segment would
 * say it a second time.
 *
 * React Native has no dependable "tablist"/"tab" role, so every segment is a
 * button carrying its own selected state. That is what VoiceOver and TalkBack
 * actually read out in a way that means something.
 *
 * The generic is named `Value` rather than `T` on purpose: `T` is the text
 * primitive above, and a type parameter of the same name would shadow it
 * inside this function.
 */
export function SegmentedControl<Value extends string | number>({
  options,
  value,
  onChange,
  accessibilityLabel,
  stacked,
}: {
  // readonly so a call-site can declare its options `as const` and have the
  // literal value types flow through to `onChange` — without that, `value`
  // widens to string and stops matching the state setter it feeds.
  options: readonly { label: string; value: Value; icon?: keyof typeof Ionicons.glyphMap }[];
  value: Value;
  onChange: (v: Value) => void;
  /**
   * What the group of options is FOR. Prefixed onto each segment's spoken
   * name rather than set on the track, because a label on the track is
   * silence: the track is a plain View, and a View is not an accessibility
   * element unless it sets `accessible` — which here would swallow the very
   * buttons it describes. Six call-sites were passing this and none of it was
   * ever read aloud.
   */
  accessibilityLabel?: string;
  /**
   * Force the stacked layout. Left undefined, the control decides for itself
   * from the window — see below. Pass it only to override that.
   */
  stacked?: boolean;
}) {
  const t = useTheme();
  const styles = useStyles();
  /*
   * ADAPTIVE BY DEFAULT, not by remembering to ask.
   *
   * Side by side, each segment gets a fraction of the row and its label wraps
   * as the system font grows — "Opportunities" at 200% text becomes a column
   * of syllables, and three of those make a control taller than the card it
   * filters. The same happens on a narrow phone at normal text.
   *
   * The rule (width < 360 || fontScale > 1.2) is the one SettingsScreen had
   * already worked out by hand. It was the only call-site of six that passed
   * it, so the theme picker reflowed on a large-text phone and the Insights
   * tabs, the record-type filter, the comparison period, the what-if unit and
   * the open/closed picker did not. Owning the decision here is what makes it
   * true everywhere instead of wherever someone thought to type it.
   */
  const { width, fontScale } = useWindowDimensions();
  const stacks = stacked ?? (width < 360 || fontScale > 1.2);
  const highlight = useSegmentHighlight(options.findIndex((option) => option.value === value));
  return (
    <View style={[styles.segmentTrack, stacks && { flexDirection: "column" }]}>
      {highlight.ready ? (
        <Animated.View
          pointerEvents="none"
          style={[
            highlight.style,
            {
              borderRadius: radius.sm,
              backgroundColor: t.surfaceRaised,
              ...shadowStyle({ color: t.shadow, offsetY: 1, opacity: 0.1 * t.shadowStrength, blurRadius: 4, elevation: 2 }),
            },
          ]}
        />
      ) : null}
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            onLayout={highlight.onLayoutFor(index)}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel ? `${accessibilityLabel}, ${option.label}` : undefined}
            accessibilityState={{ selected }}
            onPress={() => {
              haptics.tapped();
              onChange(option.value);
            }}
            style={({ pressed }) => [
              styles.segment,
              stacks && { flex: 0, paddingVertical: space.sm },
              {
                backgroundColor: selected && !highlight.ready ? t.surfaceRaised : "transparent",
                opacity: pressed ? 0.85 : 1,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
              },
            ]}
          >
            {/*
              Optional, and it stays optional. A period switcher
              ("This week" / "This month") has nothing an icon would clarify,
              whereas the three insight sections are destinations an owner
              returns to and learns the shape of. Forcing every segmented
              control to carry one would mean inventing glyphs for the
              switchers that do not want them.
            */}
            {option.icon ? (
              <Ionicons name={option.icon} size={14} color={selected ? t.brandText : t.textMuted} />
            ) : null}
            <T
              style={{
                fontSize: typeScale.label,
                fontFamily: selected ? font.sansSemibold : font.sansMedium,
                color: selected ? t.brandText : t.ink[600],
              }}
            >
              {option.label}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}


/**
 * The bottom sheet both dropdowns open.
 *
 * Extracted the moment there was a second one. This app already has a test
 * (chipConsistency) that exists because eleven hand-rolled chips drifted into
 * five visual treatments, and a modal is a far bigger surface to let drift —
 * the backdrop, the swallow behaviour, the tick, the safe-area padding are
 * each a detail the second copy would get slightly wrong.
 *
 * `transparent` with the sheet at the bottom rather than a full-screen modal:
 * the row being changed stays visible above it, which is what lets someone
 * check what they are choosing FOR while they choose.
 */
export function OptionSheet<Option extends { id: number | string; name: string; detail?: string | null; kind?: string }>({
  visible,
  title,
  options,
  value,
  onChoose,
  onClose,
  onClear,
  emptyText,
  searchPlaceholder,
  recentIds = [],
  suggestedIds,
}: {
  visible: boolean;
  title: string;
  options: readonly Option[];
  value: Option["id"] | null;
  onChoose: (id: Option["id"]) => void;
  onClose: () => void;
  onClear?: () => void;
  emptyText: string;
  searchPlaceholder?: string;
  recentIds?: readonly Option["id"][];
  suggestedIds?: readonly Option["id"][];
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const matches = options.filter((option) => !query || option.name.toLocaleLowerCase().includes(query));
  const remaining = new Map(matches.map((entry) => [entry.id, entry]));
  const shown: Option[] = [];
  const headings = new Map<number, string>();
  function append(ids: Iterable<Option["id"]>, heading?: string) {
    const start = shown.length;
    for (const id of ids) {
      const option = remaining.get(id);
      if (option) {
        shown.push(option);
        remaining.delete(id);
      }
    }
    if (heading && shown.length > start) headings.set(start, heading);
  }
  if (suggestedIds && !query) {
    append(suggestedIds, "Suggested by FinSight");
    append(recentIds, "Recently used");
    append(matches.filter((entry) => entry.kind !== "personal").map((entry) => entry.id), "Business");
    append(remaining.keys(), "Personal");
  } else {
    if (!query) append(recentIds, "Recently chosen");
    append(remaining.keys(), shown.length ? "All categories" : undefined);
  }
  const close = () => { setSearch(""); onClose(); };

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: t.scrim, justifyContent: "flex-end" }}>
        <RisingSheet>
          <Pressable
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel="Close without choosing"
            style={[StyleSheet.absoluteFill, { minHeight: TAP_FLOOR, minWidth: TAP_FLOOR }]}
          />
          <View
            style={{
              backgroundColor: t.surfaceRaised,
              borderTopLeftRadius: radius.xl,
              borderTopRightRadius: radius.xl,
              paddingTop: space.md,
              paddingBottom: insets.bottom + space.md,
              maxHeight: "70%",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: space.lg,
                paddingBottom: space.sm,
              }}
            >
              <T variant="heading" accessibilityRole="header" style={{ color: t.brandHeading }}>
                {title}
              </T>
              <Pressable
                onPress={close}
                accessibilityRole="button"
                accessibilityLabel="Close"
                hitSlop={10}
                style={({ pressed }) => [{ padding: space.xs }, { opacity: pressed ? 0.7 : 1 }]}
              >
                <Ionicons name="close" size={20} color={t.textMuted} />
              </Pressable>
            </View>

            {searchPlaceholder ? (
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder={searchPlaceholder}
                accessibilityLabel={searchPlaceholder}
                placeholderTextColor={t.textMuted}
                autoCorrect={false}
                style={{ minHeight: TAP_FLOOR, marginHorizontal: space.lg, marginBottom: space.sm, paddingHorizontal: space.md, borderWidth: 1, borderColor: t.borderStrong, borderRadius: radius.md, color: t.textPrimary, fontFamily: font.sans, fontSize: typeScale.body }}
              />
            ) : null}
            <ScrollView keyboardShouldPersistTaps="handled">
              {shown.map((option, index) => {
                const isSelected = option.id === value;
                return (
                  <View key={String(option.id)}>
                    {headings.has(index) ? <T variant="label" accessibilityRole="header" style={{ paddingHorizontal: space.lg, paddingVertical: space.sm }}>{headings.get(index)}</T> : null}
                    <Pressable
                    onPress={() => {
                      haptics.tapped();
                      onChoose(option.id);
                      close();
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: space.sm,
                      minHeight: TAP_FLOOR,
                      paddingHorizontal: space.lg,
                      paddingVertical: space.sm,
                      backgroundColor: pressed ? t.surfaceMuted : isSelected ? t.brandSurface : t.surfaceRaised,
                    })}
                  >
                    <T style={{ flex: 1, fontSize: typeScale.body, color: isSelected ? t.brandHeading : t.ink[800] }}>
                      {option.name}
                    </T>
                    {option.detail ? <T variant="caption">{option.detail}</T> : null}
                    {/* A tick as well as the tint — never colour alone. */}
                    {isSelected ? <Ionicons name="checkmark" size={18} color={t.brand[600]} /> : null}
                    </Pressable>
                  </View>
                );
              })}
              {shown.length === 0 ? (
                <T variant="caption" style={{ paddingHorizontal: space.lg, paddingVertical: space.md }}>
                  {query ? "No categories match. Try another name." : emptyText}
                </T>
              ) : null}
            </ScrollView>
            {onClear ? (
              <Button title="Clear selection" variant="ghost" onPress={() => { onClear(); close(); }} />
            ) : null}
          </View>
        </RisingSheet>
      </View>
    </Modal>
  );
}

/**
 * A compact dropdown, shaped as a pill.
 *
 * Distinct from CategorySelect on purpose. That one is a form FIELD — full
 * width, sitting under a label, holding an answer the owner must give. This
 * is a VIEW control: it changes what the screen shows, sits inline above the
 * content it governs, and always has a value. A period switcher rendered as a
 * full-width field would look like something waiting to be filled in.
 */
export function DropdownPill<Value extends string | number>({
  options,
  value,
  onChange,
  icon,
  sheetTitle,
  accessibilityLabel,
}: {
  options: readonly { label: string; value: Value }[];
  value: Value;
  onChange: (v: Value) => void;
  icon?: keyof typeof Ionicons.glyphMap;
  sheetTitle: string;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);

  return (
    <>
      <Pressable
        onPress={() => {
          haptics.tapped();
          setOpen(true);
        }}
        accessibilityRole="button"
        accessibilityLabel={`${accessibilityLabel ?? sheetTitle}: ${current?.label ?? ""}`}
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => ({
          alignSelf: "flex-start",
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          // A pill that changes what the screen shows is still a full target.
          // It was `TAP - 6` (38) with no hitSlop to make up the difference.
          minHeight: TAP_FLOOR,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          borderRadius: radius.full,
          borderWidth: 1,
          borderColor: t.borderStrong,
          backgroundColor: t.surface,
          opacity: pressed ? 0.85 : 1,
        })}
      >
        {icon ? <Ionicons name={icon} size={16} color={t.ink[600]} /> : null}
        <T style={{ fontSize: 13.5, color: t.ink[800], fontFamily: font.sansMedium }}>{current?.label}</T>
        <Ionicons name="chevron-down" size={16} color={t.textMuted} />
      </Pressable>

      <OptionSheet
        visible={open}
        title={sheetTitle}
        options={options.map((o) => ({ id: o.value, name: o.label }))}
        value={value}
        onChoose={(id) => onChange(id as Value)}
        onClose={() => setOpen(false)}
        emptyText="Nothing to choose from."
      />
    </>
  );
}


/**
 * A yes/no question about something that cannot be undone with one tap.
 *
 * A SHEET RATHER THAN `Alert.alert`. The system dialog is the right tool when
 * the answer is genuinely binary and the app has nothing to add — but it
 * cannot be styled, so it arrives as a piece of Android in the middle of an
 * app that has been careful about every other surface, and its buttons read
 * in the system's words rather than in the app's. This says what will happen
 * in FinSight's own voice and puts the destructive answer where the eye
 * already goes.
 *
 * Cancel sits on the LEFT and is the plain one; the destructive action is on
 * the right and filled. That is the wrong way round for iOS convention and
 * the right way round for the phones this app is for, which are Android
 * almost without exception.
 */
export function ConfirmSheet({
  visible,
  title,
  body,
  confirmLabel,
  cancelLabel = "Cancel",
  confirmVariant = "brand",
  presentation = "sheet",
  busy = false,
  error,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /**
   * How the confirm button is painted. Named for what it IS rather than for
   * what the action means, because the two do not line up: signing out is the
   * most destructive thing on the More screen and still wants FinSight's
   * green, not a red that would imply data is about to be lost.
   */
  confirmVariant?: "brand" | "primary" | "danger";
  presentation?: "sheet" | "dialog";
  /**
   * True while the confirmed action is running. It puts a spinner on the
   * confirm button, and it LOCKS THE SHEET: cancel, the backdrop and the
   * system back button all stop dismissing, because an owner who taps away
   * mid-sign-out is left on a screen that looks signed in over a session that
   * may already be half torn down — the double-tap and the mis-tap are the
   * same hazard here.
   */
  busy?: boolean;
  /** What went wrong the last time confirm ran, shown inside the sheet. */
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const dismiss = () => {
    if (!busy) onCancel();
  };
  const { width, fontScale } = useWindowDimensions();
  const stackActions = width < 360 || fontScale >= 1.3;
  const reduceMotion = useReducedMotion();
  const dialog = presentation === "dialog";

  return (
    <Modal visible={visible} transparent animationType={reduceMotion ? "none" : "fade"} statusBarTranslucent onRequestClose={dismiss} accessibilityLabel={dialog ? title : undefined}>
      <View style={{ flex: 1, backgroundColor: t.scrim, justifyContent: dialog ? "center" : "flex-end", paddingTop: insets.top + (dialog ? space.xl : space.lg), ...(dialog ? { paddingHorizontal: space.xl, paddingBottom: insets.bottom + space.xl } : {}) }}>
        <RisingSheet dialog={dialog}>
        <Pressable
          onPress={dismiss}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={StyleSheet.absoluteFill}
        />
          <View
            accessibilityViewIsModal
            style={{
              width: "100%",
              maxWidth: dialog ? 400 : 720,
              maxHeight: "100%",
              alignSelf: "center",
              backgroundColor: t.surfaceRaised,
              ...(dialog ? { borderRadius: radius.lg } : { borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }),
            }}
          >
            <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled" contentContainerStyle={dialog ? { padding: space.xl } : { paddingTop: space.md, paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.lg }}>
            {/* The grabber. Says "this came from the bottom and goes back there". */}
            {!dialog ? <View
              style={{
                alignSelf: "center",
                width: 36,
                height: 4,
                borderRadius: 2,
                backgroundColor: t.borderStrong,
                marginBottom: space.lg,
              }}
            /> : null}

            <T variant="title" accessibilityRole="header" style={{ textAlign: "center", ...(dialog ? { color: t.textPrimary } : {}) }}>
              {title}
            </T>
            {body ? (
              <T style={{ fontSize: dialog ? typeScale.body : typeScale.bodySm, color: t.ink[600], textAlign: "center", marginTop: 6, lineHeight: dialog ? 24 : 20 }}>
                {body}
              </T>
            ) : null}

            {error ? (
              <View style={{ marginTop: space.md }}>
                <ErrorNote>{error}</ErrorNote>
              </View>
            ) : null}

            <View style={{ flexDirection: stackActions ? "column" : "row", gap: space.sm, marginTop: space.lg }}>
              <View style={stackActions ? undefined : { flex: 1 }}>
                <Button title={cancelLabel} variant="secondary" onPress={dialog ? dismiss : onCancel} disabled={busy} focusRingColor={dialog ? t.brandText : undefined} />
              </View>
              <View style={stackActions ? undefined : { flex: 1 }}>
                <Button title={confirmLabel} variant={confirmVariant} onPress={onConfirm} loading={busy} focusRingColor={dialog ? confirmVariant === "brand" ? t.onBrandFill : confirmVariant === "primary" ? t.ACCENT.onFill : t.brandText : undefined} />
              </View>
            </View>
            </ScrollView>
          </View>
        </RisingSheet>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------- FilterPills

/**
 * A single-choice filter drawn as separate pills, the chosen one filled with
 * the ink colour (Records, Expense review). Radios, which is the right spoken
 * role for one-of-many. Wraps rather than squeezing on a narrow phone.
 * No hitSlop: the pills sit a gap apart, so slop would overlap a neighbour.
 */
export function FilterPills<Value extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
}: {
  options: readonly { label: string; value: Value }[];
  value: Value;
  onChange: (v: Value) => void;
  /** What the group filters, prefixed onto each pill's spoken name. */
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm }}>
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={accessibilityLabel ? `${accessibilityLabel}, ${option.label}` : option.label}
            accessibilityState={{ checked }}
            onPress={() => {
              haptics.tapped();
              onChange(option.value);
            }}
            style={({ pressed }) => ({
              minHeight: TAP_FLOOR,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: space.lg,
              borderRadius: radius.full,
              borderWidth: 1,
              borderColor: checked ? t.selectFill : t.border,
              backgroundColor: checked ? t.selectFill : t.surface,
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <T style={{ fontSize: typeScale.bodySm, fontFamily: checked ? font.sansSemibold : font.sansMedium, color: checked ? t.onSelectFill : t.textPrimary }}>{option.label}</T>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The glyph a list card leads with (records, review, repeating payments): bare and muted in every theme, no tile behind it. */
export function RowIcon({ name, rotate }: { name: keyof typeof Ionicons.glyphMap; rotate?: string }) {
  const t = useTheme();
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: 24, height: 40, alignItems: "center", justifyContent: "center", alignSelf: "center" }}>
      <Ionicons name={name} size={20} color={t.textMuted} style={rotate ? { transform: [{ rotate }] } : undefined} />
    </View>
  );
}

/**
 * One tappable item in a list of cards, laid out like a record: badge, a bold
 * title over one quiet line, and the figure centred on the right.
 */
export function ListCardRow({ icon, rotate, title, titleColor, subtitle, subtitleLines = 1, amount, amountColor, trailing, onPress, accessibilityLabel }: {
  icon: keyof typeof Ionicons.glyphMap;
  rotate?: string;
  title: string;
  titleColor?: string;
  /** One line under the title; a node so a call-site can colour the part that says why. */
  subtitle?: ReactNode;
  /** Two for explanations that would lose their point cut at one line (More's destinations). */
  subtitleLines?: number;
  amount?: ReactNode;
  amountColor?: string;
  /** Something other than a figure on the right, such as a chevron or a switch. */
  trailing?: ReactNode;
  /** Absent means a plain card that is not a button. */
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  // Narrow phone or large text: the figure drops under the title so the title keeps its width.
  const stacked = width < 390 || fontScale > 1.2;
  const figure = amount !== undefined && amount !== null ? <T style={{ fontFamily: font.monoSemibold, fontSize: typeScale.bodyLg, fontVariant: ["tabular-nums"], color: amountColor ?? t.textPrimary }}>{amount}</T> : null;
  const body = (
    <>
      <RowIcon name={icon} rotate={rotate} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <T numberOfLines={1} style={{ fontSize: typeScale.body, fontFamily: font.sansSemibold, color: titleColor ?? t.textPrimary }}>{title}</T>
        {stacked ? figure : null}
        {subtitle ? <T variant="caption" numberOfLines={subtitleLines}>{subtitle}</T> : null}
      </View>
      {stacked ? null : figure}
      {trailing}
      {/* Only a row that opens something says so. */}
      {onPress ? <Ionicons name="chevron-forward" size={16} color={t.textMuted} /> : null}
    </>
  );
  const row = { ...listCard(t), flexDirection: "row" as const, alignItems: "center" as const, gap: space.md };
  if (!onPress) return <View accessible={!!accessibilityLabel} accessibilityLabel={accessibilityLabel} style={{ ...row, minHeight: TAP_FLOOR }}>{body}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} style={({ pressed }) => ({ ...row, minHeight: TAP_FLOOR, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      {body}
    </Pressable>
  );
}

// ---------------------------------------------------------------- Card

/** A faint brand wash from the top corner, for key summary cards only. */
export function CardWash({ cornerRadius = radius.xl }: { cornerRadius?: number }) {
  const t = useTheme();
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="cardWash" x1="0" y1="0" x2="0.9" y2="1">
            <Stop offset="0" stopColor={t.cardWash} stopOpacity={t.mode === "dark" ? 0.12 : 0.16} />
            <Stop offset="0.7" stopColor={t.cardWash} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" rx={Math.max(cornerRadius - 1, 0)} fill="url(#cardWash)" />
      </Svg>
    </View>
  );
}

export function Card({
  children,
  style,
  emphasis = false,
  tint = false,
}: {
  children: ReactNode;
  style?: ViewStyle;
  emphasis?: boolean;
  /** The faint green wash; reserve it for a screen's key summary card. */
  tint?: boolean;
}) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <View
      style={[
        styles.card,
        emphasis && { backgroundColor: t.brandSurface, borderColor: t.brand[200], borderTopColor: t.brand[200] },
        style,
      ]}
    >
      {tint ? <CardWash cornerRadius={typeof style?.borderRadius === "number" ? style.borderRadius : radius.xl} /> : null}
      {children}
    </View>
  );
}

// ---------------------------------------------------------------- StatTile

export function StatTile({
  label,
  value,
  sublabel,
  emphasis = false,
}: {
  label: string;
  value: number;
  sublabel?: string;
  emphasis?: boolean;
}) {
  const t = useTheme();
  return (
    <Card emphasis={emphasis} style={{ flex: 1, minWidth: 150 }}>
      <T variant="label" style={{ textTransform: "uppercase", letterSpacing: 0.4, color: emphasis ? t.brandText : t.textMuted }}>
        {label}
      </T>
      <Money value={value} size={typeScale.titleLg} weight="semibold" color={emphasis ? t.brandHeading : t.textPrimary} style={{ marginTop: space.xs }} />
      {sublabel ? <T variant="caption" style={{ marginTop: space.xs, color: t.textMuted }}>{sublabel}</T> : null}
    </Card>
  );
}

// ---------------------------------------------------------------- Alert family

/**
 * `ink` is the TEXT colour and `solid` is the FILL under white ink — the
 * severity bar, the glyph disc, the badge. In Light they were the same value
 * doing both jobs; in Dark they cannot be, because a red light enough to read
 * on a near-black card cannot carry white text. See the split-roles note in
 * theme/palette.ts.
 *
 * The two surface reds that used to sit here (#fef2f2 and #fdecec, and
 * #fff7ed against #fdf0ea) were the same wash written twice, a percent apart.
 * They are one `statusSurface` token now.
 */
const alertSpec = (
  t: Palette,
): Record<AlertKind, { label: string; glyph: keyof typeof Ionicons.glyphMap; ink: string; solid: string; surface: string }> => ({
  "needs-review": {
    label: "Needs review",
    glyph: "alert",
    ink: t.statusText.critical,
    solid: t.statusSolid.critical,
    surface: t.statusSurface.critical,
  },
  "large-expense": {
    label: "Large expense",
    glyph: "arrow-up",
    ink: t.statusText.serious,
    solid: t.statusSolid.serious,
    surface: t.statusSurface.serious,
  },
  duplicate: {
    label: "Possible duplicate",
    glyph: "copy-outline",
    ink: t.statusText.warning,
    solid: t.statusSolid.warning,
    surface: t.statusSurface.warning,
  },
  // Serious, not informational — mirrors web's `recurring` spec.
  recurring: {
    label: "Recurring payment",
    glyph: "repeat",
    ink: t.statusText.serious,
    solid: t.statusSolid.serious,
    surface: t.statusSurface.serious,
  },
  info: {
    label: "For your information",
    glyph: "information",
    ink: t.brandText,
    solid: t.brandSolid,
    surface: t.brandSurface,
  },
});

/**
 * Same visual grammar as web: severity bar, circled glyph, label, then detail.
 * Severity is never colour-alone — every variant carries its own glyph and a
 * written label.
 */
export function Alert({
  kind,
  label,
  children,
  meta,
}: {
  kind: AlertKind;
  label?: string;
  children: ReactNode;
  meta?: string;
}) {
  const t = useTheme();
  const styles = useStyles();
  const spec = alertSpec(t)[kind];
  return (
    <View style={[styles.alert, { backgroundColor: spec.surface }]}>
      <View style={{ width: 4, backgroundColor: spec.solid }} />
      <View style={styles.alertBody}>
        <View style={{ flexDirection: "row", gap: space.sm }}>
          <View accessibilityElementsHidden importantForAccessibility="no" style={styles.glyph}>
            <Ionicons name={spec.glyph} size={14} color={t.textMuted} />
          </View>
          <View style={{ flex: 1 }}>
            <T variant="label" style={{ color: spec.ink, textTransform: "uppercase", letterSpacing: 0.3 }}>
              {label ?? spec.label}
            </T>
            <T style={{ fontSize: typeScale.bodySm, marginTop: 2 }}>{children}</T>
            {meta ? <T variant="caption" style={{ marginTop: 2 }}>{meta}</T> : null}
          </View>
        </View>
      </View>
    </View>
  );
}

export function AlertBadge({ kind, label }: { kind: AlertKind; label?: string }) {
  const t = useTheme();
  const styles = useStyles();
  const spec = alertSpec(t)[kind];
  return (
    <View style={[styles.badge, { backgroundColor: spec.solid, flexDirection: "row", alignItems: "center", gap: 3 }]}>
      <Ionicons name={spec.glyph} size={11} color={t.textOnFill} accessibilityElementsHidden importantForAccessibility="no" />
      <Text style={{ color: t.textOnFill, fontSize: typeScale.micro, fontFamily: font.sansMedium }}>{label ?? spec.label}</Text>
    </View>
  );
}

// ---------------------------------------------------------------- Empty state

export function EmptyState({
  title,
  body,
  action,
  icon = "add",
  image,
}: {
  title: string;
  body?: string;
  action?: ReactNode;
  icon?: keyof typeof Ionicons.glyphMap;
  /**
   * A mascot illustration to show instead of the glyph circle, for the
   * states `docs/mascot-scenario-library.md` maps to a specific pose rather
   * than a generic icon. Takes over from `icon` when present.
   */
  image?: ImageSourcePropType;
}) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <Card style={{ alignItems: "center", paddingVertical: space.xxl }}>
      {image ? (
        <Image
          source={image}
          style={{ width: 96, height: 96 }}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
        />
      ) : (
        <View style={styles.emptyIcon}>
          <Ionicons name={icon} size={22} color={t.brand[600]} />
        </View>
      )}
      {/*
        A header even though nothing follows it. When a list comes back empty
        this line is the only thing naming the region, so a reader moving by
        heading still lands somewhere that says where they are rather than
        skipping the screen entirely.
      */}
      <T
        accessibilityRole="header"
        variant="heading"
        style={{ marginTop: space.md, textAlign: "center", color: t.textPrimary }}
      >
        {title}
      </T>
      {body ? (
        <T style={{ marginTop: space.sm, textAlign: "center", color: t.textMuted, fontSize: typeScale.bodySm }}>{body}</T>
      ) : null}
      {action ? <View style={{ marginTop: space.lg, alignSelf: "stretch" }}>{action}</View> : null}
    </Card>
  );
}

/**
 * A section that is closed until it is wanted — the app's `<details>`.
 *
 * WHY IT IS A SHARED PRIMITIVE rather than a boolean and a chevron at the
 * call site: this is a control whose whole job is to have a STATE, and the
 * state is the part that gets dropped. A hand-rolled version is a Pressable
 * with a rotating chevron and nothing in `accessibilityState`, which reads to
 * VoiceOver and TalkBack as a button that does something unspecified — the
 * exact failure SelectChip and SegmentedControl were consolidated to stop.
 *
 * `summary` is what the section says while it is CLOSED. A disclosure whose
 * closed state shows only its own title makes the owner open it to find out
 * whether it was worth opening; showing the current value there means the
 * common case never needs the tap.
 */
export function Disclosure({
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={summary ? `${title}: ${summary}` : title}
        accessibilityHint={open ? "Hides this section" : "Shows this section"}
        onPress={() => {
          haptics.tapped();
          setOpen((v) => !v);
        }}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: space.sm,
          minHeight: TAP_FLOOR,
          opacity: pressed ? 0.85 : 1,
        })}
      >
        <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={16} color={t.textMuted} />
        <View style={{ flex: 1 }}>
          <T variant="label" style={{ color: t.textSecondary }}>
            {title}
          </T>
          {summary && !open ? (
            <T variant="caption" numberOfLines={1} style={{ marginTop: 1 }}>
              {summary}
            </T>
          ) : null}
        </View>
      </Pressable>
      {open ? <View style={{ paddingBottom: space.xs }}>{children}</View> : null}
    </View>
  );
}

/** Goal-Gradient: how close a brand-new business is to its first insight. */
export function SetupProgress({ steps }: { steps: { label: string; done: boolean }[] }) {
  const t = useTheme();
  const styles = useStyles();
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return null;
  return (
    <View style={styles.progress}>
      <T variant="label" style={{ color: t.brandHeading, fontFamily: font.sansSemibold, fontSize: typeScale.bodySm }}>
        {done} of {steps.length} steps to your first insight
      </T>
      <View style={{ flexDirection: "row", gap: 6, marginTop: space.sm }}>
        {steps.map((s, i) => (
          <View
            key={s.label}
            style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: i < done ? t.brand[500] : t.brand[200] }}
          />
        ))}
      </View>
      <View style={{ marginTop: space.md, gap: 6 }}>
        {steps.map((s) => (
          <View key={s.label} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Ionicons name={s.done ? "checkmark-circle" : "ellipse-outline"} size={14} color={s.done ? t.brand[500] : t.textFaint} accessibilityElementsHidden importantForAccessibility="no" />
            <T style={{ fontSize: typeScale.label, color: s.done ? t.textFaint : t.textSecondary }}>{s.label}</T>
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * A short standing note attached to a form or panel — web's `Callout`.
 *
 * Distinct from `Alert`, which reports something that HAPPENED to a record
 * (a duplicate, a large expense) and carries a severity bar. A callout
 * explains the screen the owner is currently on.
 *
 * The warn tone deliberately uses `statusText.warning` rather than the amber
 * `accent` ramp: tokens.ts reserves accent for the recovery meter and primary
 * CTAs, and states that amber-as-warning is a different idea living in
 * `status`. Same rule as web.
 */
const calloutTones = (t: Palette) =>
  ({
    info: { surface: t.brandSurface, ink: t.brandText, glyph: "information-circle-outline" as const },
    warn: { surface: t.statusSurface.warning, ink: t.statusText.warning, glyph: "warning-outline" as const },
  }) as const;

export function Callout({
  tone = "info",
  children,
}: {
  tone?: keyof ReturnType<typeof calloutTones>;
  children: ReactNode;
}) {
  const t = useTheme();
  const spec = calloutTones(t)[tone];
  return (
    <View
      style={{
        flexDirection: "row",
        gap: space.sm,
        backgroundColor: spec.surface,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: spec.ink + "33",
        padding: space.md,
      }}
    >
      <Ionicons name={spec.glyph} size={16} color={spec.ink} style={{ marginTop: 1 }} accessibilityElementsHidden importantForAccessibility="no" />
      <T style={{ flex: 1, fontSize: typeScale.label, lineHeight: 19, color: spec.ink }}>{children}</T>
    </View>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  const t = useTheme();
  const styles = useStyles();
  return (
    // `assertive` rather than Field's `polite`: this is a form-level failure
    // rather than one box among several, so it should interrupt whatever a
    // screen reader is announcing instead of waiting its turn behind it.
    <View
      style={styles.errorNote}
      // `alert` only surfaces on an element the platform treats as one, and a
      // View is not one until `accessible` is set — RN maps it straight onto
      // `isAccessibilityElement`. Safe to set here, and only here among the
      // app's alert surfaces, because the note is a single line of text: there
      // is no button inside it for `accessible` to swallow. ConnectionNotice
      // and the camera's CaptureFailureNotice both carry a retry button, so
      // they deliberately stay non-accessible containers.
      accessible
      accessibilityLiveRegion="assertive"
      accessibilityRole="alert"
    >
      <T style={{ color: t.statusText.critical, fontSize: typeScale.bodySm }}>{children}</T>
    </View>
  );
}

/**
 * A screen's background and its safe area.
 *
 * `safeTop` is off by default because most screens sit under a navigation
 * header, which already clears the status bar — adding the inset there would
 * push everything down twice. A screen with `headerShown: false` has nothing
 * above it and must ask for the inset, or its first line renders underneath
 * the clock and the battery.
 */
export function Screen({
  children,
  style,
  safeTop = false,
}: {
  children: ReactNode;
  style?: ViewStyle;
  safeTop?: boolean;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        { flex: 1, backgroundColor: t.surfaceSunken },
        safeTop && { paddingTop: insets.top },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/**
 * The top of a screen: an optional eyebrow, a title, an optional line of
 * context, and room for one action.
 *
 * Every screen was building its own out of a `T variant="title"` and ad-hoc
 * margins, so no two had the same spacing above the first card. Sharing one
 * component is most of what makes a set of screens feel like one app rather
 * than several.
 *
 * The title carries the header role, which is what VoiceOver's rotor and
 * TalkBack's heading gesture navigate by. Declaring it once here is the reason
 * nearly every screen gets it without its author having to know about it — and
 * only the title does, because the eyebrow and the subtitle describe the title
 * rather than standing on their own, and a jump list is only useful while it
 * stays short.
 */
export function ScreenHeader({
  eyebrow,
  title,
  subtitle,
  action,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  // Keep the title and its action readable on compact phones and at larger
  // accessibility text sizes. A squeezed two-column header is especially
  // costly here because the action is usually the screen's only shortcut.
  const stacks = !!action && (width < 360 || fontScale >= 1.3);
  return (
    <View
      style={{
        flexDirection: stacks ? "column" : "row",
        alignItems: stacks ? "stretch" : "flex-start",
        gap: space.md,
        marginBottom: space.xl,
      }}
    >
      <View style={{ flex: 1 }}>
        {eyebrow ? (
          // textMuted, not textFaint: the eyebrow is read, and textFaint is below 4.5:1.
          <T variant="label" style={{ textTransform: "uppercase", letterSpacing: 0.8, color: t.textMuted, marginBottom: 2 }}>
            {eyebrow}
          </T>
        ) : null}
        <T
          accessibilityRole="header"
          variant="title"
          numberOfLines={2}
          // Same title as SubpageHeader, so top-level and sub screens share one header size.
          style={{ fontFamily: font.displayBold, fontSize: typeScale.subpageTitle, lineHeight: 29, letterSpacing: -0.4 }}
        >
          {title}
        </T>
        {subtitle ? (
          <T variant="caption" style={{ marginTop: space.xs }}>
            {subtitle}
          </T>
        ) : null}
      </View>
      {action ? <View style={stacks ? { alignSelf: "stretch" } : undefined}>{action}</View> : null}
    </View>
  );
}

/**
 * The one static `StyleSheet.create` in the app, now built per theme.
 *
 * WHY IT STAYS A STYLESHEET. Everything else in this codebase is an inline
 * style object evaluated in render, which is what makes a context-based theme
 * work without a structural rewrite. This block was the exception, and it
 * baked in `paper[100]`, `paper.DEFAULT` and `ink[900]` at module load — a
 * theme switch would have left the chip track, the card and the shadow in the
 * old palette forever.
 *
 * Making it a function of the palette fixes that. It is still created once per
 * MODE rather than once per render (the cache below), so the registered-style
 * optimisation survives: at most two sheets ever exist, and switching back to
 * a theme reuses the sheet it made the first time.
 */
const createStyles = (t: Palette) => ({
  text: textVariants(t),
  ...StyleSheet.create({
  button: {
    minHeight: TAP_FLOOR + 4,
    paddingVertical: space.md,
    paddingHorizontal: space.xl,
    borderRadius: radius.full,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: space.sm,
  },
  /*
   * A chip is a full-height target, not a small one with room around it.
   *
   * It was `TAP - 10` (34). The tempting fix was hitSlop, since a chip is
   * small on purpose — but every chip row in the app wraps with `gap: space.xs`
   * (4) between rows, so the vertical slop needed to reach the floor (7 a side)
   * would overlap the chip in the row above and below. Overlapping slop does
   * not enlarge a target, it makes which control you hit depend on stacking
   * order, and these rows are filters and category pickers where the wrong hit
   * silently changes what the owner is looking at. So the visual height moves
   * instead. Horizontal size was never the problem: `space.md` a side plus a
   * label clears the floor on the shortest label in the app ("Any").
   */
  chip: {
    minHeight: TAP_FLOOR,
    paddingHorizontal: space.md,
    borderRadius: radius.full,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentTrack: {
    flexDirection: "row",
    backgroundColor: t.surfaceMuted,
    borderRadius: radius.md,
    padding: 3,
  },
  /*
   * Segments were `TAP - 8` (36). hitSlop is not available to them at all:
   * they sit flush against each other inside the track, so any horizontal slop
   * overlaps the neighbouring segment, and the track's own 3-point padding is
   * all there is vertically.
   */
  segment: {
    flex: 1,
    minHeight: TAP_FLOOR,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  /*
   * A card is a sheet of paper, not a coloured box.
   *
   * The border used to be brand[100], which tinted every surface in the app
   * faintly green and read as decoration applied to everything equally. A
   * neutral hairline plus a very soft shadow does the actual job — separating
   * the sheet from the background — and lets colour mean something when it
   * does appear.
   *
   * The surface itself lives in cardSurface() so screen-level cards match.
   */
  card: {
    ...cardSurface(t),
    padding: space.xl,
  },
  alert: { flexDirection: "row", borderRadius: radius.md, overflow: "hidden" },
  alertBody: { flex: 1, padding: space.md },
  glyph: {
    width: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  badge: {
    alignSelf: "flex-start",
    borderRadius: radius.full,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
  },
  emptyIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: t.brandSurface,
    alignItems: "center",
    justifyContent: "center",
  },
  progress: {
    backgroundColor: t.brandSurface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: t.brandBorder,
    padding: space.lg,
    marginBottom: space.lg,
  },
  errorNote: {
    // Same critical token as the text, washed to a surface and a hairline —
    // the alpha-suffix technique Callout already uses below, rather than a
    // second, independent red scale living beside statusText.critical.
    backgroundColor: t.statusText.critical + "12",
    borderColor: t.statusText.critical + "40",
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.md,
  },
  }),
});

/**
 * The per-theme sheet, made once and kept.
 *
 * A plain `useMemo` would rebuild both sheets on every mount of every
 * component that asks. Two modes exist and neither ever changes, so a module
 * cache is the honest shape: the first `T` rendered in a theme pays for the
 * sheet and everything after it reuses the same registered styles.
 */
const styleCache = new Map<ThemeName, ReturnType<typeof createStyles>>();

function useStyles() {
  const t = useTheme();
  let sheet = styleCache.get(t.name);
  if (!sheet) {
    sheet = createStyles(t);
    styleCache.set(t.name, sheet);
  }
  return sheet;
}
