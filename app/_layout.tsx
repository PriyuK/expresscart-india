import React, { useMemo, useEffect } from 'react';
import { View, Text, StyleSheet, Platform, TouchableOpacity, useColorScheme } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ArrowLeft, Home, AlertTriangle } from 'lucide-react-native';
import { useCartStore } from '../store/useCartStore';
import { DARK, LIGHT } from '../theme/ec';
import {
  ThemeColors,
  getThemeColors,
  FONTS,
  TYPOGRAPHY,
  ICON,
  SPACING,
  RADIUS,
  TOUCH_TARGET,
} from '../theme/tokens';

export function ErrorBoundary({
  error,
  retry,
}: {
  error: Error;
  retry: () => void;
}) {
  let darkPref = false;
  try {
    darkPref = Boolean(useCartStore.getState().isDarkMode);
  } catch {
    darkPref = false;
  }

  const COLORS = getThemeColors(darkPref);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);
  const safeMessage =
    typeof error?.message === 'string' && error.message.trim()
      ? error.message.trim().slice(0, 180)
      : 'Unexpected application error';

  return (
    <View style={styles.outerBackdrop}>
      <StatusBar style={darkPref ? 'light' : 'dark'} />
      <View style={[styles.appFrame, styles.errorContainer]}>
        <View style={styles.errorHero}>
          <View style={styles.errorIconCircle}>
            <AlertTriangle
              size={28}
              color={COLORS.danger}
              strokeWidth={ICON.strokeWidth}
            />
          </View>
          <Text style={styles.errorTitle}>Something went wrong</Text>
          <Text style={styles.errorBody}>
            ExpressCart hit an unexpected hiccup. Your cart and receipts are safely saved.
          </Text>
        </View>

        <View style={styles.errorDetailBox}>
          <Text style={styles.errorDetailText}>{safeMessage}</Text>
        </View>

        <View style={styles.errorActions}>
          <TouchableOpacity
            style={styles.errorPrimaryBtn}
            onPress={retry}
            activeOpacity={0.88}
          >
            <Text style={styles.errorPrimaryBtnLabel}>Try again</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.errorSecondaryBtn}
            activeOpacity={0.85}
            onPress={() => {
              if (Platform.OS === 'web' && typeof window !== 'undefined') {
                window.location.href = '/';
              } else {
                retry();
              }
            }}
          >
            <Text style={styles.errorSecondaryBtnLabel}>Go to Home</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

export default function RootLayout() {
  const router = useRouter();
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);
  const userRole = useCartStore((s) => s.userProfile?.role);
  const systemScheme = useColorScheme();
  const palette = isDarkMode ? DARK : LIGHT;

  // "Automatic" appearance follows the phone's light/dark setting.
  useEffect(() => {
    useCartStore.getState().syncSystemTheme(systemScheme === 'dark');
  }, [systemScheme]);

  // Browser chrome (address bar, overscroll) matches the page.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    document.documentElement.style.backgroundColor = palette.bg;
    document.body.style.backgroundColor = palette.bg;
    document.documentElement.style.colorScheme = isDarkMode ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', palette.bg);
  }, [isDarkMode, palette.bg]);

  // Staff sign in to the ExpressCart Staff app now; a staff sign-in left over
  // in the shopper app from before the split is signed out here.
  useEffect(() => {
    if (userRole === 'STORE_STAFF') useCartStore.getState().logoutUser();
  }, [userRole]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const desired =
      'width=device-width, initial-scale=1, maximum-scale=1, shrink-to-fit=no, viewport-fit=cover';
    let meta = document.querySelector('meta[name="viewport"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'viewport');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', desired);
  }, []);

  return (
    <View style={styles.outerBackdrop}>
      <StatusBar style={isDarkMode ? 'light' : 'dark'} />
      <View style={styles.appFrame}>
        <Stack
          screenOptions={{
            headerStyle: {
              backgroundColor: COLORS.background,
            },
            headerTintColor: COLORS.textPrimary,
            headerTitleStyle: {
              fontFamily: FONTS.sans,
              fontWeight: TYPOGRAPHY.weightSemibold,
              fontSize: TYPOGRAPHY.bodySize,
              color: COLORS.textPrimary,
            },
            headerShadowVisible: false,
            contentStyle: { backgroundColor: COLORS.background },
            headerLeft: ({ canGoBack }) => (
              <TouchableOpacity
                onPress={() => {
                  if (canGoBack || router.canGoBack()) {
                    router.back();
                  } else {
                    router.replace('/');
                  }
                }}
                style={styles.headerNavBtn}
                activeOpacity={0.7}
                accessibilityLabel="Go back"
              >
                <ArrowLeft
                  size={ICON.size}
                  color={COLORS.textPrimary}
                  strokeWidth={ICON.strokeWidth}
                />
              </TouchableOpacity>
            ),
            headerRight: () => (
              <TouchableOpacity
                onPress={() => router.replace('/')}
                style={styles.headerNavBtn}
                activeOpacity={0.7}
                accessibilityLabel="Home"
              >
                <Home
                  size={ICON.size}
                  color={COLORS.textPrimary}
                  strokeWidth={ICON.strokeWidth}
                />
              </TouchableOpacity>
            ),
          }}
        >
          <Stack.Screen
            name="index"
            options={{
              title: 'ExpressCart',
              headerShown: false,
            }}
          />
          <Stack.Screen
            name="auth"
            options={{
              title: 'Account',
              headerShown: false,
            }}
          />
          <Stack.Screen
            name="shop"
            options={{
              title: 'Scan items',
              headerShown: false,
              headerBackTitle: 'Home',
            }}
          />
          <Stack.Screen
            name="checkout"
            options={{
              title: 'Checkout',
              headerShown: false,
            }}
          />
          <Stack.Screen
            name="orders"
            options={{
              title: 'Passes & receipts',
              headerShown: false,
            }}
          />
          <Stack.Screen name="guard" options={{ headerShown: false }} />
          <Stack.Screen
            name="legal"
            options={{
              title: 'Terms & privacy',
              headerShown: false,
            }}
          />
          <Stack.Screen
            name="+not-found"
            options={{
              title: 'Page not found',
              headerShown: false,
            }}
          />
        </Stack>
      </View>
    </View>
  );
}

