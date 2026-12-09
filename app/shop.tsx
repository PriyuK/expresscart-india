import React, { ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, NativeScrollEvent, NativeSyntheticEvent, Pressable, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ArrowUp, Camera, CameraOff, ChevronRight, ScanLine, Trash2, Users, WifiOff, X } from 'lucide-react-native';
import ScannerView from '../components/ScannerView';
import { useCartStore } from '../store/useCartStore';
import { CartWatchEvent } from '../utils/cartWatchCv';
import { playScanErrorTone, playSuccessBeep, unlockScannerAudio } from '../utils/scannerAudio';
import { STORE_CATEGORIES, CATALOG_BY_BARCODE, CatalogItem, calculateOfflinePromoDiscount } from '../data/mockStoreCatalog';
import { formatCleanStoreName } from '../theme/tokens';
import { RADII, SPACE, rupees } from '../theme/ec';
import { displayName, summariseCart } from '../utils/cartSummary';
import { Button, Card, Glass, IconButton, PackThumb, Segmented, Stepper, Tag, Text, useTheme } from '../components/ui';

/** Above this many items the shopper is told to expect a quick check at the gate. */
const EXPRESS_BASKET_LIMIT = 25;

const cleanUnit = (rawUnit?: string, fallbackGrams?: number): string =>
  (rawUnit || `${fallbackGrams ?? 0} g`)
    .trim()
    .replace(/(\d+(?:\.\d+)?)\s*(g|kg|ml|l)\s+\2\b/gi, (_, num, u) => `${num} ${u.toLowerCase()}`)
    .replace(/\s+/g, ' ')
    .trim();

const OFFER_TAG: Record<string, string> = {
  BOGO: 'Buy 1 Get 1',
  BUY_2_EXTRA_10_OFF: 'Buy 2 · 10% off',
  BUY_3_GET_15_OFF: 'Buy 3 · 15% off',
};

type Banner = { type: 'success' | 'error' | 'info'; text: string; barcode?: string };

