import React from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCartStore } from '../../../store/useCartStore';
import { getThemeColors } from '../../../theme/tokens';

/** ExpressCart Staff: sign-in, then a home screen for the person's role. */
export default function StaffLayout() {
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = getThemeColors(isDarkMode);
  return (
    <>
      <StatusBar style={isDarkMode ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: COLORS.blockBg },
          headerTintColor: COLORS.textPrimary,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: COLORS.pageBg },
        }}
      >
        <Stack.Screen name="index" options={{ title: 'ExpressCart Staff', headerShown: false }} />
        <Stack.Screen name="login" options={{ title: 'Staff sign in', headerShown: false }} />
        <Stack.Screen name="gate" options={{ title: 'Exit gate', headerShown: false }} />
        <Stack.Screen name="lookup" options={{ title: 'Item lookup' }} />
        <Stack.Screen name="tasks" options={{ title: 'Floor tasks' }} />
      </Stack>
    </>
  );
}
