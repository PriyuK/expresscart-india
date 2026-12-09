/**
 * Shared building blocks for the redesigned shopper (and later staff) screens.
 * Screens should be put together from these rather than styling raw Views,
 * so the look stays consistent in light and dark mode.
 */
import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleProp,
  StyleSheet,
  Text as RNText,
  TextInput,
  TextProps,
  View,
  ViewStyle,
} from 'react-native';
import { ChevronLeft, X } from 'lucide-react-native';
import { FONT, MAX_WIDTH, RADII, SPACE, TOUCH, TYPE, TypeVariant } from '../../theme/ec';
import { useTheme } from './theme';
import { Glass } from './Glass';

export { useTheme } from './theme';
export { Glass } from './Glass';
export { PackThumb } from './PackThumb';

type Tone = 'default' | 'muted' | 'green' | 'danger' | 'amber' | 'onGreen' | 'tag';

/** Text in the type scale. */
export function Text({
  variant = 'body',
  tone = 'default',
  style,
  ...rest
}: TextProps & { variant?: TypeVariant; tone?: Tone }) {
  const { c } = useTheme();
  const color = {
    default: c.text,
    muted: c.textMuted,
    green: c.greenText,
    danger: c.danger,
    amber: c.amber,
    onGreen: c.onGreen,
    tag: c.tagText,
  }[tone];
  return <RNText {...rest} style={[{ fontFamily: FONT, color }, TYPE[variant], style]} />;
}

type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger';

/** A full-width (by default) button. Primary is the one green action on a screen. */
export function Button({
  label,
  onPress,
  kind = 'primary',
  size = 'lg',
  icon,
  disabled,
  loading,
  style,
  accessibilityLabel,
}: {
  label: string;
  onPress?: () => void;
  kind?: ButtonKind;
  size?: 'lg' | 'md' | 'sm';
  icon?: React.ReactNode;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const { c } = useTheme();
  const height = { lg: 56, md: 48, sm: 38 }[size];
  const bg = { primary: c.green, secondary: c.surface, ghost: 'transparent', danger: c.dangerSoft }[kind];
  const fg = { primary: c.onGreen, secondary: c.text, ghost: c.greenText, danger: c.danger }[kind];
  const off = disabled || loading;
  return (
    <Pressable
      onPress={off ? undefined : onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || label}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      style={({ pressed }) => [
        {
          height,
          borderRadius: size === 'sm' ? RADII.sm + 2 : RADII.md + 2,
          backgroundColor: bg,
          paddingHorizontal: size === 'sm' ? SPACE.md : SPACE.xl,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: SPACE.sm,
          opacity: off ? 0.45 : 1,
          transform: [{ scale: pressed && !off ? 0.98 : 1 }],
        },
        style,
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : icon}
      {!loading || !icon ? (
        <RNText
          style={[
            { fontFamily: FONT, color: fg, fontWeight: '800' },
            size === 'lg' ? { fontSize: 17 } : size === 'md' ? { fontSize: 15 } : { fontSize: 13 },
          ]}
          numberOfLines={1}
        >
          {label}
        </RNText>
      ) : null}
    </Pressable>
  );
}

/** A round icon-only button (44 px target). Glass when it floats over content. */
export function IconButton({
  icon,
  onPress,
  label,
  glass,
  style,
}: {
  icon: React.ReactNode;
  onPress?: () => void;
  label: string;
  glass?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { c } = useTheme();
  const inner = (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: glass ? 'transparent' : c.surface }}
    >
      {icon}
    </Pressable>
  );
  return glass ? (
    <Glass radius={TOUCH / 2} style={style}>
      {inner}
    </Glass>
  ) : (
    <View style={style}>{inner}</View>
  );
}

/** A quiet card on the page: border in light mode, raised fill in dark. */
export function Card({
  children,
  style,
  onPress,
  tone = 'plain',
  accessibilityLabel,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  tone?: 'plain' | 'surface' | 'green' | 'amber' | 'danger';
  accessibilityLabel?: string;
}) {
  const { c, dark } = useTheme();
  const bg = { plain: dark ? c.card : c.card, surface: c.surface, green: c.greenSoft, amber: c.amberSoft, danger: c.dangerSoft }[tone];
  const base: ViewStyle = {
    backgroundColor: bg,
    borderRadius: RADII.lg,
    padding: SPACE.lg,
    borderWidth: tone === 'plain' ? 1 : 0,
    borderColor: c.border,
  };
  if (!onPress) return <View style={[base, style]}>{children}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [base, { opacity: pressed ? 0.85 : 1 }, style]}
    >
      {children}
    </Pressable>
  );
}

