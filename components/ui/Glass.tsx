import React from 'react';
import { Platform, StyleProp, View, ViewStyle } from 'react-native';
import { useTheme } from './theme';

/**
 * A floating glass surface: top pills, the cart bar, tab bars.
 *
 * Web: a frosted approximation (blur + saturation, a bright top-left rim and a
 * soft inner glow) — browsers cannot draw Apple's Liquid Glass. Native iOS
 * will render Apple's Liquid Glass here (expo-glass-effect) so screens never
 * change; until then native falls back to a translucent fill.
 */
export function Glass({
  children,
  radius = 22,
  style,
}: {
  children?: React.ReactNode;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { c, dark } = useTheme();
  const web: ViewStyle =
    Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(18px) saturate(190%)',
          WebkitBackdropFilter: 'blur(18px) saturate(190%)',
          boxShadow: [
            `inset 1.5px 1.5px 0 ${c.glassHighlight}`,
            `inset -1px -1px 0 ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.35)'}`,
            `inset 0 0 16px ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.45)'}`,
            `0 10px 30px ${c.shadow}`,
          ].join(', '),
        } as unknown as ViewStyle)
      : { shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 6 };
  return (
    <View
      style={[
        { backgroundColor: c.glassFill, borderRadius: radius, borderWidth: 1, borderColor: c.glassBorder, overflow: 'hidden' },
        web,
        style,
      ]}
    >
      {children}
    </View>
  );
}
