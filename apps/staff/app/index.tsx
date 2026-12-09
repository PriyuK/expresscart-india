import React, { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { useCartStore } from '../../../store/useCartStore';
import { getThemeColors, RADIUS, SPACING, ThemeColors, TOUCH_TARGET, TYPOGRAPHY } from '../../../theme/tokens';
import { HomeTile, ROLE_LABEL, ROLE_TILES, useSessionLoaded, useStaff } from '../lib/staffSession';
import { downloadSales, yesterdayInIndia } from '../lib/salesDownload';

const TILE_TEXT: Record<HomeTile, { title: string; body: string }> = {
  gate: { title: 'Exit gate', body: 'Scan exit passes, check items, approve or send to the counter.' },
  tasks: { title: 'Floor tasks', body: 'Help requests, restocking and shelf-tag fixes for this store.' },
  lookup: { title: 'Item lookup', body: 'Scan or type a barcode: price, offer, aisle and stock at this store.' },
  sales: { title: "Yesterday's sales", body: 'Download the Excel file for the POS: sales lines, orders and GST.' },
};

/** Staff home: what this person's role works on. */
export default function StaffHome() {
  const router = useRouter();
  const loaded = useSessionLoaded();
  const staff = useStaff();
  const { isDarkMode, logoutUser } = useCartStore();
  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);
  const [salesState, setSalesState] = useState<{ busy: boolean; message: string; error: boolean }>({
    busy: false,
    message: '',
    error: false,
  });

  if (!loaded) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator color={COLORS.accent} />
      </View>
    );
  }
  if (!staff) return <Redirect href="/login" />;

  const tiles = ROLE_TILES[staff.role] || ['gate'];

  const open = async (tile: HomeTile) => {
    if (tile === 'gate') return router.push('/gate');
    if (tile === 'lookup') return router.push('/lookup');
    if (tile === 'tasks') return router.push('/tasks');
    const day = yesterdayInIndia();
    setSalesState({ busy: true, message: '', error: false });
    const r = await downloadSales(day);
    setSalesState(
      r.ok
        ? { busy: false, message: `Downloaded sales for ${day}.`, error: false }
        : { busy: false, message: r.error, error: true }
    );
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.hello}>Hello, {staff.name || staff.employeeId}</Text>
          <Text style={styles.meta}>
            {ROLE_LABEL[staff.role]} · {staff.branchName || 'No store linked'}
          </Text>
        </View>
        <TouchableOpacity
          onPress={() => {
            logoutUser();
            router.replace('/login');
          }}
          style={styles.signOut}
          accessibilityRole="button"
        >
          <Text style={styles.signOutText}>Sign out</Text>
        </TouchableOpacity>
      </View>

      {tiles.map((tile) => (
        <TouchableOpacity
          key={tile}
          style={styles.tile}
          onPress={() => open(tile)}
          disabled={tile === 'sales' && salesState.busy}
          activeOpacity={0.88}
          accessibilityRole="button"
        >
          <Text style={styles.tileTitle}>{TILE_TEXT[tile].title}</Text>
          <Text style={styles.tileBody}>{TILE_TEXT[tile].body}</Text>
          {tile === 'sales' && salesState.busy ? <ActivityIndicator style={{ marginTop: SPACING.sm }} color={COLORS.accent} /> : null}
          {tile === 'sales' && salesState.message ? (
            <Text style={[styles.tileBody, { color: salesState.error ? COLORS.danger : COLORS.accent, marginTop: SPACING.sm }]}>
              {salesState.message}
            </Text>
          ) : null}
        </TouchableOpacity>
      ))}

      {tiles.includes('sales') ? (
        <Text style={styles.note}>The full manager dashboard (sales, staff, products, settings) is coming next.</Text>
      ) : null}
    </ScrollView>
  );
}

const createStyles = (C: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: C.pageBg },
    center: { alignItems: 'center', justifyContent: 'center' },
    content: { padding: SPACING.page, gap: SPACING.blockGap, width: '100%', maxWidth: 720, alignSelf: 'center' },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: C.blockBg,
      borderRadius: RADIUS.block,
      padding: SPACING.page,
      gap: SPACING.md,
    },
    hello: { fontSize: TYPOGRAPHY.titleSize, fontWeight: TYPOGRAPHY.weightSemibold, color: C.textPrimary },
    meta: { fontSize: TYPOGRAPHY.bodySize, color: C.textSecondary, marginTop: SPACING.xs },
    signOut: { minHeight: TOUCH_TARGET.min, justifyContent: 'center', paddingHorizontal: SPACING.md },
    signOutText: { color: C.danger, fontSize: TYPOGRAPHY.bodySize, fontWeight: TYPOGRAPHY.weightMedium },
    tile: { backgroundColor: C.blockBg, borderRadius: RADIUS.block, padding: SPACING.blockPadV, minHeight: 96 },
    tileTitle: { fontSize: TYPOGRAPHY.sectionHeadingSize, fontWeight: TYPOGRAPHY.weightSemibold, color: C.textPrimary },
    tileBody: { fontSize: TYPOGRAPHY.bodySize, lineHeight: TYPOGRAPHY.bodyLineHeight, color: C.textSecondary, marginTop: SPACING.xs },
    note: { fontSize: TYPOGRAPHY.captionSize, color: C.textSecondary, textAlign: 'center', marginTop: SPACING.sm },
  });
