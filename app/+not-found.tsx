import React, { useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Compass } from 'lucide-react-native';
import { useCartStore } from '../store/useCartStore';
import {
  ThemeColors,
  getThemeColors,
  FONTS,
  TYPOGRAPHY,
  SPACING,
  RADIUS,
  ICON,
  TOUCH_TARGET,
} from '../theme/tokens';

export default function NotFoundScreen() {
  const router = useRouter();
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.heroBlock}>
        <View style={styles.iconCircle}>
          <Compass
            size={28}
            color={COLORS.accent}
            strokeWidth={ICON.strokeWidth}
          />
        </View>
        <View style={styles.tag}>
          <Text style={styles.tagText}>404 · Not found</Text>
        </View>
        <Text style={styles.pageTitle}>Page not found</Text>
        <Text style={styles.pageBody}>
          The page you opened doesn&apos;t exist or may have moved. Head back home or jump straight into scanning.
        </Text>
      </View>

      <View style={styles.actionsBlock}>
        <TouchableOpacity
          style={styles.primaryButton}
          onPress={() => router.replace('/')}
          activeOpacity={0.88}
        >
          <Text style={styles.primaryButtonLabel}>Go to Home</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.secondaryButton}
          onPress={() => router.replace('/shop')}
          activeOpacity={0.85}
        >
          <Text style={styles.secondaryButtonLabel}>Scan items</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.textLink}
          onPress={() => router.push('/legal?tab=contact')}
          activeOpacity={0.75}
        >
          <Text style={styles.textLinkLabel}>Terms, Privacy &amp; Support</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const createStyles = (COLORS: ThemeColors) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: COLORS.background,
    },
    scrollContent: {
      flexGrow: 1,
      justifyContent: 'center',
      paddingHorizontal: SPACING.page,
      paddingVertical: SPACING.xl,
    },
    heroBlock: {
      alignItems: 'flex-start',
      marginBottom: SPACING.section,
      gap: SPACING.sm,
    },
    iconCircle: {
      width: 52,
      height: 52,
      borderRadius: RADIUS.full,
      backgroundColor: COLORS.tagBg,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: SPACING.xs,
    },
    tag: {
      backgroundColor: COLORS.tagBg,
      paddingHorizontal: SPACING.sm,
      paddingVertical: SPACING.xs,
      borderRadius: RADIUS.card,
    },
    tagText: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.captionSize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.tagText,
    },
    pageTitle: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.titleSize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.textPrimary,
      letterSpacing: -0.3,
    },
    pageBody: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.textSecondary,
      lineHeight: TYPOGRAPHY.bodyLineHeight,
    },
    actionsBlock: {
      gap: SPACING.md,
    },
    primaryButton: {
      height: TOUCH_TARGET.primaryButtonHeight,
      backgroundColor: COLORS.accent,
      borderRadius: RADIUS.button,
      alignItems: 'center',
      justifyContent: 'center',
      width: '100%',
    },
    primaryButtonLabel: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.white,
    },
    secondaryButton: {
      height: TOUCH_TARGET.primaryButtonHeight,
      backgroundColor: COLORS.tagBg,
      borderRadius: RADIUS.button,
      alignItems: 'center',
      justifyContent: 'center',
      width: '100%',
    },
    secondaryButtonLabel: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.accent,
    },
    textLink: {
      minHeight: TOUCH_TARGET.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    textLinkLabel: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.accent,
    },
  });
