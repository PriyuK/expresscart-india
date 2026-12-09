import React, { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  HelpCircle,
  LogOut,
  MapPin,
  Navigation,
  QrCode,
  Receipt,
  ScanLine,
  User,
  Users,
  WifiOff,
} from 'lucide-react-native';
import { useCartStore } from '../store/useCartStore';
import { PILOT_STORE_BRANCHES } from '../data/mockStoreCatalog';
import { getCurrentDevicePosition, haversineDistanceKm, formatDistanceKm } from '../utils/geolocation';
import { formatCleanStoreName } from '../theme/tokens';
import { RADII, SPACE, rupees } from '../theme/ec';
import { displayName, summariseCart } from '../utils/cartSummary';
import {
  Button,
  Card,
  Glass,
  IconButton,
  PackThumb,
  Row,
  SectionHeader,
  Segmented,
  Sheet,
  Tag,
  Text,
  useTheme,
} from '../components/ui';

const OFFER_TAG: Record<string, string> = {
  BOGO: 'Buy 1 Get 1',
  BUY_2_EXTRA_10_OFF: 'Buy 2 · 10% off',
  BUY_3_GET_15_OFF: 'Buy 3 · 15% off',
};

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** Shopper home: pick the store, start scanning, see the store's offers. */
export default function HomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c, mode, setMode } = useTheme();
  const {
    userProfile,
    sessionToken,
    logoutUser,
    activeStore,
    stores,
    storeDistancesKm,
    nearestStoreDistanceKm,
    gpsAutoDetected,
    setActiveStore,
    setCheckedIn,
    catalogCache,
    isOfflineDeadZone,
    syncStoreCatalogApi,
    familySession,
    startFamilySession,
    joinFamilySession,
    leaveFamilySession,
    addItemByBarcode,
    getCombinedCartItems,
  } = useCartStore();

  const [sheet, setSheet] = useState<null | 'store' | 'account' | 'family' | 'help'>(null);
  const [showAllOffers, setShowAllOffers] = useState(false);
  const [isSyncingGps, setIsSyncingGps] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [familyLoading, setFamilyLoading] = useState(false);
  const [familyError, setFamilyError] = useState<string | null>(null);
  const [browserOffline, setBrowserOffline] = useState(false);

  useEffect(() => {
    if (!isOfflineDeadZone) syncStoreCatalogApi().catch(() => {});
  }, [isOfflineDeadZone, syncStoreCatalogApi]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const update = () => setBrowserOffline(!window.navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  const isOffline = isOfflineDeadZone || browserOffline;
  const isSignedIn = Boolean(userProfile?.isVerified && sessionToken);
  const firstName = isSignedIn && userProfile?.name ? userProfile.name.trim().split(/\s+/)[0] : '';

  const cartItems = getCombinedCartItems();
  const cart = useMemo(() => summariseCart(cartItems, catalogCache), [cartItems, catalogCache]);
  const qtyByBarcode = useMemo(() => {
    const m: Record<string, number> = {};
    for (const i of cartItems) m[i.barcode] = (m[i.barcode] || 0) + i.quantity;
    return m;
  }, [cartItems]);

  const branchList = stores && stores.length > 0 ? stores : PILOT_STORE_BRANCHES;
  const activeBranch = branchList.find((b) => b.name === activeStore);
  const hasStore = Boolean(activeStore && activeStore.trim());
  const storeLabel = hasStore ? formatCleanStoreName(activeBranch?.shortName, activeBranch?.name || activeStore) : 'Choose your store';
  const storeStatus = isOffline
    ? 'Offline · scanning still works'
    : hasStore
      ? gpsAutoDetected && nearestStoreDistanceKm != null
        ? `${formatDistanceKm(nearestStoreDistanceKm)} away · checked in`
        : 'Checked in'
      : 'Tap to pick a store';

  // Products with a deal first, then the rest of what the store sells.
  const products = useMemo(() => {
    const list = Array.isArray(catalogCache) ? catalogCache : [];
    const withDeal = list.filter((p) => (p.offerType && p.offerType !== 'NONE') || p.mrp > p.storePrice);
    const ranked = [...withDeal, ...list.filter((p) => !withDeal.includes(p))];
    return showAllOffers ? ranked.slice(0, 60) : ranked.slice(0, 6);
  }, [catalogCache, showAllOffers]);

  const checkIn = () => {
    if (!hasStore) setActiveStore(branchList[0].name, false);
    setCheckedIn(true);
  };

  const startShopping = () => {
    if (!hasStore) return setSheet('store');
    setCheckedIn(true);
    router.push('/shop');
  };

  const addProduct = (barcode: string) => {
    checkIn();
    addItemByBarcode(barcode);
  };

  const pickStore = (name: string) => {
    setGpsError(null);
    setActiveStore(name, false);
    setCheckedIn(true);
    setSheet(null);
  };

  const useLocation = async () => {
    setGpsError(null);
    setIsSyncingGps(true);
    const pos = await getCurrentDevicePosition();
    if (!pos.ok) {
      setIsSyncingGps(false);
      setGpsError(pos.error);
      return;
    }
    const sync = await syncStoreCatalogApi({ lat: pos.lat, lng: pos.lng });
    if (!(sync.ok && sync.matchedStore)) {
      // Offline: nearest cached store.
      let nearest = branchList[0];
      let min = Infinity;
      for (const b of branchList) {
        const d = haversineDistanceKm(pos.lat, pos.lng, b.latitude, b.longitude);
        if (d < min) {
          min = d;
          nearest = b;
        }
      }
      if (nearest) setActiveStore(nearest.name, true);
    }
    setIsSyncingGps(false);
    setSheet(null);
  };

  const icon = (I: typeof ScanLine, color = c.text, size = 20) => <I size={size} color={color} strokeWidth={2} />;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 76, paddingBottom: cart.count ? 120 : 40, gap: SPACE.xl }}
        showsVerticalScrollIndicator={false}
      >
        <View style={{ paddingHorizontal: SPACE.xl }}>
          <Text variant="label" tone="muted">
            {greeting()}
            {firstName ? `, ${firstName}` : ''}
          </Text>
          <Text variant="display" style={{ marginTop: 2 }}>
            Skip the billing queue.
          </Text>
        </View>

        {isOffline ? (
          <Card tone="amber" style={{ marginHorizontal: SPACE.lg, flexDirection: 'row', alignItems: 'center', gap: SPACE.md }}>
            {icon(WifiOff, c.amber)}
            <Text variant="label" tone="amber" style={{ flex: 1 }}>
              No signal. You can keep scanning; prices are saved on your phone.
            </Text>
          </Card>
        ) : null}

        <Card style={{ marginHorizontal: SPACE.lg, gap: SPACE.md, padding: SPACE.md }}>
          <Button
            label={!hasStore ? 'Choose your store' : cart.count ? `Continue shopping · ${cart.count} items` : 'Start scanning'}
            icon={icon(ScanLine, c.onGreen, 22)}
            onPress={startShopping}
          />
          <View style={{ flexDirection: 'row', justifyContent: 'space-around' }}>
            {['Scan items', 'Pay on phone', 'Walk out'].map((s, i) => (
              <Text key={s} variant="caption" tone="muted">
                {i + 1} · {s}
              </Text>
            ))}
          </View>
        </Card>

        <View style={{ flexDirection: 'row', gap: SPACE.sm, paddingHorizontal: SPACE.lg }}>
          <QuickAction label="Exit pass" detail="After paying" icon={icon(QrCode, c.greenText)} onPress={() => { checkIn(); router.push('/orders'); }} />
          <QuickAction
            label={familySession?.isActive ? `Family · ${familySession.pinCode}` : 'Family cart'}
            detail={familySession?.isActive ? 'Linked' : 'Two phones'}
            icon={icon(Users, c.greenText)}
            onPress={() => { setFamilyError(null); setSheet('family'); }}
          />
          <QuickAction label="How it works" detail="30 seconds" icon={icon(HelpCircle, c.greenText)} onPress={() => setSheet('help')} />
        </View>

        {products.length > 0 ? (
          <View style={{ gap: SPACE.md }}>
            <View style={{ paddingHorizontal: SPACE.xl }}>
              <SectionHeader
                title={hasStore ? 'Offers in this store' : 'Offers near you'}
                action={showAllOffers ? 'Show less' : 'See all'}
                onAction={() => setShowAllOffers((v) => !v)}
              />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: SPACE.lg - 5 }}>
              {products.map((p) => {
                const n = qtyByBarcode[p.barcode] || 0;
                const deal = (p.offerType && OFFER_TAG[p.offerType]) || (p.mrp > p.storePrice ? `₹${Math.round(p.mrp - p.storePrice)} off` : '');
                return (
                  <View key={p.barcode} style={{ width: '33.333%', padding: 5 }}>
                    <View>
                      <PackThumb imageUrl={p.imageUrl} color={p.packageColorHex || p.accentColor} brand={p.brand} name={p.name} category={p.category} />
                      <Pressable
                        onPress={() => addProduct(p.barcode)}
                        accessibilityRole="button"
                        accessibilityLabel={`Add ${displayName(p.name)}`}
                        style={{
                          position: 'absolute',
                          right: 6,
                          bottom: 6,
                          height: 30,
                          minWidth: 46,
                          paddingHorizontal: 8,
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor: n ? c.green : c.border,
                          backgroundColor: n ? c.green : c.card,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Text variant="label" style={{ color: n ? c.onGreen : c.greenText, fontSize: 12 }}>
                          {n ? `✓ ${n}` : 'ADD'}
                        </Text>
                      </Pressable>
                    </View>
                    {deal ? <Tag label={deal} style={{ marginTop: 6 }} /> : null}
                    <Text variant="label" numberOfLines={2} style={{ marginTop: 4 }}>
                      {displayName(p.name)}
                    </Text>
                    <Text variant="caption" tone="muted" numberOfLines={1}>
                      {p.unit} ·{' '}
                      <Text variant="caption" style={{ fontWeight: '800' }}>
                        {rupees(p.storePrice)}
                      </Text>
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        <Text variant="caption" tone="muted" style={{ textAlign: 'center', paddingHorizontal: SPACE.xxl }}>
          Your exit pass is signed and checked by the store. Payments by UPI.
        </Text>
      </ScrollView>

      {/* Floating top bar */}
      <View style={{ position: 'absolute', top: insets.top + 12, left: SPACE.lg, right: SPACE.lg, flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}>
        <Glass radius={RADII.lg} style={{ flex: 1, minWidth: 0 }}>
          <Pressable
            onPress={() => { setGpsError(null); setSheet('store'); }}
            accessibilityRole="button"
            accessibilityLabel={`Store: ${storeLabel}. Change store`}
            style={{ minHeight: 48, paddingHorizontal: SPACE.md, flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}
          >
            {icon(MapPin, c.greenText, 18)}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text variant="label" numberOfLines={1}>
                {storeLabel}
              </Text>
              <Text variant="tiny" tone={isOffline ? 'amber' : 'muted'} numberOfLines={1}>
                {storeStatus}
              </Text>
            </View>
            {icon(ChevronDown, c.text, 18)}
          </Pressable>
        </Glass>
        <IconButton
          glass
          label="Your account"
          onPress={() => setSheet('account')}
          icon={
            firstName ? (
              <Text variant="bodyStrong" tone="green">
                {firstName[0].toUpperCase()}
              </Text>
            ) : (
              icon(User)
            )
          }
        />
      </View>

      {/* Floating cart bar */}
      {cart.count > 0 ? (
        <Glass radius={RADII.xl} style={{ position: 'absolute', left: SPACE.md, right: SPACE.md, bottom: insets.bottom + 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: SPACE.sm, paddingLeft: SPACE.lg, gap: SPACE.md }}>
            <View style={{ flex: 1 }}>
              <Text variant="tiny" tone="green">
                {cart.count} {cart.count === 1 ? 'item' : 'items'}
                {cart.saved > 0 ? ` · saving ${rupees(cart.saved)}` : ''}
              </Text>
              <Text variant="title" style={{ fontSize: 20, lineHeight: 24 }}>
                {rupees(cart.total)}
              </Text>
            </View>
            <Button label="View cart" size="md" icon={icon(ChevronRight, c.onGreen, 18)} onPress={startShopping} style={{ flexDirection: 'row-reverse' }} />
          </View>
        </Glass>
      ) : null}

      {/* Store picker */}
      <Sheet visible={sheet === 'store'} onClose={() => setSheet(null)} title="Choose your store" subtitle="Prices and offers are set by each store.">
        <Card tone="green" onPress={useLocation} accessibilityLabel="Use my location" style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.md, padding: SPACE.md }}>
          {icon(Navigation, c.greenText)}
          <Text variant="bodyStrong" tone="green" style={{ flex: 1 }}>
            {isSyncingGps ? 'Finding the nearest store…' : 'Use my location'}
          </Text>
        </Card>
        {gpsError ? (
          <Text variant="caption" tone="danger">
            {gpsError}
          </Text>
        ) : null}
        <View>
          {branchList.map((b, i) => {
            const selected = b.name === activeStore;
            const km = storeDistancesKm?.[b.id];
            return (
              <Row
                key={b.id}
                divider={i > 0}
                title={formatCleanStoreName(b.shortName, b.name)}
                detail={`${b.city}${typeof km === 'number' ? ` · ${formatDistanceKm(km)}` : ''}`}
                onPress={() => pickStore(b.name)}
                trailing={selected ? icon(Check, c.greenText) : null}
              />
            );
          })}
        </View>
      </Sheet>

      {/* Account */}
      <Sheet
        visible={sheet === 'account'}
        onClose={() => setSheet(null)}
        title={isSignedIn ? userProfile?.name || 'Your account' : 'Your account'}
        subtitle={isSignedIn ? `+91 ${userProfile?.phone}` : 'Sign in with your mobile number to pay.'}
      >
        <View>
          <Row icon={icon(User)} title={isSignedIn ? 'Profile' : 'Sign in'} onPress={() => { setSheet(null); router.push('/auth'); }} trailing={icon(ChevronRight, c.textMuted)} />
          <Row divider icon={icon(Receipt)} title="Orders and exit passes" onPress={() => { setSheet(null); router.push('/orders'); }} trailing={icon(ChevronRight, c.textMuted)} />
          <Row divider icon={icon(HelpCircle)} title="How it works" onPress={() => setSheet('help')} trailing={icon(ChevronRight, c.textMuted)} />
          <Row divider icon={icon(FileText)} title="Terms, privacy and refunds" onPress={() => { setSheet(null); router.push('/legal'); }} trailing={icon(ChevronRight, c.textMuted)} />
        </View>
        <View style={{ gap: SPACE.sm }}>
          <Text variant="label" tone="muted">
            Appearance
          </Text>
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: 'system', label: 'Automatic' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </View>
        {isSignedIn ? (
          <Row divider icon={icon(LogOut, c.danger)} title="Sign out" danger onPress={() => { logoutUser(); setSheet(null); }} />
        ) : null}
      </Sheet>

      {/* Family cart */}
      <Sheet
        visible={sheet === 'family'}
        onClose={() => setSheet(null)}
        title="Shop together"
        subtitle="Two phones scan into one bill. One person pays."
      >
        {familySession?.isActive ? (
          <>
            <Card tone="surface" style={{ alignItems: 'center', gap: SPACE.xs }}>
              <Text variant="caption" tone="muted">
                Family code
              </Text>
              <Text variant="display" style={{ letterSpacing: 8 }}>
                {familySession.pinCode}
              </Text>
              <Text variant="caption" tone="muted">
                {familySession.hostName} · {familySession.memberName}
              </Text>
            </Card>
            <Button label={cart.count ? 'Continue shopping' : 'Start scanning'} onPress={() => { setSheet(null); startShopping(); }} />
            <Button label="Unlink the second phone" kind="ghost" onPress={() => leaveFamilySession()} />
          </>
        ) : (
          <>
            <Button
              label={familyLoading ? 'Making a code…' : 'Make a family code'}
              loading={familyLoading}
              onPress={async () => {
                setFamilyError(null);
                setFamilyLoading(true);
                const r = await startFamilySession('Family Cart #2');
                setFamilyLoading(false);
                if (!r.ok) setFamilyError(r.error || 'Could not make a code. Try again.');
              }}
            />
            <Text variant="caption" tone="muted" style={{ textAlign: 'center' }}>
              or join with the code from the other phone
            </Text>
            <View style={{ flexDirection: 'row', gap: SPACE.sm }}>
              <TextInput
                value={joinCode}
                onChangeText={(t) => { setJoinCode(t.replace(/\D/g, '').slice(0, 4)); setFamilyError(null); }}
                placeholder="4-digit code"
                placeholderTextColor={c.textMuted}
                keyboardType="number-pad"
                maxLength={4}
                accessibilityLabel="Family code"
                style={{ flex: 1, height: 48, borderRadius: RADII.md, backgroundColor: c.surface, paddingHorizontal: SPACE.lg, color: c.text, fontSize: 18, fontWeight: '800', letterSpacing: 4 }}
              />
              <Button
                label="Join"
                size="md"
                disabled={joinCode.length !== 4 || familyLoading}
                onPress={async () => {
                  setFamilyError(null);
                  setFamilyLoading(true);
                  const r = await joinFamilySession(joinCode);
                  setFamilyLoading(false);
                  if (!r.ok) return setFamilyError(r.error || 'That code did not work. Check it and try again.');
                  setJoinCode('');
                }}
              />
            </View>
          </>
        )}
        {familyError ? (
          <Text variant="caption" tone="danger">
            {familyError}
          </Text>
        ) : null}
      </Sheet>

      {/* How it works */}
      <Sheet visible={sheet === 'help'} onClose={() => setSheet(null)} title="How it works">
        {[
          ['Scan as you shop', 'Point your camera at each barcode as you put it in your basket. Offers apply on their own.'],
          ['Pay on your phone', 'Pay the bill with any UPI app. No queue at the billing counter.'],
          ['Show your exit pass', 'Show the QR code at the exit. The guard may check a few items. It takes seconds.'],
        ].map(([t, d], i) => (
          <View key={t} style={{ flexDirection: 'row', gap: SPACE.md }}>
            <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c.greenSoft, alignItems: 'center', justifyContent: 'center' }}>
              <Text variant="label" tone="green">
                {i + 1}
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text variant="bodyStrong">{t}</Text>
              <Text variant="body" tone="muted">
                {d}
              </Text>
            </View>
          </View>
        ))}
        <Button label="Got it" onPress={() => setSheet(null)} style={{ marginTop: SPACE.sm }} />
      </Sheet>
    </View>
  );
}

function QuickAction({ label, detail, icon, onPress }: { label: string; detail: string; icon: React.ReactNode; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({ flex: 1, borderRadius: RADII.md, backgroundColor: c.surface, padding: SPACE.md, gap: 6, opacity: pressed ? 0.8 : 1 })}
    >
      {icon}
      <View>
        <Text variant="label" numberOfLines={1}>
          {label}
        </Text>
        <Text variant="tiny" tone="muted" numberOfLines={1} style={{ fontWeight: '600' }}>
          {detail}
        </Text>
      </View>
    </Pressable>
  );
}
