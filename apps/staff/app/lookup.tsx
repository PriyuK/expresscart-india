import React, { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Redirect } from 'expo-router';
import ScannerView from '../../../components/ScannerView';
import { useCartStore } from '../../../store/useCartStore';
import { callBackendApiWithResult } from '../../../utils/apiClient';
import { legacyOfferDefinition } from '../../../shared/offers';
import { formatINR, rupeesToPaise } from '../../../shared/money';
import { getThemeColors, RADIUS, SPACING, ThemeColors, TOUCH_TARGET, TYPOGRAPHY } from '../../../theme/tokens';
import { useSessionLoaded, useStaff } from '../lib/staffSession';

interface Product {
  barcode: string;
  name: string;
  brand?: string;
  unit?: string;
  category?: string;
  mrp: number;
  storePrice: number;
  aisle?: string;
  gstPercent?: number;
  offerType?: string;
  stockQty?: number;
  priceSource?: string;
}

type Result = { kind: 'found'; product: Product } | { kind: 'missing'; message: string } | null;

const rupees = (r: number) => formatINR(rupeesToPaise(r));

/** Floor staff: scan or type a barcode to see this store's price, offer, aisle and stock. */
export default function ItemLookup() {
  const loaded = useSessionLoaded();
  const staff = useStaff();
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);
  const [barcode, setBarcode] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [tagReport, setTagReport] = useState<{ busy: boolean; message: string; error: boolean }>({ busy: false, message: '', error: false });

  if (loaded && !staff) return <Redirect href="/login" />;

  const lookUp = async (scanned?: string) => {
    const code = (scanned ?? barcode).replace(/\s/g, '');
    if (scanned) setBarcode(code);
    setTagReport({ busy: false, message: '', error: false });
    if (!code || busy) return;
    setBusy(true);
    setResult(null);
    const r = await callBackendApiWithResult<{ ok: boolean; product?: Product; error?: string }>('/api/catalog', {
      method: 'GET',
      query: { barcode: code, store: staff?.branchName || undefined },
    });
    setBusy(false);
    if (r.ok && r.data?.ok && r.data.product) setResult({ kind: 'found', product: r.data.product });
    else if (r.status === 404 || r.data?.ok === false) {
      setResult({ kind: 'missing', message: r.data?.error || r.error || 'This item is not in the store list.' });
    } else setResult({ kind: 'missing', message: r.error || 'No connection. Try again.' });
  };

  const reportShelfTag = async (product: Product) => {
    setTagReport({ busy: true, message: '', error: false });
    const r = await callBackendApiWithResult<{ ok: boolean; error?: string }>('/api/floor-tasks', {
      method: 'POST',
      body: {
        action: 'create',
        type: 'PRICE_TAG',
        barcode: product.barcode,
        note: `Shelf tag should read ${rupees(product.storePrice)}`,
      },
    });
    setTagReport(
      r.ok && r.data?.ok
        ? { busy: false, message: 'Reported. It is on the floor task list.', error: false }
        : { busy: false, message: r.data?.error || r.error || 'Could not report it. Try again.', error: true }
    );
  };

  const p = result?.kind === 'found' ? result.product : null;
  const offer = p ? legacyOfferDefinition(p.offerType) : null;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.block}>
        <Text style={styles.label}>Barcode</Text>
        <View style={styles.row}>
          <TextInput
            style={styles.input}
            value={barcode}
            onChangeText={(t) => setBarcode(t.replace(/[^\dA-Za-z]/g, ''))}
            placeholder="Scan with a handheld scanner or type"
            placeholderTextColor={COLORS.textSecondary}
            keyboardType="number-pad"
            autoFocus
            onSubmitEditing={() => lookUp()}
            accessibilityLabel="Barcode"
          />
          <TouchableOpacity
            style={[styles.button, (!barcode || busy) && { opacity: 0.5 }]}
            onPress={() => lookUp()}
            disabled={!barcode || busy}
            accessibilityRole="button"
          >
            {busy ? <ActivityIndicator color={COLORS.white} /> : <Text style={styles.buttonLabel}>Look up</Text>}
          </TouchableOpacity>
        </View>
        <Text style={styles.hint}>Prices and offers are for {staff?.branchName || 'your store'}.</Text>
        <TouchableOpacity onPress={() => setCameraOn((v) => !v)} style={styles.linkBtn} accessibilityRole="button">
          <Text style={styles.linkText}>{cameraOn ? 'Close camera' : 'Scan with camera'}</Text>
        </TouchableOpacity>
        {cameraOn ? (
          <View style={styles.camera}>
            <ScannerView
              isScanning={!busy}
              scanMode="barcode"
              showManualEntry={false}
              hudPrompt="Point at the product barcode"
              onScan={(code) => {
                setCameraOn(false);
                lookUp(code);
              }}
            />
          </View>
        ) : null}
      </View>

      {result?.kind === 'missing' ? (
        <View style={styles.block}>
          <Text style={[styles.title, { color: COLORS.danger }]}>Not found</Text>
          <Text style={styles.body}>{result.message}</Text>
        </View>
      ) : null}

      {p ? (
        <View style={styles.block}>
          <Text style={styles.title}>{p.name}</Text>
          <Text style={styles.body}>{[p.brand, p.unit, p.category].filter(Boolean).join(' · ')}</Text>
          <View style={styles.grid}>
            <Fact styles={styles} label="Price" value={rupees(p.storePrice)} big />
            <Fact styles={styles} label="MRP" value={rupees(p.mrp)} />
            <Fact styles={styles} label="Offer" value={offer ? offer.name : 'None'} />
            <Fact styles={styles} label="Aisle" value={p.aisle || 'Not set'} />
            <Fact styles={styles} label="Stock" value={p.stockQty === undefined ? 'Not tracked' : String(p.stockQty)} />
            <Fact styles={styles} label="GST" value={p.gstPercent === undefined ? '—' : `${p.gstPercent}%`} />
          </View>
          <Text style={styles.hint}>Barcode {p.barcode}{p.priceSource === 'ESTIMATED' ? ' · price is an estimate, not from the store list' : ''}</Text>
          <TouchableOpacity
            style={[styles.secondaryBtn, tagReport.busy && { opacity: 0.5 }]}
            onPress={() => reportShelfTag(p)}
            disabled={tagReport.busy}
            accessibilityRole="button"
          >
            <Text style={styles.secondaryBtnText}>Shelf tag shows a different price? Report it</Text>
          </TouchableOpacity>
          {tagReport.message ? (
            <Text style={[styles.hint, { color: tagReport.error ? COLORS.danger : COLORS.accent }]}>{tagReport.message}</Text>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

function Fact({ styles, label, value, big }: { styles: ReturnType<typeof createStyles>; label: string; value: string; big?: boolean }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={[styles.factValue, big && styles.factBig]}>{value}</Text>
    </View>
  );
}

const createStyles = (C: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: C.pageBg },
    content: { padding: SPACING.page, gap: SPACING.blockGap, width: '100%', maxWidth: 720, alignSelf: 'center' },
    block: { backgroundColor: C.blockBg, borderRadius: RADIUS.block, padding: SPACING.page, gap: SPACING.sm },
    label: { fontSize: TYPOGRAPHY.captionSize, color: C.captionText, fontWeight: TYPOGRAPHY.weightMedium },
    row: { flexDirection: 'row', gap: SPACING.sm },
    input: {
      flex: 1,
      height: TOUCH_TARGET.primaryButtonHeight,
      borderRadius: RADIUS.card,
      backgroundColor: C.surface,
      paddingHorizontal: SPACING.page,
      fontSize: TYPOGRAPHY.sectionHeadingSize,
      color: C.textPrimary,
    },
    button: {
      height: TOUCH_TARGET.primaryButtonHeight,
      paddingHorizontal: SPACING.section,
      borderRadius: RADIUS.button,
      backgroundColor: C.primaryButtonBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonLabel: { color: C.white, fontSize: TYPOGRAPHY.bodySize, fontWeight: TYPOGRAPHY.weightSemibold },
    hint: { fontSize: TYPOGRAPHY.captionSize, color: C.textSecondary },
    linkBtn: { minHeight: TOUCH_TARGET.min, justifyContent: 'center', alignSelf: 'flex-start' },
    linkText: { color: C.accent, fontSize: TYPOGRAPHY.bodySize, fontWeight: TYPOGRAPHY.weightMedium },
    camera: { height: 320, borderRadius: RADIUS.card, overflow: 'hidden' },
    secondaryBtn: {
      minHeight: TOUCH_TARGET.min,
      borderRadius: RADIUS.button,
      backgroundColor: C.surface,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: SPACING.page,
      marginTop: SPACING.sm,
    },
    secondaryBtnText: { color: C.textPrimary, fontSize: TYPOGRAPHY.bodySize, fontWeight: TYPOGRAPHY.weightMedium },
    title: { fontSize: TYPOGRAPHY.sectionHeadingSize, fontWeight: TYPOGRAPHY.weightSemibold, color: C.textPrimary },
    body: { fontSize: TYPOGRAPHY.bodySize, color: C.textSecondary },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm, marginTop: SPACING.sm },
    fact: { backgroundColor: C.surface, borderRadius: RADIUS.tile, padding: SPACING.md, minWidth: 140, flexGrow: 1 },
    factLabel: { fontSize: TYPOGRAPHY.captionSize, color: C.captionText },
    factValue: { fontSize: TYPOGRAPHY.bodySize, color: C.textPrimary, fontWeight: TYPOGRAPHY.weightMedium, marginTop: 2 },
    factBig: { fontSize: TYPOGRAPHY.titleSize, color: C.accent },
  });
