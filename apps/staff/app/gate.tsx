import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import GuardScreen from '../../../screens/GuardScreen';
import { useCartStore } from '../../../store/useCartStore';
import { getThemeColors, SPACING, TOUCH_TARGET, TYPOGRAPHY } from '../../../theme/tokens';
import { ROLE_TILES, useSessionLoaded, useStaff } from '../lib/staffSession';

/** The exit gate (the existing guard screen), with a way back home for people who have more than one job. */
export default function Gate() {
  const router = useRouter();
  const loaded = useSessionLoaded();
  const staff = useStaff();
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = getThemeColors(isDarkMode);

  if (loaded && !staff) return <Redirect href="/login" />;
  const hasHome = staff ? (ROLE_TILES[staff.role] || []).length > 1 : false;

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.pageBg }}>
      {hasHome ? (
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          style={[styles.back, { backgroundColor: COLORS.blockBg, borderBottomColor: COLORS.divider }]}
          accessibilityRole="button"
        >
          <Text style={{ color: COLORS.accent, fontSize: TYPOGRAPHY.bodySize, fontWeight: TYPOGRAPHY.weightMedium }}>
            ‹ Staff home
          </Text>
        </TouchableOpacity>
      ) : null}
      <GuardScreen />
    </View>
  );
}

const styles = StyleSheet.create({
  back: {
    minHeight: TOUCH_TARGET.min,
    justifyContent: 'center',
    paddingHorizontal: SPACING.page,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
