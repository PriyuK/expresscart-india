import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Redirect } from 'expo-router';
import { useCartStore } from '../../../store/useCartStore';
import { callBackendApiWithResult } from '../../../utils/apiClient';
import { getThemeColors, RADIUS, SPACING, ThemeColors, TOUCH_TARGET, TYPOGRAPHY } from '../../../theme/tokens';
import { useSessionLoaded, useStaff } from '../lib/staffSession';

interface Task {
  id: string;
  type: 'RESTOCK' | 'PRICE_TAG' | 'CUSTOMER_HELP' | 'SPILL' | 'OTHER';
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  doneAt: string | null;
  assignedTo: { employeeId: string; name: string } | null;
  product: { barcode: string; name: string; aisle: string; stockQty: number | null; reorderLevel: number | null } | null;
}

const TYPE_LABEL: Record<Task['type'], string> = {
  CUSTOMER_HELP: 'Shopper needs help',
  RESTOCK: 'Restock',
  PRICE_TAG: 'Fix shelf tag',
  SPILL: 'Spill / clean-up',
  OTHER: 'Task',
};

const REFRESH_MS = 30_000;

function ago(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return `${h} h ${min % 60} min ago`;
}

/** Floor staff: the store's open tasks, most urgent first. */
export default function FloorTasks() {
  const loaded = useSessionLoaded();
  const staff = useStaff();
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  const [tasks, setTasks] = useState<Task[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  // True once the list has loaded at least once: an empty list only means 'nothing to do' after a real answer
  const [hasData, setHasData] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});

  const isManager = staff?.role === 'BRANCH_MANAGER' || staff?.role === 'ORG_ADMIN';
  const canWork = isManager || staff?.role === 'FLOOR_STAFF';

  const load = useCallback(async () => {
    const r = await callBackendApiWithResult<{ ok: boolean; enabled?: boolean; tasks?: Task[]; error?: string }>(
      '/api/floor-tasks',
      { method: 'GET' }
    );
    setLoading(false);
    if (r.ok && r.data?.ok) {
      setTasks(r.data.tasks || []);
      setEnabled(r.data.enabled !== false);
      setHasData(true);
      setError('');
    } else {
      setError(r.data?.error || r.error || 'Could not load tasks.');
    }
  }, []);

  useEffect(() => {
    if (!staff) return;
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [staff?.employeeId, load]);

  if (loaded && !staff) return <Redirect href="/login" />;

  const act = async (task: Task, action: 'claim' | 'done' | 'cancel') => {
    setBusyId(task.id);
    const restockQty = task.type === 'RESTOCK' && action === 'done' ? Number(qty[task.id] || 0) : undefined;
    const r = await callBackendApiWithResult<{ ok: boolean; task?: Task; error?: string }>('/api/floor-tasks', {
      method: 'POST',
      body: { action, taskId: task.id, restockQty },
    });
    setBusyId(null);
    if (!(r.ok && r.data?.ok)) setError(r.data?.error || r.error || 'That did not work. Try again.');
    await load();
  };

  const open = tasks.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS');
  const help = open.filter((t) => t.type === 'CUSTOMER_HELP');
  const rest = open.filter((t) => t.type !== 'CUSTOMER_HELP');
  const done = tasks.filter((t) => t.status === 'DONE');

  const renderTask = (t: Task) => {
    const mine = t.assignedTo?.employeeId === staff?.employeeId;
    const busy = busyId === t.id;
    return (
      <View key={t.id} style={[styles.card, t.type === 'CUSTOMER_HELP' && styles.urgent]}>
        <Text style={styles.type}>{TYPE_LABEL[t.type]}</Text>
        {t.product ? (
          <Text style={styles.title}>
            {t.product.name}
            {t.product.aisle ? ` · ${t.product.aisle}` : ''}
          </Text>
        ) : null}
        {t.product && t.type === 'RESTOCK' ? (
          <Text style={styles.body}>
            {t.product.stockQty ?? 0} left{t.product.reorderLevel !== null ? ` (reorder at ${t.product.reorderLevel})` : ''}
          </Text>
        ) : null}
        {t.note ? <Text style={styles.body}>{t.note}</Text> : null}
        <Text style={styles.meta}>
          {ago(t.createdAt)}
          {t.createdBy && t.createdBy !== 'low-stock' ? ` · from ${t.createdBy}` : ''}
          {t.assignedTo ? ` · ${mine ? 'you are on it' : `${t.assignedTo.name || t.assignedTo.employeeId} is on it`}` : ''}
        </Text>

        {canWork ? (
          <View style={styles.actions}>
            {t.status === 'OPEN' ? (
              <Btn styles={styles} label="I'm on it" onPress={() => act(t, 'claim')} disabled={busy} />
            ) : null}
            {t.type === 'RESTOCK' ? (
              <TextInput
                style={styles.qty}
                value={qty[t.id] || ''}
                onChangeText={(v) => setQty((q) => ({ ...q, [t.id]: v.replace(/\D/g, '').slice(0, 5) }))}
                placeholder="Units added"
                placeholderTextColor={COLORS.textSecondary}
                keyboardType="number-pad"
                accessibilityLabel="Units put on the shelf"
              />
            ) : null}
            <Btn styles={styles} label="Done" primary onPress={() => act(t, 'done')} disabled={busy} />
            {isManager ? <Btn styles={styles} label="Cancel" onPress={() => act(t, 'cancel')} disabled={busy} /> : null}
            {busy ? <ActivityIndicator color={COLORS.accent} /> : null}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={false} onRefresh={load} />}
    >
      {loading ? <ActivityIndicator color={COLORS.accent} /> : null}
      {error ? (
        <Text style={styles.error}>
          {hasData ? `Could not refresh: ${error}` : `Could not load tasks: ${error}`}
        </Text>
      ) : null}
      {!enabled ? <Text style={styles.body}>Floor tasks are switched off for this store.</Text> : null}

      {enabled && hasData ? (
        <>
          {help.length ? <Text style={styles.section}>Shoppers waiting ({help.length})</Text> : null}
          {help.map(renderTask)}
          <Text style={styles.section}>To do ({rest.length})</Text>
          {rest.length ? rest.map(renderTask) : <Text style={styles.body}>Nothing to do right now.</Text>}
          {done.length ? <Text style={styles.section}>Done today ({done.length})</Text> : null}
          {done.slice(0, 20).map((t) => (
            <Text key={t.id} style={styles.doneLine}>
              ✓ {TYPE_LABEL[t.type]}
              {t.product ? ` · ${t.product.name}` : ''}
              {t.assignedTo ? ` · ${t.assignedTo.name || t.assignedTo.employeeId}` : ''}
            </Text>
          ))}
          <Text style={styles.meta}>Updates every 30 seconds. Pull down to refresh.</Text>
        </>
      ) : null}
    </ScrollView>
  );
}

function Btn({
  styles,
  label,
  onPress,
  disabled,
  primary,
}: {
  styles: ReturnType<typeof createStyles>;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <TouchableOpacity
      style={[styles.btn, primary && styles.btnPrimary, disabled && { opacity: 0.5 }]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
    >
      <Text style={[styles.btnText, primary && styles.btnTextPrimary]}>{label}</Text>
    </TouchableOpacity>
  );
}

const createStyles = (C: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: C.pageBg },
    content: { padding: SPACING.page, gap: SPACING.blockGap, width: '100%', maxWidth: 720, alignSelf: 'center' },
    section: { fontSize: TYPOGRAPHY.sectionHeadingSize, fontWeight: TYPOGRAPHY.weightSemibold, color: C.textPrimary, marginTop: SPACING.sm },
    card: { backgroundColor: C.blockBg, borderRadius: RADIUS.block, padding: SPACING.page, gap: SPACING.xs },
    urgent: { borderLeftWidth: 4, borderLeftColor: C.danger },
    type: { fontSize: TYPOGRAPHY.captionSize, color: C.accent, fontWeight: TYPOGRAPHY.weightSemibold, textTransform: 'uppercase' },
    title: { fontSize: TYPOGRAPHY.sectionHeadingSize, color: C.textPrimary, fontWeight: TYPOGRAPHY.weightMedium },
    body: { fontSize: TYPOGRAPHY.bodySize, color: C.textSecondary, lineHeight: TYPOGRAPHY.bodyLineHeight },
    meta: { fontSize: TYPOGRAPHY.captionSize, color: C.textSecondary },
    error: { fontSize: TYPOGRAPHY.bodySize, color: C.danger },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: SPACING.sm, marginTop: SPACING.sm },
    btn: {
      minHeight: TOUCH_TARGET.min,
      paddingHorizontal: SPACING.page,
      borderRadius: RADIUS.button,
      backgroundColor: C.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    btnPrimary: { backgroundColor: C.primaryButtonBg },
    btnText: { fontSize: TYPOGRAPHY.bodySize, color: C.textPrimary, fontWeight: TYPOGRAPHY.weightMedium },
    btnTextPrimary: { color: C.white },
    qty: {
      minHeight: TOUCH_TARGET.min,
      width: 120,
      borderRadius: RADIUS.card,
      backgroundColor: C.surface,
      paddingHorizontal: SPACING.md,
      fontSize: TYPOGRAPHY.bodySize,
      color: C.textPrimary,
    },
    doneLine: { fontSize: TYPOGRAPHY.bodySize, color: C.textSecondary },
  });