/** A small yellow offer tag, or a green / muted status tag. */
export function Tag({ label, tone = 'offer', style }: { label: string; tone?: 'offer' | 'green' | 'muted' | 'danger'; style?: StyleProp<ViewStyle> }) {
  const { c } = useTheme();
  const bg = { offer: c.tagBg, green: c.greenSoft, muted: c.surface, danger: c.dangerSoft }[tone];
  const fg = { offer: c.tagText, green: c.greenText, muted: c.textMuted, danger: c.danger }[tone];
  return (
    <View style={[{ alignSelf: 'flex-start', backgroundColor: bg, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 }, style]}>
      <RNText style={{ fontFamily: FONT, color: fg, fontSize: 11, lineHeight: 15, fontWeight: '800' }} numberOfLines={1}>
        {label}
      </RNText>
    </View>
  );
}

/** − n + quantity control on a green pill. */
export function Stepper({
  value,
  onMinus,
  onPlus,
  minusLabel = 'One less',
  plusLabel = 'One more',
}: {
  value: number;
  onMinus: () => void;
  onPlus: () => void;
  minusLabel?: string;
  plusLabel?: string;
}) {
  const { c } = useTheme();
  const btn = (label: string, glyph: string, onPress: () => void) => (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
      <RNText style={{ fontFamily: FONT, color: c.onGreen, fontSize: 19, fontWeight: '800', lineHeight: 22 }}>{glyph}</RNText>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', height: 36, borderRadius: 12, backgroundColor: c.green }}>
      {btn(minusLabel, '−', onMinus)}
      <RNText style={{ fontFamily: FONT, color: c.onGreen, fontSize: 15, fontWeight: '800', minWidth: 18, textAlign: 'center' }}>{value}</RNText>
      {btn(plusLabel, '+', onPlus)}
    </View>
  );
}

