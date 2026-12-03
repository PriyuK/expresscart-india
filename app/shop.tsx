import React, { useState, useMemo, useEffect, useCallback, useRef, ComponentRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
  ScrollView,
  ActivityIndicator,
  NativeSyntheticEvent,
  NativeScrollEvent,
} from 'react-native';
import { useRouter } from 'expo-router';
import {
  Camera,
  CameraOff,
  Plus,
  Minus,
  Trash2,
  ShoppingBag,
  Search,
  X,
  WifiOff,
  Users,
  ArrowUp,
} from 'lucide-react-native';
import ScannerView from '../components/ScannerView';
import ProductThumb from '../components/ProductThumb';
import { useCartStore } from '../store/useCartStore';
import { CartWatchEvent } from '../utils/cartWatchCv';
import {
  playScanErrorTone,
  playSuccessBeep,
  unlockScannerAudio,
} from '../utils/scannerAudio';
import {
  STORE_CATEGORIES,
  CATALOG_BY_BARCODE,
  CatalogItem,
  calculateOfflinePromoDiscount,
} from '../data/mockStoreCatalog';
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

const EXPRESS_BASKET_LIMIT = 25;

export default function ShopScreen() {
  const router = useRouter();
  const {
    isDarkMode,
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

  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  const mainScrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [isScanning, setIsScanning] = useState(true);
  const [isRollingSleep, setIsRollingSleep] = useState(false);
  const [activeTab, setActiveTab] = useState<'cart' | 'catalog'>('cart');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [visibleCatalogCount, setVisibleCatalogCount] = useState(30);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogSyncError, setCatalogSyncError] = useState<string | null>(null);
  const [scanBanner, setScanBanner] = useState<{
    type: 'success' | 'error';
    text: string;
    barcode?: string;
    itemName?: string;
    itemPrice?: number;
  } | null>(null);
  const [lastScannedProduct, setLastScannedProduct] = useState<{
    barcode: string;
    name: string;
    storePrice: number;
    packageColorHex?: string;
    packageColorName?: string;
    scannedAt: number;
  } | null>(null);

  const loadCatalog = useCallback(async () => {
    if (isOfflineDeadZone) return;
    const isCurrentlyEmpty = useCartStore.getState().catalogCache.length === 0;
    if (isCurrentlyEmpty) {
      setCatalogLoading(true);
    }
    setCatalogSyncError(null);
    const res = await syncStoreCatalogApi();
    setCatalogLoading(false);
    if (!res.ok && useCartStore.getState().catalogCache.length === 0) {
      setCatalogSyncError(
        res.error || 'Could not reach the store catalog. Check your connection.'
      );
    }
  }, [isOfflineDeadZone, syncStoreCatalogApi]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if (familyPaidExitPass) {
      router.push('/checkout');
    }
  }, [familyPaidExitPass, router]);

  useEffect(() => {
    if (!familySession?.isActive || isOfflineDeadZone) return;
    syncFamilyRoomWithBackend(false).catch(() => {});
    const timer = setInterval(() => {
      syncFamilyRoomWithBackend(false).catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [familySession?.isActive, familySession?.pinCode, isOfflineDeadZone, syncFamilyRoomWithBackend]);

  useEffect(() => {
    setVisibleCatalogCount(30);
  }, [searchQuery, selectedCategory]);

  useEffect(() => {
    if (
      !scanBanner ||
      scanBanner.type !== 'success' ||
      scanBanner.text.startsWith('Checking live')
    ) {
      return;
    }
    const timer = setTimeout(() => {
      setScanBanner(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [scanBanner]);

  const catalogByBarcode = useMemo(() => {
    const map: Record<string, CatalogItem> = { ...CATALOG_BY_BARCODE };
    catalogCache.forEach((p) => {
      map[p.barcode] = p;
    });
    return map;
  }, [catalogCache]);

  const handleBarcodeScan = async (barcode: string) => {
    const clean = String(barcode || '').trim();
    if (!clean) return;
    unlockScannerAudio();
    setIsRollingSleep(false);

    const existingCached = useCartStore
      .getState()
      .catalogCache.find((p) => p.barcode === clean);
    const hasVerifiedCachedPrice =
      Boolean(existingCached?.priceSource) &&
      existingCached?.priceSource !== 'ESTIMATED';

    let ok = false;
    let resolvedSource = existingCached?.priceSource || 'LOCAL_CACHE';

    if (hasVerifiedCachedPrice) {
      ok = addItemByBarcode(clean);
    } else {
      setScanBanner({
        type: 'success',
        text: `Checking live product & price APIs for ${clean}...`,
      });
      const liveRes = await lookupAndAddBarcodeLive(clean);
      ok = liveRes.ok;
      resolvedSource =
        liveRes.product?.priceSource || liveRes.source || 'OPEN_FACTS_LIVE';
    }

    if (ok) {
      const added = useCartStore.getState().lastScannedItem;
      const cat = added
        ? useCartStore.getState().catalogCache.find((p) => p.barcode === added.barcode) ||
          catalogByBarcode[added.barcode]
        : undefined;
      if (added) {
        setLastScannedProduct({
          barcode: added.barcode,
          name: added.name,
          storePrice: added.storePrice,
          packageColorHex: added.packageColorHex || cat?.packageColorHex,
          packageColorName: added.packageColorName || cat?.packageColorName,
          scannedAt: Date.now(),
        });
      }
      const priceHint =
        resolvedSource === 'ESTIMATED'
          ? ' (est. price)'
          : resolvedSource === 'OPEN_PRICES_INR' ||
            resolvedSource === 'LIVE_SHOPPING_INR' ||
            resolvedSource === 'STORE_POS'
          ? ' (live price)'
          : '';
      setScanBanner({
        type: 'success',
        barcode: added?.barcode || clean,
        itemName: added?.name ?? clean,
        itemPrice: added?.storePrice,
        text: `Added ${added?.name ?? clean} · ₹${added?.storePrice ?? ''}${
          added && added.quantity > 1 ? ` (Qty ${added.quantity})` : ''
        }${priceHint}`,
      });
    } else {
      playScanErrorTone();
      setScanBanner({
        type: 'error',
        text: `Barcode ${clean} could not be matched — hold closer or ask store staff to add it`,
      });
    }
  };

  const handleCartWatchEvent = (event: CartWatchEvent) => {
    if (event.type === 'CAMERA_COVERED') {
      setScanBanner({
        type: 'error',
        text: 'Camera looks covered — keep lens clear while scanning',
      });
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
      // Silent anti-swap telemetry saved onto order for Exit Gate inspection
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

  const activeSlotItems = activeCartSlot === 1 ? items : familySecondaryItems;
  const combinedItems = getCombinedCartItems();

  const qtyByBarcode = useMemo(() => {
    const map: Record<string, number> = {};
    activeSlotItems.forEach((i) => {
      map[i.barcode] = i.quantity;
    });
    return map;
  }, [activeSlotItems]);

  const filteredCatalog = useMemo(() => {
    return catalogCache.filter((item) => {
      const matchesCat =
        selectedCategory === 'All' || item.category === selectedCategory;
      const q = searchQuery.trim().toLowerCase();
      if (!q) return matchesCat;
      return (
        matchesCat &&
        (item.name.toLowerCase().includes(q) ||
          item.brand.toLowerCase().includes(q) ||
          item.barcode.includes(q) ||
          item.category.toLowerCase().includes(q))
      );
    });
  }, [catalogCache, searchQuery, selectedCategory]);

  const paginatedCatalog = useMemo(
    () => filteredCatalog.slice(0, visibleCatalogCount),
    [filteredCatalog, visibleCatalogCount]
  );

  const handleMainScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    const scrolledPastScanner = contentOffset.y > 170;
    setShowScrollTop((prev) => (prev === scrolledPastScanner ? prev : scrolledPastScanner));

    if (activeTab !== 'catalog' || visibleCatalogCount >= filteredCatalog.length) {
      return;
    }
    if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 320) {
      setVisibleCatalogCount((c) => Math.min(filteredCatalog.length, c + 30));
    }
  };

  const scrollToScannerTop = () => {
    mainScrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  const cart1Count = items.reduce((sum, i) => sum + i.quantity, 0);
  const cart2Count = familySecondaryItems.reduce((sum, i) => sum + i.quantity, 0);
  const totalItemCount = cart1Count + cart2Count;

  const rawStorePrice = combinedItems.reduce(
    (sum, i) => sum + i.storePrice * i.quantity,
    0
  );
  const totalMrp = combinedItems.reduce((sum, i) => sum + i.mrp * i.quantity, 0);
  const totalPromoDiscount = combinedItems.reduce((sum, i) => {
    const cat = catalogByBarcode[i.barcode];
    const { promoDiscount } = calculateOfflinePromoDiscount(
      { storePrice: i.storePrice, offerType: i.offerType || cat?.offerType },
      i.quantity
    );
    return sum + promoDiscount;
  }, 0);

  const totalPrice = Math.max(0, rawStorePrice - totalPromoDiscount);
  const totalSavings = totalMrp - totalPrice;
  const isOverExpressLimit = totalItemCount > EXPRESS_BASKET_LIMIT;
  const hasFloatingNotices = Boolean(
    unscannedDropAlert || duplicateFamilyAlert || scanBanner
  );

  return (
    <View style={styles.screen}>
      <ScrollView
        ref={mainScrollRef}
        style={styles.mainScroll}
        contentContainerStyle={styles.mainScrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={100}
        onScroll={handleMainScroll}
      >
        {/* Calm Offline Notice — only when offline */}
        {isOfflineDeadZone && (
          <View style={styles.offlineBanner}>
            <WifiOff
              size={ICON.size}
              color={COLORS.textSecondary}
              strokeWidth={ICON.strokeWidth}
            />
            <Text style={styles.offlineBannerText}>
              Offline mode · Prices and deals still work
            </Text>
          </View>
        )}

        {/* Top Viewfinder Section — always open and full-size */}
        <View style={styles.scannerSection}>
          <ScannerView
            onScan={handleBarcodeScan}
            isScanning={isScanning}
            isRollingSleep={isRollingSleep}
            onWakeScanner={() => setIsRollingSleep(false)}
            cartTotalPrice={totalPrice}
            cartItemCount={totalItemCount}
            enableCartWatch={true}
            lastScannedProduct={lastScannedProduct}
            onCartWatchEvent={handleCartWatchEvent}
          />

          <TouchableOpacity
            style={styles.cameraToggleBtn}
            onPress={() => setIsScanning((prev) => !prev)}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel={isScanning ? 'Pause camera' : 'Resume camera'}
          >
            {isScanning ? (
              <CameraOff
                size={ICON.size}
                color={COLORS.textPrimary}
                strokeWidth={ICON.strokeWidth}
              />
            ) : (
              <Camera
                size={ICON.size}
                color={COLORS.accent}
                strokeWidth={ICON.strokeWidth}
              />
            )}
          </TouchableOpacity>
        </View>

        {familySession?.isActive && (
          <View style={styles.familyStrip}>
            <View style={styles.cartSlotTabs}>
              <TouchableOpacity
                style={[
                  styles.cartSlotPill,
                  activeCartSlot === 1 && styles.cartSlotPillActive,
                ]}
                onPress={() => setActiveCartSlot(1)}
              >
                <Text
                  style={[
                    styles.cartSlotText,
                    activeCartSlot === 1 && styles.cartSlotTextActive,
                  ]}
                >
                  My cart ({cart1Count})
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.cartSlotPill,
                  activeCartSlot === 2 && styles.cartSlotPillActive,
                ]}
                onPress={() => setActiveCartSlot(2)}
              >
                <Text
                  style={[
                    styles.cartSlotText,
                    activeCartSlot === 2 && styles.cartSlotTextActive,
                  ]}
                >
                  Family ({cart2Count})
                </Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.familyCodeCaption}>
              Live sync · PIN {familySession.pinCode}
            </Text>
          </View>
        )}

        {isOverExpressLimit && (
          <View style={styles.noticeBar}>
            <Text style={styles.noticeBarText} numberOfLines={1}>
              {totalItemCount} items in cart · Quick check at exit gate
            </Text>
          </View>
        )}

        {/* Navigation Strip: Your cart vs Browse items */}
        <View style={styles.topControlStrip}>
          <View style={styles.segmentedTabs}>
            <TouchableOpacity
              style={[
                styles.tabBtn,
                activeTab === 'cart' && styles.tabBtnActive,
              ]}
              onPress={() => setActiveTab('cart')}
              activeOpacity={0.8}
            >
              <Text
                style={[
                  styles.tabBtnText,
                  activeTab === 'cart' && styles.tabBtnTextActive,
                ]}
              >
                Your cart ({activeSlotItems.length})
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.tabBtn,
                activeTab === 'catalog' && styles.tabBtnActive,
              ]}
              onPress={() => setActiveTab('catalog')}
              activeOpacity={0.8}
            >
              <Text
                style={[
                  styles.tabBtnText,
                  activeTab === 'catalog' && styles.tabBtnTextActive,
                ]}
              >
                Browse items ({catalogCache.length})
              </Text>
            </TouchableOpacity>
          </View>

          {totalItemCount > 0 && (
            <TouchableOpacity
              onPress={clearCart}
              style={styles.clearBtn}
              activeOpacity={0.7}
              accessibilityLabel="Clear cart"
            >
              <Trash2
                size={ICON.size}
                color={COLORS.textSecondary}
                strokeWidth={ICON.strokeWidth}
              />
            </TouchableOpacity>
          )}
        </View>

        {/* TAB 1: YOUR CART */}
        {activeTab === 'cart' ? (
          activeSlotItems.length === 0 ? (
            <View style={styles.emptyCartBox}>
              <View style={styles.emptyIconCircle}>
                <ShoppingBag
                  size={ICON.size}
                  color={COLORS.textSecondary}
                  strokeWidth={ICON.strokeWidth}
                />
              </View>
              <Text style={styles.emptyCartTitle}>Your cart is empty</Text>
              <Text style={styles.emptyCartSub}>
                Scan a product barcode above or browse items in the store.
              </Text>
              <TouchableOpacity
                style={styles.browseLinkBtn}
                onPress={() => setActiveTab('catalog')}
                activeOpacity={0.75}
              >
                <Text style={styles.browseLinkText}>Browse items</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.itemsListSection}>
              {activeSlotItems.map((item) => {
                const catalogInfo = catalogByBarcode[item.barcode];
                const unit =
                  item.unit || catalogInfo?.unit || `${item.weightGrams} g`;

                const { promoDiscount, promoAppliedText, upsellHint } =
                  calculateOfflinePromoDiscount(
                    {
                      storePrice: item.storePrice,
                      offerType: item.offerType || catalogInfo?.offerType,
                    },
                    item.quantity
                  );

                const lineTotal =
                  item.storePrice * item.quantity - promoDiscount;
                const lineMrp = item.mrp * item.quantity;
                const lineSaving = Math.max(0, lineMrp - lineTotal);

                return (
                  <View
                    key={`${item.cartSlot || 1}-${item.barcode}`}
                    style={styles.itemCard}
                  >
                    <ProductThumb
                      barcode={item.barcode}
                      imageUrl={item.imageUrl || catalogInfo?.imageUrl}
                      brand={item.brand || catalogInfo?.brand}
                      name={item.name}
                      size={56}
                      colors={COLORS}
                      backgroundColor={COLORS.background}
                    />

                    <View style={styles.itemInfo}>
                      <Text style={styles.itemName} numberOfLines={2}>
                        {item.name}
                      </Text>
                      <Text style={styles.itemWeight}>
                        {unit}
                        {(item.priceSource || catalogInfo?.priceSource) === 'ESTIMATED'
                          ? ' · Est. price'
                          : ''}
                      </Text>

                      <View style={styles.itemPriceRow}>
                        <Text style={styles.itemPrice}>₹{lineTotal}</Text>
                        {lineMrp > lineTotal && (
                          <Text style={styles.itemOldPrice}>₹{lineMrp}</Text>
                        )}
                        {lineSaving > 0 && (
                          <View style={styles.discountTag}>
                            <Text style={styles.discountTagText}>
                              ₹{lineSaving} off
                            </Text>
                          </View>
                        )}
                      </View>

                      {(promoAppliedText || upsellHint) && (
                        <Text style={styles.dealHint} numberOfLines={1}>
                          {promoAppliedText || upsellHint}
                        </Text>
                      )}
                    </View>

                    <View style={styles.qtyStepper}>
                      <TouchableOpacity
                        style={styles.qtyTouch}
                        onPress={() =>
                          decrementItem(item.barcode, activeCartSlot)
                        }
                      >
                        <Minus
                          size={ICON.size}
                          color={COLORS.textPrimary}
                          strokeWidth={ICON.strokeWidth}
                        />
                      </TouchableOpacity>
                      <Text style={styles.qtyValue}>{item.quantity}</Text>
                      <TouchableOpacity
                        style={styles.qtyTouch}
                        onPress={() =>
                          incrementItem(item.barcode, activeCartSlot)
                        }
                      >
                        <Plus
                          size={ICON.size}
                          color={COLORS.textPrimary}
                          strokeWidth={ICON.strokeWidth}
                        />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
            </View>
          )
        ) : (
          /* TAB 2: BROWSE ITEMS */
          <View>
            <View style={styles.searchBarRow}>
              <Search
                size={ICON.size}
                color={COLORS.textSecondary}
                strokeWidth={ICON.strokeWidth}
              />
              <TextInput
                style={styles.searchInput}
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Search items..."
                placeholderTextColor={COLORS.textSecondary}
              />
              {searchQuery.length > 0 && (
                <TouchableOpacity
                  style={styles.noticeDismiss}
                  onPress={() => setSearchQuery('')}
                >
                  <X
                    size={ICON.size}
                    color={COLORS.textSecondary}
                    strokeWidth={ICON.strokeWidth}
                  />
                </TouchableOpacity>
              )}
            </View>

            <View style={styles.categoryScrollWrapper}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.categoryScroll}
              >
                {STORE_CATEGORIES.map((cat) => {
                  const active = cat === selectedCategory;
                  return (
                    <TouchableOpacity
                      key={cat}
                      style={[styles.catPill, active && styles.catPillActive]}
                      onPress={() => setSelectedCategory(cat)}
                      activeOpacity={0.8}
                    >
                      <Text
                        style={[
                          styles.catPillText,
                          active && styles.catPillTextActive,
                        ]}
                      >
                        {cat}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            <View style={styles.itemsListSection}>
              {paginatedCatalog.length === 0 ? (
                <View style={styles.emptyCartBox}>
                  {catalogLoading ? (
                    <>
                      <ActivityIndicator
                        size="small"
                        color={COLORS.accent}
                        style={{ marginBottom: SPACING.sm }}
                      />
                      <Text style={styles.emptyCartTitle}>
                        Loading store items...
                      </Text>
                      <Text style={styles.emptyCartSub}>
                        Syncing live products and prices for this store.
                      </Text>
                    </>
                  ) : catalogCache.length === 0 ? (
                    <>
                      <Text style={styles.emptyCartTitle}>
                        Couldn&apos;t load store items
                      </Text>
                      <Text style={styles.emptyCartSub}>
                        {catalogSyncError ||
                          'Check your internet connection and try again.'}
                      </Text>
                      <TouchableOpacity
                        style={styles.browseLinkBtn}
                        onPress={() => void loadCatalog()}
                        activeOpacity={0.8}
                      >
                        <Text style={styles.browseLinkText}>Reload items</Text>
                      </TouchableOpacity>
                    </>
                  ) : (
                    <>
                      <Text style={styles.emptyCartTitle}>
                        No matching items
                      </Text>
                      <Text style={styles.emptyCartSub}>
                        Try another search term or switch category.
                      </Text>
                    </>
                  )}
                </View>
              ) : (
                paginatedCatalog.map((item) => {
                  const qty = qtyByBarcode[item.barcode] || 0;
                  const unitSave = Math.max(0, item.mrp - item.storePrice);

                  return (
                    <View key={item.barcode} style={styles.itemCard}>
                      <ProductThumb
                        barcode={item.barcode}
                        imageUrl={item.imageUrl}
                        brand={item.brand}
                        name={item.name}
                        size={56}
                        colors={COLORS}
                        backgroundColor={COLORS.background}
                      />

                      <View style={styles.itemInfo}>
                        <Text style={styles.itemName} numberOfLines={2}>
                          {item.name}
                        </Text>
                        <Text style={styles.itemWeight}>
                          {item.unit} · {item.aisle}
                          {item.priceSource === 'ESTIMATED' ? ' · Est. price' : ''}
                        </Text>

                        <View style={styles.itemPriceRow}>
                          <Text style={styles.itemPrice}>
                            ₹{item.storePrice}
                          </Text>
                          {item.mrp > item.storePrice && (
                            <Text style={styles.itemOldPrice}>₹{item.mrp}</Text>
                          )}
                          {unitSave > 0 && (
                            <View style={styles.discountTag}>
                              <Text style={styles.discountTagText}>
                                ₹{unitSave} off
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>

                      {qty === 0 ? (
                        <TouchableOpacity
                          style={styles.addBtn}
                          onPress={() => handleBarcodeScan(item.barcode)}
                          activeOpacity={0.8}
                        >
                          <Text style={styles.addBtnText}>Add</Text>
                        </TouchableOpacity>
                      ) : (
                        <View style={styles.qtyStepper}>
                          <TouchableOpacity
                            style={styles.qtyTouch}
                            onPress={() =>
                              decrementItem(item.barcode, activeCartSlot)
                            }
                          >
                            <Minus
                              size={ICON.size}
                              color={COLORS.textPrimary}
                              strokeWidth={ICON.strokeWidth}
                            />
                          </TouchableOpacity>
                          <Text style={styles.qtyValue}>{qty}</Text>
                          <TouchableOpacity
                            style={styles.qtyTouch}
                            onPress={() =>
                              incrementItem(item.barcode, activeCartSlot)
                            }
                          >
                            <Plus
                              size={ICON.size}
                              color={COLORS.textPrimary}
                              strokeWidth={ICON.strokeWidth}
                            />
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>
                  );
                })
              )}

              {visibleCatalogCount < filteredCatalog.length && (
                <TouchableOpacity
                  style={styles.showMoreBtn}
                  onPress={() =>
                    setVisibleCatalogCount((c) =>
                      Math.min(filteredCatalog.length, c + 40)
                    )
                  }
                  activeOpacity={0.82}
                >
                  <Text style={styles.showMoreBtnText}>
                    Show more ({filteredCatalog.length - visibleCatalogCount} remaining)
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}
      </ScrollView>

      {/* Floating non-crushing notices above checkout footer */}
        {(unscannedDropAlert || duplicateFamilyAlert || scanBanner) && (
          <View style={styles.floatingNoticeStack} pointerEvents="box-none">
            {unscannedDropAlert && (
              <View style={styles.floatingNoticeCard}>
                <Text style={styles.noticeBarText} numberOfLines={2}>
                  Item placed in cart? Scan its barcode to add it.
                </Text>
                <TouchableOpacity
                  style={styles.noticeDismiss}
                  onPress={() => resolveUnscannedDropAlert()}
                >
                  <X
                    size={ICON.size}
                    color={COLORS.textSecondary}
                    strokeWidth={ICON.strokeWidth}
                  />
                </TouchableOpacity>
              </View>
            )}

            {duplicateFamilyAlert && (
              <View style={styles.floatingNoticeCard}>
                <Users
                  size={ICON.size}
                  color={COLORS.textSecondary}
                  strokeWidth={ICON.strokeWidth}
                />
                <Text style={styles.noticeBarText} numberOfLines={2}>
                  {duplicateFamilyAlert}
                </Text>
                <TouchableOpacity
                  style={styles.noticeDismiss}
                  onPress={clearDuplicateFamilyAlert}
                >
                  <X
                    size={ICON.size}
                    color={COLORS.textSecondary}
                    strokeWidth={ICON.strokeWidth}
                  />
                </TouchableOpacity>
              </View>
            )}

            {scanBanner && (
              <View
                style={[
                  styles.floatingScanToast,
                  scanBanner.type === 'error' && styles.floatingScanToastError,
                ]}
              >
                <Text
                  style={[
                    styles.scanToastText,
                    scanBanner.type === 'error' && { color: COLORS.danger },
                  ]}
                  numberOfLines={2}
                >
                  {scanBanner.text}
                </Text>
                {scanBanner.type === 'success' && scanBanner.barcode ? (
                  <View style={styles.toastActionsRow}>
                    <TouchableOpacity
                      style={styles.toastPlusBtn}
                      onPress={() => {
                        const code = scanBanner.barcode!;
                        incrementItem(code, activeCartSlot);
                        playSuccessBeep();
                        const state = useCartStore.getState();
                        const list =
                          activeCartSlot === 1
                            ? state.items
                            : state.familySecondaryItems;
                        const updated = list.find((i) => i.barcode === code);
                        if (updated) {
                          setScanBanner({
                            ...scanBanner,
                            text: `${updated.name} · Qty ${updated.quantity} (₹${
                              updated.storePrice * updated.quantity
                            })`,
                          });
                        }
                      }}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.toastPlusText}>+1</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.toastUndoBtn}
                      onPress={() => {
                        decrementItem(scanBanner.barcode!, activeCartSlot);
                        setScanBanner(null);
                      }}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.toastUndoText}>Undo</Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
                <TouchableOpacity
                  style={styles.noticeDismiss}
                  onPress={() => setScanBanner(null)}
                >
                  <X
                    size={ICON.size}
                    color={COLORS.textSecondary}
                    strokeWidth={ICON.strokeWidth}
                  />
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}

        {showScrollTop && (
          <TouchableOpacity
            style={[
              styles.scrollTopBtn,
              { bottom: hasFloatingNotices ? 128 : 72 },
            ]}
            onPress={scrollToScannerTop}
            activeOpacity={0.85}
          >
            <ArrowUp
              size={16}
              color={COLORS.white}
              strokeWidth={ICON.strokeWidth}
            />
            <Text style={styles.scrollTopBtnText}>Scanner</Text>
          </TouchableOpacity>
        )}

        {/* Compact Single-Row Action Footer */}
        <View style={styles.footerBar}>
          <View style={styles.footerLeftCol}>
            <Text style={styles.footerTotalText}>₹{totalPrice}</Text>
            <Text style={styles.footerSummaryText} numberOfLines={1}>
              {totalItemCount} {totalItemCount === 1 ? 'item' : 'items'}
              {totalSavings > 0 ? ` · Save ₹${totalSavings}` : ''}
            </Text>
          </View>

          <TouchableOpacity
            style={[
              styles.compactCheckoutBtn,
              totalItemCount === 0 && styles.primaryButtonDisabled,
            ]}
            disabled={totalItemCount === 0}
            onPress={() => router.push('/checkout')}
            activeOpacity={0.88}
          >
            <Text style={styles.compactCheckoutBtnLabel}>
              {totalItemCount > 0 ? 'Checkout' : 'Scan items'}
            </Text>
          </TouchableOpacity>
        </View>
    </View>
  );
}

const createStyles = (COLORS: ThemeColors) => StyleSheet.create({
  screen: {
    flex: 1,
    position: 'relative',
    backgroundColor: COLORS.background,
  },
  mainScroll: {
    flex: 1,
    minHeight: 0,
  },
  mainScrollContent: {
    flexGrow: 1,
    paddingBottom: 80,
  },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surface,
    paddingHorizontal: SPACING.page,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  offlineBannerText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    flex: 1,
  },
  scannerSection: {
    height: 232,
    position: 'relative',
    backgroundColor: COLORS.surface,
  },
  cameraToggleBtn: {
    position: 'absolute',
    top: SPACING.sm,
    right: SPACING.page,
    width: TOUCH_TARGET.min,
    height: TOUCH_TARGET.min,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noticeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surface,
    paddingHorizontal: SPACING.page,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  noticeBarText: {
    flex: 1,
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  noticeDismiss: {
    width: TOUCH_TARGET.min,
    height: TOUCH_TARGET.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanToast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.xs,
    backgroundColor: COLORS.discountBg,
    paddingLeft: SPACING.page,
    paddingRight: SPACING.xs,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  scanToastText: {
    flex: 1,
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.discountText,
  },
  toastActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toastPlusBtn: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 5,
    borderRadius: RADIUS.card,
  },
  toastPlusText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.white,
  },
  toastUndoBtn: {
    backgroundColor: COLORS.background,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 5,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    borderColor: COLORS.divider,
  },
  toastUndoText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.danger,
  },
  familyStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.page,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  cartSlotTabs: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  cartSlotPill: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.surface,
  },
  cartSlotPillActive: {
    backgroundColor: COLORS.discountBg,
  },
  cartSlotText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  cartSlotTextActive: {
    color: COLORS.accent,
    fontWeight: TYPOGRAPHY.weightSemibold,
  },
  familyCodeCaption: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  topControlStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.page,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
    gap: SPACING.sm,
  },
  segmentedTabs: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    padding: SPACING.xs,
    flex: 1,
  },
  tabBtn: {
    flex: 1,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: SPACING.sm,
  },
  tabBtnActive: {
    backgroundColor: COLORS.background,
  },
  tabBtnText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  tabBtnTextActive: {
    color: COLORS.textPrimary,
    fontWeight: TYPOGRAPHY.weightSemibold,
  },
  clearBtn: {
    width: TOUCH_TARGET.min,
    height: TOUCH_TARGET.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCartBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.section,
  },
  emptyIconCircle: {
    width: 48,
    height: 48,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.md,
  },
  emptyCartTitle: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
    marginBottom: SPACING.xs,
  },
  emptyCartSub: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: SPACING.page,
  },
  browseLinkBtn: {
    minHeight: TOUCH_TARGET.min,
    paddingHorizontal: SPACING.page,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  browseLinkText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.accent,
  },
  itemsListSection: {
    padding: SPACING.page,
    gap: SPACING.md,
  },
  showMoreBtn: {
    minHeight: TOUCH_TARGET.min,
    backgroundColor: COLORS.tagBg,
    borderRadius: RADIUS.card,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.page,
  },
  showMoreBtnText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.accent,
  },
  floatingNoticeStack: {
    position: 'absolute',
    left: SPACING.md,
    right: SPACING.md,
    bottom: 68,
    zIndex: 30,
    gap: SPACING.xs,
  },
  floatingNoticeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    borderColor: COLORS.divider,
    paddingLeft: SPACING.md,
    paddingRight: SPACING.xs,
  },
  floatingScanToast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.xs,
    backgroundColor: COLORS.discountBg,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    borderColor: COLORS.divider,
    paddingLeft: SPACING.md,
    paddingRight: SPACING.xs,
  },
  floatingScanToastError: {
    backgroundColor: COLORS.dangerBg,
  },
  itemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    padding: SPACING.md,
    gap: SPACING.md,
  },
  itemThumb: {
    width: 56,
    height: 56,
    borderRadius: RADIUS.card,
    backgroundColor: COLORS.background,
  },
  itemInfo: {
    flex: 1,
    minWidth: 0,
  },
  itemName: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textPrimary,
    marginBottom: 2,
  },
  itemWeight: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    marginBottom: SPACING.xs,
  },
  itemPriceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    flexWrap: 'wrap',
  },
  itemPrice: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
  },
  itemOldPrice: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    textDecorationLine: 'line-through',
  },
  discountTag: {
    backgroundColor: COLORS.discountBg,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 2,
    borderRadius: RADIUS.card,
  },
  discountTagText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.discountText,
  },
  dealHint: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.accent,
    marginTop: SPACING.xs,
  },
  qtyStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.card,
  },
  qtyTouch: {
    width: 36,
    height: TOUCH_TARGET.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyValue: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
    minWidth: 20,
    textAlign: 'center',
  },
  addBtn: {
    minHeight: TOUCH_TARGET.min,
    paddingHorizontal: SPACING.page,
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addBtnText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.accent,
  },
  catalogBrowserWrapper: {
    flex: 1,
    minHeight: 0,
  },
  searchBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surface,
    marginHorizontal: SPACING.page,
    marginTop: SPACING.md,
    paddingLeft: SPACING.md,
    borderRadius: RADIUS.card,
    minHeight: TOUCH_TARGET.min,
  },
  searchInput: {
    flex: 1,
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textPrimary,
    paddingVertical: SPACING.sm,
  },
  categoryScrollWrapper: {
    paddingVertical: SPACING.sm,
  },
  categoryScroll: {
    paddingHorizontal: SPACING.page,
    gap: SPACING.sm,
  },
  catPill: {
    minHeight: 36,
    paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.card,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  catPillActive: {
    backgroundColor: COLORS.discountBg,
  },
  catPillText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  catPillTextActive: {
    color: COLORS.accent,
    fontWeight: TYPOGRAPHY.weightSemibold,
  },
  footerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.background,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    paddingHorizontal: SPACING.page,
    paddingVertical: SPACING.sm,
    gap: SPACING.md,
  },
  footerLeftCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  footerSummaryText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  footerTotalText: {
    fontFamily: FONTS.sans,
    fontSize: 18,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
    lineHeight: 22,
  },
  compactCheckoutBtn: {
    height: 40,
    minWidth: 132,
    paddingHorizontal: SPACING.page,
    backgroundColor: COLORS.accent,
    borderRadius: RADIUS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonDisabled: {
    opacity: 0.45,
  },
  compactCheckoutBtnLabel: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.white,
  },
  scrollTopBtn: {
    position: 'absolute',
    right: SPACING.page,
    zIndex: 35,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    backgroundColor: COLORS.accent,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.md,
    height: 36,
  },
  scrollTopBtnText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.white,
  },
});