const createStyles = (COLORS: ThemeColors) =>
  StyleSheet.create({
    outerBackdrop: {
      flex: 1,
      backgroundColor: COLORS === getThemeColors(true) ? DARK.bg : LIGHT.bg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    appFrame: {
      flex: 1,
      width: '100%',
      maxWidth: 480,
      backgroundColor: COLORS === getThemeColors(true) ? DARK.bg : LIGHT.bg,
      overflow: 'hidden',
      ...(Platform.OS === 'web'
        ? {
            borderLeftWidth: 1,
            borderRightWidth: 1,
            borderColor: COLORS === getThemeColors(true) ? DARK.border : LIGHT.border,
          }
        : {}),
    },
    headerNavBtn: {
      width: 40,
      height: 40,
      alignItems: 'center',
      justifyContent: 'center',
      marginHorizontal: SPACING.xs,
    },
    errorContainer: {
      justifyContent: 'center',
      paddingHorizontal: SPACING.page,
      paddingVertical: SPACING.xl,
    },
    errorHero: {
      alignItems: 'flex-start',
      marginBottom: SPACING.section,
      gap: SPACING.sm,
    },
    errorIconCircle: {
      width: 52,
      height: 52,
      borderRadius: RADIUS.full,
      backgroundColor: COLORS.dangerBg,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: SPACING.xs,
    },
    errorTitle: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.titleSize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.textPrimary,
      letterSpacing: -0.3,
    },
    errorBody: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.textSecondary,
      lineHeight: TYPOGRAPHY.bodyLineHeight,
    },
    errorDetailBox: {
      backgroundColor: COLORS.surface,
      borderRadius: RADIUS.card,
      padding: SPACING.page,
      marginBottom: SPACING.section,
    },
    errorDetailText: {
      fontFamily: FONTS.mono,
      fontSize: TYPOGRAPHY.captionSize,
      color: COLORS.danger,
      lineHeight: TYPOGRAPHY.captionLineHeight,
    },
    errorActions: {
      gap: SPACING.md,
    },
    errorPrimaryBtn: {
      height: TOUCH_TARGET.primaryButtonHeight,
      backgroundColor: COLORS.accent,
      borderRadius: RADIUS.button,
      alignItems: 'center',
      justifyContent: 'center',
      width: '100%',
    },
    errorPrimaryBtnLabel: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.white,
    },
    errorSecondaryBtn: {
      height: TOUCH_TARGET.primaryButtonHeight,
      backgroundColor: COLORS.tagBg,
      borderRadius: RADIUS.button,
      alignItems: 'center',
      justifyContent: 'center',
      width: '100%',
    },
    errorSecondaryBtnLabel: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.accent,
    },
  });