/** A tappable row in a list or sheet: icon, title, optional detail, trailing element. */
export function Row({
  icon,
  title,
  detail,
  trailing,
  onPress,
  danger,
  divider,
}: {
  icon?: React.ReactNode;
  title: string;
  detail?: string;
  trailing?: React.ReactNode;
  onPress?: () => void;
  danger?: boolean;
  divider?: boolean;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => ({
        minHeight: 56,
        flexDirection: 'row',
        alignItems: 'center',
        gap: SPACE.md,
        paddingVertical: SPACE.sm,
        borderTopWidth: divider ? StyleSheet.hairlineWidth * 2 : 0,
        borderTopColor: c.border,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      {icon ? <View style={{ width: 24, alignItems: 'center' }}>{icon}</View> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text variant="bodyStrong" tone={danger ? 'danger' : 'default'} numberOfLines={1}>
          {title}
        </Text>
        {detail ? (
          <Text variant="caption" tone="muted" numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
      {trailing}
    </Pressable>
  );
}

/** Segmented choice, e.g. Automatic / Light / Dark. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', backgroundColor: c.surface, borderRadius: 14, padding: 4, gap: 4 }} accessibilityRole="radiogroup">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            style={{ flex: 1, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.card : 'transparent', ...(on ? shadow(c.shadow, 4) : {}) }}
          >
            <RNText style={{ fontFamily: FONT, color: on ? c.text : c.textMuted, fontSize: 13, fontWeight: '800' }}>{o.label}</RNText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A bottom sheet over a dimmed page. Content scrolls if it is tall. */
export function Sheet({
  visible,
  onClose,
  title,
  subtitle,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: c.overlay, justifyContent: 'flex-end', alignItems: 'center' }}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <View
          style={{
            width: '100%',
            maxWidth: MAX_WIDTH,
            maxHeight: '88%',
            backgroundColor: c.bg,
            borderTopLeftRadius: RADII.xl,
            borderTopRightRadius: RADII.xl,
            paddingTop: SPACE.sm,
            ...shadow(c.shadow, 24),
          }}
        >
          <View style={{ alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: c.border }} />
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: SPACE.xl, paddingTop: SPACE.md, gap: SPACE.md }}>
            <View style={{ flex: 1 }}>
              <Text variant="title">{title}</Text>
              {subtitle ? (
                <Text variant="body" tone="muted" style={{ marginTop: 2 }}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
            <IconButton icon={<X size={20} color={c.text} />} label="Close" onPress={onClose} />
          </View>
          <ScrollView contentContainerStyle={{ padding: SPACE.xl, paddingTop: SPACE.lg, gap: SPACE.md }} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** Section heading with an optional link on the right. */
export function SectionHeader({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
      <Text variant="heading">{title}</Text>
      {action ? (
        <Pressable onPress={onAction} accessibilityRole="button" hitSlop={10}>
          <Text variant="label" tone="green">
            {action}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Drop shadow that works on web, iOS and Android. */
export function shadow(color: string, blur: number): ViewStyle {
  return Platform.select<ViewStyle>({
    web: { boxShadow: `0 ${Math.round(blur / 3)}px ${blur}px ${color}` } as ViewStyle,
    default: { shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: blur / 2, shadowOffset: { width: 0, height: blur / 4 }, elevation: Math.round(blur / 4) },
  })!;
}

/** The top of a full page: a round back button and the page title. */
export function ScreenHeader({
  title,
  subtitle,
  onBack,
  right,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  right?: React.ReactNode;
}) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.md, marginBottom: SPACE.xl }}>
      {onBack ? (
        <Pressable
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={({ pressed }) => ({
            width: TOUCH,
            height: TOUCH,
            borderRadius: TOUCH / 2,
            backgroundColor: c.surface,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <ChevronLeft size={22} color={c.text} strokeWidth={2.2} />
        </Pressable>
      ) : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <RNText accessibilityRole="header" style={[{ fontFamily: FONT, color: c.text }, TYPE.title]} numberOfLines={1}>
          {title}
        </RNText>
        {subtitle ? (
          <RNText style={[{ fontFamily: FONT, color: c.textMuted }, TYPE.caption]} numberOfLines={1}>
            {subtitle}
          </RNText>
        ) : null}
      </View>
      {right}
    </View>
  );
}

/** A labelled text box. Large and calm, with a visible focus ring. */
export function Field({
  label,
  prefix,
  big,
  style,
  ...input
}: React.ComponentProps<typeof TextInput> & { label?: string; prefix?: string; big?: boolean }) {
  const { c } = useTheme();
  const [focused, setFocused] = React.useState(false);
  return (
    <View style={{ gap: 6 }}>
      {label ? <RNText style={[{ fontFamily: FONT, color: c.textMuted }, TYPE.label]}>{label}</RNText> : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: big ? 64 : 54,
          borderRadius: RADII.md,
          backgroundColor: c.surface,
          borderWidth: 1.5,
          borderColor: focused ? c.green : 'transparent',
          paddingHorizontal: SPACE.lg,
          gap: SPACE.sm,
          opacity: input.editable === false ? 0.6 : 1,
        }}
      >
        {prefix ? <RNText style={[{ fontFamily: FONT, color: c.textMuted }, TYPE.bodyStrong]}>{prefix}</RNText> : null}
        <TextInput
          placeholderTextColor={c.textMuted}
          {...input}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={[
            {
              flex: 1,
              fontFamily: FONT,
              color: c.text,
              fontSize: big ? 26 : 17,
              fontWeight: big ? '800' : '600',
              letterSpacing: big ? 8 : 0,
              paddingVertical: SPACE.md,
              ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null),
            },
            style,
          ]}
        />
      </View>
    </View>
  );
}