/** Scan & cart: camera on top, then the cart (or the store's items), checkout at the bottom. */
export default function ShopScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const {
    activeStore,
    catalogCache,
    syncStoreCatalogApi,
    lookupAndAddBarcodeLive,
    items,
    familySecondaryItems,
    activeCartSlot,
    setActiveCartSlot,
    familySession,
    familyPaidExitPass,
    syncFamilyRoomWithBackend,
    duplicateFamilyAlert,
    clearDuplicateFamilyAlert,
    unscannedDropAlert,
    recordCartWatchFlag,
    resolveUnscannedDropAlert,
    isOfflineDeadZone,
    addItemByBarcode,
    incrementItem,
    decrementItem,
    clearCart,
    getCombinedCartItems,
  } = useCartStore();

  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [isScanning, setIsScanning] = useState(true);
  const [isRollingSleep, setIsRollingSleep] = useState(false);
  const [tab, setTab] = useState<'cart' | 'catalog'>('cart');
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [visibleCount, setVisibleCount] = useState(30);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [lastScanned, setLastScanned] = useState<{
    barcode: string;
    name: string;
    storePrice: number;
    packageColorHex?: string;
    packageColorName?: string;
    scannedAt: number;
  } | null>(null);

  const loadCatalog = useCallback(async () => {
    if (isOfflineDeadZone) return;
    if (useCartStore.getState().catalogCache.length === 0) setCatalogLoading(true);
    setCatalogError(null);
    const res = await syncStoreCatalogApi();
    setCatalogLoading(false);
    if (!res.ok && useCartStore.getState().catalogCache.length === 0) {
      setCatalogError(res.error || 'Could not load this store’s items. Check your connection.');
    }
  }, [isOfflineDeadZone, syncStoreCatalogApi]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  // The other family phone paid: go to the exit pass.
  useEffect(() => {
    if (familyPaidExitPass) router.push('/checkout');
  }, [familyPaidExitPass, router]);

  useEffect(() => {
    if (!familySession?.isActive || isOfflineDeadZone) return;
    syncFamilyRoomWithBackend(false).catch(() => {});
    const timer = setInterval(() => syncFamilyRoomWithBackend(false).catch(() => {}), 3000);
    return () => clearInterval(timer);
  }, [familySession?.isActive, familySession?.pinCode, isOfflineDeadZone, syncFamilyRoomWithBackend]);

  useEffect(() => setVisibleCount(30), [searchQuery, category]);

  useEffect(() => {
    if (!banner || banner.type !== 'success') return;
    const t = setTimeout(() => setBanner(null), 4500);
    return () => clearTimeout(t);
  }, [banner]);

  const catalogByBarcode = useMemo(() => {
    const map: Record<string, CatalogItem> = { ...CATALOG_BY_BARCODE };
    catalogCache.forEach((p) => (map[p.barcode] = p));
    return map;
  }, [catalogCache]);

  const handleBarcodeScan = async (barcode: string) => {
    const clean = String(barcode || '').trim();
    if (!clean) return;
    unlockScannerAudio();
    setIsRollingSleep(false);
    const cached = useCartStore.getState().catalogCache.find((p) => p.barcode === clean);
    const hasVerifiedPrice = Boolean(cached?.priceSource) && cached?.priceSource !== 'ESTIMATED';
    let ok = false;
    let source = cached?.priceSource || 'LOCAL_CACHE';
    if (hasVerifiedPrice) {
      ok = addItemByBarcode(clean);
    } else {
      setBanner({ type: 'info', text: 'Looking up this item…' });
      const live = await lookupAndAddBarcodeLive(clean);
      ok = live.ok;
      source = live.product?.priceSource || live.source || 'OPEN_FACTS_LIVE';
    }
    if (ok) {
      const added = useCartStore.getState().lastScannedItem;
      const cat = added
        ? useCartStore.getState().catalogCache.find((p) => p.barcode === added.barcode) || catalogByBarcode[added.barcode]
        : undefined;
      if (added) {
        setLastScanned({
          barcode: added.barcode,
          name: added.name,
          storePrice: added.storePrice,
          packageColorHex: added.packageColorHex || cat?.packageColorHex,
          packageColorName: added.packageColorName || cat?.packageColorName,
          scannedAt: Date.now(),
        });
      }
      const estimated = source === 'ESTIMATED' ? ' · price to be confirmed' : '';
      setBanner({
        type: 'success',
        barcode: added?.barcode || clean,
        text: `${displayName(added?.name ?? clean)} · ${rupees(added?.storePrice ?? 0)}${added && added.quantity > 1 ? ` · ${added.quantity} in cart` : ''}${estimated}`,
      });
    } else {
      playScanErrorTone();
      setBanner({ type: 'error', text: 'We couldn’t read that barcode. Hold it a little closer, or ask a staff member.' });
    }
  };

  const handleCartWatchEvent = (event: CartWatchEvent) => {
    if (event.type === 'CAMERA_COVERED') {
      setBanner({ type: 'error', text: 'The camera looks covered. Keep the lens clear while you scan.' });
      recordCartWatchFlag({
        type: 'CAMERA_COVERED',
        resolved: false,
        note: `Live camera CV detected covered lens (mean luminance ${event.meanLuma}/255).`,
      });
      return;
    }
    if (event.type === 'UNSCANNED_MOTION') {
      recordCartWatchFlag({
        type: 'UNSCANNED_DROP_DETECTED',
        resolved: false,
        note: `Live camera CV detected basket motion (${event.motionScore}% frame change) without a matching barcode scan.`,
      });
      return;
    }
    if (event.type === 'COLOR_MISMATCH') {
      // Saved quietly on the order for the exit gate to check.
      recordCartWatchFlag({
        type: 'BARCODE_SWAP_SUSPECTED',
        scannedBarcode: event.barcode,
        scannedName: event.productName,
        scannedPrice: event.storePrice,
        expectedColor: event.expectedColor,
        detectedColor: `${event.detectedColorName} (${event.detectedColor})`,
        resolved: false,
        note: `On-device CV color mismatch after scanning ${event.productName}: expected ${event.expectedColor}, camera saw ${event.detectedColorName} (${event.detectedColor}).`,
      });
    }
  };

  const onSearchChange = (val: string) => {
    setSearchQuery(val);
    const t = val.trim();
    if (t && !/^\d+$/.test(t) && tab !== 'catalog') setTab('catalog');
  };
  const onSearchSubmit = (raw: string) => {
    const t = raw.trim();
    if (!t) return;
    if (/^\d{4,}$/.test(t) || catalogByBarcode[t]) {
      handleBarcodeScan(t);
      setSearchQuery('');
    } else {
      setTab('catalog');
    }
  };

  const slotItems = activeCartSlot === 1 ? items : familySecondaryItems;
  const combined = getCombinedCartItems();
  const cart = useMemo(() => summariseCart(combined, catalogCache), [combined, catalogCache]);
  const qtyByBarcode = useMemo(() => {
    const m: Record<string, number> = {};
    slotItems.forEach((i) => (m[i.barcode] = i.quantity));
    return m;
  }, [slotItems]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalogCache.filter((item) => {
      const inCat = category === 'All' || item.category === category;
      if (!q) return inCat;
      return inCat && (item.name.toLowerCase().includes(q) || item.brand.toLowerCase().includes(q) || item.barcode.includes(q) || item.category.toLowerCase().includes(q));
    });
  }, [catalogCache, searchQuery, category]);
  const visible = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    const past = contentOffset.y > 220;
    setShowScrollTop((p) => (p === past ? p : past));
    if (tab === 'catalog' && visibleCount < filtered.length && layoutMeasurement.height + contentOffset.y >= contentSize.height - 320) {
      setVisibleCount((n) => Math.min(filtered.length, n + 30));
    }
  };

  const cart1Count = items.reduce((s, i) => s + i.quantity, 0);
  const cart2Count = familySecondaryItems.reduce((s, i) => s + i.quantity, 0);
  const storeName = formatCleanStoreName(undefined, activeStore);
  const icon = (I: typeof ScanLine, color = c.text, size = 20) => <I size={size} color={color} strokeWidth={2} />;

  const notices = [
    unscannedDropAlert ? { key: 'drop', tone: 'amber' as const, text: 'Put something in the basket? Scan its barcode to add it.', close: () => resolveUnscannedDropAlert() } : null,
    duplicateFamilyAlert ? { key: 'dup', tone: 'amber' as const, text: duplicateFamilyAlert, close: clearDuplicateFamilyAlert } : null,
  ].filter(Boolean) as { key: string; tone: 'amber'; text: string; close: () => void }[];

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={100}
        onScroll={onScroll}
        contentContainerStyle={{ paddingTop: insets.top + 68, paddingBottom: 140, gap: SPACE.lg }}
      >
        {isOfflineDeadZone ? (
          <Card tone="amber" style={{ marginHorizontal: SPACE.lg, flexDirection: 'row', gap: SPACE.md, alignItems: 'center', padding: SPACE.md }}>
            {icon(WifiOff, c.amber)}
            <Text variant="label" tone="amber" style={{ flex: 1 }}>
              No signal. Keep scanning; prices and offers still work.
            </Text>
          </Card>
        ) : null}

        <View style={{ marginHorizontal: SPACE.lg, borderRadius: RADII.xl, overflow: 'hidden' }}>
          <ScannerView
            onScan={handleBarcodeScan}
            isScanning={isScanning}
            isRollingSleep={isRollingSleep}
            onWakeScanner={() => setIsRollingSleep(false)}
            cartTotalPrice={cart.total}
            cartItemCount={cart.count}
            manualPlaceholder="Search the store or type a barcode"
            manualValue={searchQuery}
            onManualChange={onSearchChange}
            onManualSubmitOverride={onSearchSubmit}
            enableCartWatch
            lastScannedProduct={lastScanned}
            onCartWatchEvent={handleCartWatchEvent}
          />
          <IconButton
            glass
            label={isScanning ? 'Pause camera' : 'Turn camera on'}
            onPress={() => setIsScanning((v) => !v)}
            icon={isScanning ? icon(CameraOff, '#FFFFFF') : icon(Camera, '#FFFFFF')}
            style={{ position: 'absolute', top: SPACE.md, right: SPACE.md }}
          />
        </View>

        {familySession?.isActive ? (
          <View style={{ marginHorizontal: SPACE.lg, gap: SPACE.sm }}>
            <Segmented
              value={String(activeCartSlot) as '1' | '2'}
              onChange={(v) => setActiveCartSlot(v === '1' ? 1 : 2)}
              options={[
                { value: '1', label: `My basket · ${cart1Count}` },
                { value: '2', label: `Family · ${cart2Count}` },
              ]}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
              {icon(Users, c.greenText, 14)}
              <Text variant="caption" tone="muted">
                Linked with code {familySession.pinCode} · one bill
              </Text>
            </View>
          </View>
        ) : null}

        {cart.count > EXPRESS_BASKET_LIMIT ? (
          <Card tone="amber" style={{ marginHorizontal: SPACE.lg, padding: SPACE.md }}>
            <Text variant="label" tone="amber">
              {cart.count} items. Expect a quick bag check at the exit.
            </Text>
          </Card>
        ) : null}

        <View style={{ marginHorizontal: SPACE.lg, flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}>
          <View style={{ flex: 1 }}>
            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: 'cart', label: `Your cart · ${slotItems.reduce((s, i) => s + i.quantity, 0)}` },
                { value: 'catalog', label: 'Browse store' },
              ]}
            />
          </View>
          {cart.count > 0 && tab === 'cart' ? (
            <IconButton label="Empty the cart" onPress={() => setConfirmClear(true)} icon={icon(Trash2, c.textMuted)} />
          ) : null}
        </View>

        {confirmClear ? (
          <Card tone="danger" style={{ marginHorizontal: SPACE.lg, gap: SPACE.md }}>
            <Text variant="bodyStrong" tone="danger">
              Remove all {cart.count} items from the cart?
            </Text>
            <View style={{ flexDirection: 'row', gap: SPACE.sm }}>
              <Button label="Keep them" kind="secondary" size="md" style={{ flex: 1 }} onPress={() => setConfirmClear(false)} />
              <Button label="Empty cart" kind="danger" size="md" style={{ flex: 1 }} onPress={() => { clearCart(); setConfirmClear(false); }} />
            </View>
          </Card>
        ) : null}

        {tab === 'cart' ? (
          slotItems.length === 0 ? (
            <View style={{ alignItems: 'center', paddingHorizontal: SPACE.xxxl, paddingVertical: SPACE.xxl, gap: SPACE.sm }}>
              <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: c.greenSoft, alignItems: 'center', justifyContent: 'center' }}>
                {icon(ScanLine, c.greenText, 28)}
              </View>
              <Text variant="heading" style={{ textAlign: 'center' }}>
                Scan your first item
              </Text>
              <Text variant="body" tone="muted" style={{ textAlign: 'center' }}>
                Point the camera at a barcode. It adds itself to your cart, with the store’s offers applied.
              </Text>
              <Button label="Or browse the store" kind="ghost" size="md" onPress={() => setTab('catalog')} />
            </View>
          ) : (
            <View style={{ marginHorizontal: SPACE.lg }}>
              {slotItems.map((item, idx) => {
                const info = catalogByBarcode[item.barcode];
                const offerType = item.offerType || info?.offerType;
                const { promoDiscount, promoAppliedText, upsellHint } = calculateOfflinePromoDiscount({ storePrice: item.storePrice, offerType }, item.quantity);
                const line = item.storePrice * item.quantity - promoDiscount;
                const lineMrp = Math.max(item.mrp, item.storePrice) * item.quantity;
                return (
                  <View
                    key={`${item.cartSlot || 1}-${item.barcode}`}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.md, paddingVertical: SPACE.md, borderTopWidth: idx ? 1 : 0, borderTopColor: c.border }}
                  >
                    <PackThumb size={60} radius={14} imageUrl={item.imageUrl || info?.imageUrl} color={item.packageColorHex || info?.packageColorHex} brand={item.brand} name={item.name} category={info?.category} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text variant="label" numberOfLines={2}>
                        {displayName(item.name)}
                      </Text>
                      <Text variant="caption" tone="muted" numberOfLines={1}>
                        {cleanUnit(item.unit || info?.unit, item.weightGrams)}
                        {(item.priceSource || info?.priceSource) === 'ESTIMATED' ? ' · price to be confirmed' : ''}
                      </Text>
                      {promoAppliedText ? (
                        <Text variant="tiny" tone="green" numberOfLines={1}>
                          {promoAppliedText}
                        </Text>
                      ) : upsellHint ? (
                        <Tag label={upsellHint} />
                      ) : null}
                      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                        <Text variant="bodyStrong">{rupees(line)}</Text>
                        {lineMrp > line ? (
                          <Text variant="caption" tone="muted" style={{ textDecorationLine: 'line-through' }}>
                            {rupees(lineMrp)}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                    <Stepper
                      value={item.quantity}
                      onMinus={() => decrementItem(item.barcode, activeCartSlot)}
                      onPlus={() => incrementItem(item.barcode, activeCartSlot)}
                      minusLabel={`One less ${displayName(item.name)}`}
                      plusLabel={`One more ${displayName(item.name)}`}
                    />
                  </View>
                );
              })}
            </View>
          )
        ) : (
          <View style={{ gap: SPACE.md }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: SPACE.lg, gap: SPACE.sm }}>
              {STORE_CATEGORIES.map((cat) => {
                const on = cat === category;
                return (
                  <Pressable
                    key={cat}
                    onPress={() => setCategory(cat)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    style={{ height: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center', backgroundColor: on ? c.text : c.surface }}
                  >
                    <Text variant="label" style={{ color: on ? c.bg : c.text }}>
                      {cat}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={{ marginHorizontal: SPACE.lg }}>
              {visible.length === 0 ? (
                <View style={{ alignItems: 'center', padding: SPACE.xxl, gap: SPACE.sm }}>
                  {catalogLoading ? (
                    <>
                      <ActivityIndicator color={c.greenText} />
                      <Text variant="bodyStrong">Loading this store’s items…</Text>
                    </>
                  ) : catalogCache.length === 0 ? (
                    <>
                      <Text variant="bodyStrong">Couldn’t load the store’s items</Text>
                      <Text variant="body" tone="muted" style={{ textAlign: 'center' }}>
                        {catalogError || 'Check your connection and try again.'} Scanning still works.
                      </Text>
                      <Button label="Try again" kind="secondary" size="md" onPress={() => void loadCatalog()} />
                    </>
                  ) : (
                    <>
                      <Text variant="bodyStrong">Nothing matches “{searchQuery}”</Text>
                      <Text variant="body" tone="muted">
                        Try another word, or pick a different aisle.
                      </Text>
                    </>
                  )}
                </View>
              ) : (
                visible.map((item, idx) => {
                  const qty = qtyByBarcode[item.barcode] || 0;
                  const deal = (item.offerType && OFFER_TAG[item.offerType]) || '';
                  return (
                    <View key={item.barcode} style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.md, paddingVertical: SPACE.md, borderTopWidth: idx ? 1 : 0, borderTopColor: c.border }}>
                      <PackThumb size={60} radius={14} imageUrl={item.imageUrl} color={item.packageColorHex} brand={item.brand} name={item.name} category={item.category} />
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        {deal ? <Tag label={deal} /> : null}
                        <Text variant="label" numberOfLines={2}>
                          {displayName(item.name)}
                        </Text>
                        <Text variant="caption" tone="muted" numberOfLines={1}>
                          {cleanUnit(item.unit, item.weightGrams)} · aisle {item.aisle}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                          <Text variant="bodyStrong">{rupees(item.storePrice)}</Text>
                          {item.mrp > item.storePrice ? (
                            <Text variant="caption" tone="muted" style={{ textDecorationLine: 'line-through' }}>
                              {rupees(item.mrp)}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                      {qty === 0 ? (
                        <Pressable
                          onPress={() => handleBarcodeScan(item.barcode)}
                          accessibilityRole="button"
                          accessibilityLabel={`Add ${displayName(item.name)}`}
                          style={{ height: 36, minWidth: 64, paddingHorizontal: SPACE.md, borderRadius: 12, borderWidth: 1, borderColor: c.green, alignItems: 'center', justifyContent: 'center' }}
                        >
                          <Text variant="label" tone="green">
                            ADD
                          </Text>
                        </Pressable>
                      ) : (
                        <Stepper value={qty} onMinus={() => decrementItem(item.barcode, activeCartSlot)} onPlus={() => incrementItem(item.barcode, activeCartSlot)} />
                      )}
                    </View>
                  );
                })
              )}
              {visibleCount < filtered.length ? (
                <Button
                  label={`Show more · ${filtered.length - visibleCount} left`}
                  kind="secondary"
                  size="md"
                  style={{ marginTop: SPACE.md }}
                  onPress={() => setVisibleCount((n) => Math.min(filtered.length, n + 40))}
                />
              ) : null}
            </View>
          </View>
        )}
      </ScrollView>

      {/* Top bar */}
      <View style={{ position: 'absolute', top: insets.top + 10, left: SPACE.lg, right: SPACE.lg, flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}>
        <IconButton glass label="Back" icon={icon(ArrowLeft)} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        <Glass radius={RADII.lg} style={{ flex: 1, minWidth: 0 }}>
          <View style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: SPACE.md }}>
            <Text variant="label" numberOfLines={1}>
              Scan items
            </Text>
            <Text variant="tiny" tone="muted" numberOfLines={1}>
              {storeName}
            </Text>
          </View>
        </Glass>
      </View>

      {/* Scan confirmations and notices, above the checkout bar */}
      <View pointerEvents="box-none" style={{ position: 'absolute', left: SPACE.md, right: SPACE.md, bottom: insets.bottom + 100, gap: SPACE.sm }}>
        {notices.map((n) => (
          <Glass key={n.key} radius={RADII.lg}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, padding: SPACE.md }}>
              <Text variant="label" tone="amber" style={{ flex: 1 }}>
                {n.text}
              </Text>
              <Pressable onPress={n.close} accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={10}>
                {icon(X, c.textMuted, 18)}
              </Pressable>
            </View>
          </Glass>
        ))}
        {banner ? (
          <Glass radius={RADII.lg}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, padding: SPACE.sm, paddingLeft: SPACE.md }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: banner.type === 'error' ? c.danger : banner.type === 'info' ? c.textMuted : c.green }} />
              <Text variant="label" tone={banner.type === 'error' ? 'danger' : 'default'} numberOfLines={2} style={{ flex: 1 }}>
                {banner.type === 'success' ? 'Added · ' : ''}
                {banner.text}
              </Text>
              {banner.type === 'success' && banner.barcode ? (
                <>
                  <Button
                    label="+1"
                    kind="secondary"
                    size="sm"
                    accessibilityLabel="Add one more"
                    onPress={() => {
                      const code = banner.barcode!;
                      incrementItem(code, activeCartSlot);
                      playSuccessBeep();
                      const s = useCartStore.getState();
                      const updated = (activeCartSlot === 1 ? s.items : s.familySecondaryItems).find((i) => i.barcode === code);
                      if (updated) setBanner({ ...banner, text: `${displayName(updated.name)} · ${updated.quantity} in cart` });
                    }}
                  />
                  <Button
                    label="Undo"
                    kind="ghost"
                    size="sm"
                    onPress={() => {
                      decrementItem(banner.barcode!, activeCartSlot);
                      setBanner(null);
                    }}
                  />
                </>
              ) : (
                <Pressable onPress={() => setBanner(null)} accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={10} style={{ padding: 6 }}>
                  {icon(X, c.textMuted, 18)}
                </Pressable>
              )}
            </View>
          </Glass>
        ) : null}
      </View>

      {showScrollTop ? (
        <IconButton
          glass
          label="Back to the camera"
          icon={icon(ArrowUp)}
          onPress={() => scrollRef.current?.scrollTo({ y: 0, animated: true })}
          style={{ position: 'absolute', right: SPACE.lg, bottom: insets.bottom + (banner || notices.length ? 170 : 104) }}
        />
      ) : null}

      {/* Checkout bar */}
      <Glass radius={RADII.xl} style={{ position: 'absolute', left: SPACE.md, right: SPACE.md, bottom: insets.bottom + 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', padding: SPACE.sm, paddingLeft: SPACE.lg, gap: SPACE.md }}>
          <View style={{ flex: 1 }}>
            <Text variant="tiny" tone={cart.saved > 0 ? 'green' : 'muted'}>
              {cart.count} {cart.count === 1 ? 'item' : 'items'}
              {cart.saved > 0 ? ` · saving ${rupees(cart.saved)}` : ''}
            </Text>
            <Text variant="title" style={{ fontSize: 20, lineHeight: 24 }}>
              {rupees(cart.total)}
            </Text>
          </View>
          <Button
            label={cart.count ? 'Checkout' : 'Scan to start'}
            size="md"
            disabled={cart.count === 0}
            icon={cart.count ? icon(ChevronRight, c.onGreen, 18) : undefined}
            style={{ flexDirection: 'row-reverse' }}
            onPress={() => router.push('/checkout')}
          />
        </View>
      </Glass>
    </View>
  );
}
