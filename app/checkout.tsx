import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import * as ExpoLinking from 'expo-linking';
import QRCode from 'react-native-qrcode-svg';
import {
  Printer,
  Clock,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react-native';
import {
  useCartStore,
  ExitPassPayload,
  COUNTER_CHECKOUT_TRUST_THRESHOLD,
  computeInternalCheckoutTrustDelta,
} from '../store/useCartStore';
import {
  computeGstBreakdown,
  formatGstSlabLabel,
  shareOrPrintGstInvoice,
} from '../utils/gstInvoice';
import {
  callRazorpayApi,
  buildRazorpayCheckoutPageUrl,
} from '../utils/apiClient';
import { openRazorpayCheckoutModal } from '../utils/razorpayCheckout';
import {
  CATALOG_BY_BARCODE,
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
  formatCleanStoreName,
  buildCompactExitPassQrString,
} from '../theme/tokens';
import ProductThumb from '../components/ProductThumb';

type PaymentOutcomeState =
  | null
  | {
      status: 'pending';
      orderId: string;
      razorpayOrderId: string;
      amountRupees: number;
      message: string;
    }
  | {
      status: 'failed';
      orderId?: string;
      razorpayOrderId?: string;
      amountRupees: number;
      reason: string;
    };

const MERCHANT_NAME = 'ExpressCart India Retail';

export default function CheckoutScreen() {
  const router = useRouter();
  const {
    isDarkMode,
    userProfile,
    sessionToken,
    activeStore,
    stores,
    catalogCache,
    items,
    familySecondaryItems,
    familySession,
    familyPaidExitPass,
    clearFamilyPaidExitPass,
    syncFamilyRoomWithBackend,
    leaveFamilySession,
    isOfflineDeadZone,
    securityFlags,
    swappedUnpaidBarcodesInBasket,
    getCombinedCartItems,
    generateExitPass,
    recordVerifiedExitPass,
    clearCart,
  } = useCartStore();

  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  const [exitPass, setExitPass] = useState<ExitPassPayload | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [pendingRazorpayOrder, setPendingRazorpayOrder] = useState<{
    order_id: string;
    amount: number;
    currency: string;
    key_id: string;
    internal_order_id: string;
    cartSignature: string;
  } | null>(null);
  const [invoiceFeedback, setInvoiceFeedback] = useState(false);
  const [paymentOutcome, setPaymentOutcome] = useState<PaymentOutcomeState>(null);
  const [checkingPendingStatus, setCheckingPendingStatus] = useState(false);
  const [pendingPollCount, setPendingPollCount] = useState(0);

  const combinedItems = getCombinedCartItems();
  const cart1Count = items.reduce((sum, i) => sum + i.quantity, 0);
  const cart2Count = familySecondaryItems.reduce((sum, i) => sum + i.quantity, 0);
  const cart1Weight = items.reduce((sum, i) => sum + i.weightGrams * i.quantity, 0);
  const cart2Weight = familySecondaryItems.reduce(
    (sum, i) => sum + i.weightGrams * i.quantity,
    0
  );

  const totalItemCount = cart1Count + cart2Count;
  const rawStoreTotal = combinedItems.reduce(
    (sum, i) => sum + i.storePrice * i.quantity,
    0
  );
  const totalMrp = combinedItems.reduce((sum, i) => sum + i.mrp * i.quantity, 0);
  const promoSavings = combinedItems.reduce((sum, i) => {
    const cat = CATALOG_BY_BARCODE[i.barcode];
    const { promoDiscount } = calculateOfflinePromoDiscount(
      { storePrice: i.storePrice, offerType: i.offerType || cat?.offerType },
      i.quantity
    );
    return sum + promoDiscount;
  }, 0);

  const totalPrice = Math.max(0, rawStoreTotal - promoSavings);
  const totalSavings = totalMrp - totalPrice;
  const totalWeightGrams = cart1Weight + cart2Weight;
  const includedGst = Math.round(totalPrice * 0.09);

  // Internal routing check — never displayed numerically to customer
  const effectiveTrustScore = Math.max(
    0,
    Math.min(
      100,
      (userProfile?.trustScore ?? 95) +
        computeInternalCheckoutTrustDelta(
          securityFlags,
          swappedUnpaidBarcodesInBasket.length
        )
    )
  );
  const isForcedCounterCheckout =
    effectiveTrustScore < COUNTER_CHECKOUT_TRUST_THRESHOLD;

  const checkPendingOrderStatus = useCallback(
    async (
      razorpayOrderId: string,
      internalOrderId?: string,
      amountRupees?: number
    ): Promise<'PAID' | 'FAILED' | 'PENDING'> => {
      if (!razorpayOrderId) return 'PENDING';
      setCheckingPendingStatus(true);
      try {
        const res = await callRazorpayApi<{
          ok: boolean;
          order_id: string;
          payments?: Array<{
            id?: string;
            status?: string;
            error_description?: string;
          }>;
          exitPass?: ExitPassPayload;
        }>(`/api/order-status/${encodeURIComponent(razorpayOrderId)}`, {
          method: 'GET',
        });

        if (res.ok && res.data?.exitPass?.paymentStatus === 'PAID') {
          setPaymentOutcome(null);
          setPendingRazorpayOrder(null);
          recordVerifiedExitPass(res.data.exitPass);
          setExitPass(res.data.exitPass);
          return 'PAID';
        }

        const payments = res.data?.payments || [];
        const hasCapturedOrActive = payments.some((p) =>
          ['captured', 'authorized', 'created'].includes(String(p?.status || ''))
        );
        const failedPayment = payments.find((p) => p?.status === 'failed');

        if (
          res.data?.exitPass?.paymentStatus === 'FAILED' ||
          (failedPayment && !hasCapturedOrActive)
        ) {
          setPaymentOutcome({
            status: 'failed',
            orderId: internalOrderId || res.data?.exitPass?.orderId,
            razorpayOrderId,
            amountRupees: amountRupees ?? totalPrice,
            reason:
              failedPayment?.error_description ||
              'Your bank or UPI app declined the payment. No amount was captured.',
          });
          return 'FAILED';
        }

        return 'PENDING';
      } finally {
        setCheckingPendingStatus(false);
      }
    },
    [recordVerifiedExitPass, totalPrice]
  );

  useEffect(() => {
    if (familyPaidExitPass && !exitPass) {
      setPendingRazorpayOrder(null);
      setPaymentOutcome(null);
      setIsProcessingPayment(false);
      setExitPass(familyPaidExitPass);
    }
  }, [familyPaidExitPass, exitPass]);

  useEffect(() => {
    if (!familySession?.isActive || exitPass || isOfflineDeadZone) {
      return;
    }
    syncFamilyRoomWithBackend(false).catch(() => {});
    const timer = setInterval(() => {
      syncFamilyRoomWithBackend(false).catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [
    familySession?.isActive,
    familySession?.pinCode,
    exitPass,
    isOfflineDeadZone,
    syncFamilyRoomWithBackend,
  ]);

  useEffect(() => {
    if (paymentOutcome?.status !== 'pending' || pendingPollCount >= 10) {
      return;
    }

    const timer = setTimeout(() => {
      setPendingPollCount((c) => c + 1);
      void checkPendingOrderStatus(
        paymentOutcome.razorpayOrderId,
        paymentOutcome.orderId,
        paymentOutcome.amountRupees
      );
    }, 4000);

    return () => clearTimeout(timer);
  }, [paymentOutcome, pendingPollCount, checkPendingOrderStatus]);

  const handlePayNow = async () => {
    setWalletError(null);
    setPaymentOutcome(null);

    if (totalItemCount === 0) {
      router.push('/shop');
      return;
    }

    if (isForcedCounterCheckout) {
      const generated = generateExitPass('Pay at Counter', {
        requiresCounterCheckout: true,
      });
      setExitPass(generated);
      return;
    }

    if (!sessionToken || !userProfile?.isVerified) {
      router.push('/auth');
      return;
    }

    setIsProcessingPayment(true);
    try {
        const currentCartSignature = `${totalPrice}:${combinedItems
          .map((i) => `${i.barcode}x${i.quantity}`)
          .join(',')}`;

        let orderData =
          pendingRazorpayOrder &&
          pendingRazorpayOrder.cartSignature === currentCartSignature
            ? pendingRazorpayOrder
            : null;

        if (!orderData) {
          const latestState = useCartStore.getState();
          const createRes = await callRazorpayApi<{
            ok: boolean;
            code?: string;
            exitPass?: ExitPassPayload;
            order_id: string;
            amount: number;
            currency: string;
            key_id: string;
            internal_order_id: string;
          }>('/api/create-order', {
            method: 'POST',
            body: {
              storeName: latestState.activeStore,
              paymentMethod: 'Razorpay Checkout',
              customerName: latestState.userProfile?.name || 'Verified Shopper',
              customerPhone: latestState.userProfile?.phone || '9820411290',
              cart1Items: latestState.items,
              cart2Items: latestState.familySecondaryItems,
              isFamilyOrder: Boolean(latestState.familySession?.isActive),
              familySessionCode: latestState.familySession?.sessionId,
              securityFlags: latestState.securityFlags,
              swappedUnpaidBarcodesInBasket:
                latestState.swappedUnpaidBarcodesInBasket,
              currency: 'INR',
            },
          });

          if (createRes.status === 409 && createRes.data?.exitPass) {
            setIsProcessingPayment(false);
            setPendingRazorpayOrder(null);
            setPaymentOutcome(null);
            recordVerifiedExitPass(createRes.data.exitPass);
            setExitPass(createRes.data.exitPass);
            return;
          }

          if (!createRes.ok || !createRes.data?.order_id) {
            setIsProcessingPayment(false);
            setPaymentOutcome({
              status: 'failed',
              amountRupees: totalPrice,
              reason:
                createRes.error || 'Could not start payment right now. Please try again.',
            });
            return;
          }

          orderData = {
            order_id: createRes.data.order_id,
            amount: createRes.data.amount,
            currency: createRes.data.currency,
            key_id: createRes.data.key_id,
            internal_order_id: createRes.data.internal_order_id,
            cartSignature: currentCartSignature,
          };
          setPendingRazorpayOrder(orderData);
        }

        const verifyAndComplete = async (rzpResponse: {
          razorpay_payment_id: string;
          razorpay_order_id: string;
          razorpay_signature: string;
        }) => {
          const verifyRes = await callRazorpayApi<{
            ok: boolean;
            verified: boolean;
            exitPass?: ExitPassPayload;
          }>('/api/verify-payment', {
            method: 'POST',
            body: {
              razorpay_payment_id: rzpResponse.razorpay_payment_id,
              razorpay_order_id: rzpResponse.razorpay_order_id,
              razorpay_signature: rzpResponse.razorpay_signature,
            },
          });

          setIsProcessingPayment(false);
          if (
            !verifyRes.ok ||
            !verifyRes.data?.verified ||
            !verifyRes.data?.exitPass
          ) {
            const isUncertainNetwork =
              verifyRes.status === 0 || verifyRes.status >= 500;
            if (isUncertainNetwork) {
              setPendingPollCount(0);
              setPaymentOutcome({
                status: 'pending',
                orderId: orderData.internal_order_id,
                razorpayOrderId: rzpResponse.razorpay_order_id,
                amountRupees: totalPrice,
                message:
                  'We received your payment signal and are confirming it with Razorpay. Please do not pay again.',
              });
              void checkPendingOrderStatus(
                rzpResponse.razorpay_order_id,
                orderData.internal_order_id,
                totalPrice
              );
              return;
            }

            setPaymentOutcome({
              status: 'failed',
              orderId: orderData.internal_order_id,
              razorpayOrderId: rzpResponse.razorpay_order_id,
              amountRupees: totalPrice,
              reason:
                verifyRes.error ||
                'Payment verification did not succeed. No exit pass was issued.',
            });
            return;
          }

          setPendingRazorpayOrder(null);
          recordVerifiedExitPass(verifyRes.data.exitPass);
          setExitPass(verifyRes.data.exitPass);
        };

        if (Platform.OS !== 'web') {
          const redirectUri = ExpoLinking.createURL('/checkout');
          const checkoutPageUrl = buildRazorpayCheckoutPageUrl({
            keyId: orderData.key_id,
            orderId: orderData.order_id,
            amount: orderData.amount,
            currency: orderData.currency,
            name: MERCHANT_NAME,
            description: `ExpressCart ${activeStore}`,
            prefillName: userProfile?.name || 'ExpressCart Shopper',
            prefillContact: userProfile?.phone || '',
            internalOrderId: orderData.internal_order_id,
            redirectUri,
          });

          const authResult = await WebBrowser.openAuthSessionAsync(
            checkoutPageUrl,
            redirectUri
          );

          if (authResult.type !== 'success' || !authResult.url) {
            setIsProcessingPayment(false);
            return;
          }

          const parsed = ExpoLinking.parse(authResult.url);
          const qp = (parsed.queryParams || {}) as Record<string, string>;
          if (
            qp.status === 'success' &&
            qp.razorpay_payment_id &&
            qp.razorpay_order_id &&
            qp.razorpay_signature
          ) {
            await verifyAndComplete({
              razorpay_payment_id: qp.razorpay_payment_id,
              razorpay_order_id: qp.razorpay_order_id,
              razorpay_signature: qp.razorpay_signature,
            });
            return;
          }

          setIsProcessingPayment(false);
          if (qp.status === 'failed') {
            setPaymentOutcome({
              status: 'failed',
              orderId: orderData.internal_order_id,
              razorpayOrderId: orderData.order_id,
              amountRupees: totalPrice,
              reason:
                qp.error ||
                'Payment did not go through. You can retry with the same order.',
            });
          }
          return;
        }

        await openRazorpayCheckoutModal({
          key: orderData.key_id,
          order_id: orderData.order_id,
          amount: orderData.amount,
          currency: orderData.currency,
          name: MERCHANT_NAME,
          description: `ExpressCart ${activeStore}`,
          prefill: {
            name: userProfile?.name || 'ExpressCart Shopper',
            email: '',
            contact: userProfile?.phone || '',
          },
          notes: {
            order_id: orderData.internal_order_id,
          },
          theme: {
            color: '#042F2E',
          },
          handler: verifyAndComplete,
          ondismiss: () => {
            setIsProcessingPayment(false);
          },
          onPaymentFailed: (failedResponse) => {
            setIsProcessingPayment(false);
            setPaymentOutcome({
              status: 'failed',
              orderId: orderData.internal_order_id,
              razorpayOrderId: orderData.order_id,
              amountRupees: totalPrice,
              reason:
                failedResponse?.error?.description ||
                'Payment did not go through. You can retry with the same order.',
            });
          },
        });
      } catch (err: any) {
        setIsProcessingPayment(false);
        setPaymentOutcome({
          status: 'failed',
          orderId: pendingRazorpayOrder?.internal_order_id,
          razorpayOrderId: pendingRazorpayOrder?.order_id,
          amountRupees: totalPrice,
          reason:
            err?.message || 'Unable to open Razorpay Checkout. Please try again.',
        });
      }
  };

  // ORDER SUCCESS / EXIT PASS OR COUNTER HANDOFF STATE
  if (exitPass) {
    const qrPayloadString = buildCompactExitPassQrString(exitPass);
    const isClearedViaCounterBill =
      exitPass.verificationMode === 'PHYSICAL_COUNTER_BILL';
    const isCounterHandoffPending =
      Boolean(exitPass.requiresCounterCheckout) && !exitPass.exitVerified;

    return (
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.successHeaderBlock}>
          <View style={[styles.discountTag, styles.successBadgeRow]}>
            <CheckCircle2
              size={16}
              color={COLORS.discountText}
              strokeWidth={ICON.strokeWidth}
            />
            <Text style={styles.discountTagText}>
              {isClearedViaCounterBill
                ? `Cleared via counter bill · ${exitPass.physicalBillRef || 'POS Bill'}`
                : isCounterHandoffPending
                ? `Pay at counter · ₹${exitPass.totalPrice}`
                : `Payment successful · ₹${exitPass.totalPrice}`}
            </Text>
          </View>
          <Text style={styles.pageTitle}>
            {isClearedViaCounterBill
              ? 'Cleared at counter'
              : isCounterHandoffPending
              ? 'Counter handoff pass'
              : 'Your exit pass'}
          </Text>
          <Text style={styles.pageBody}>
            {isClearedViaCounterBill
              ? 'Billing was completed at the counter. Keep your physical paper bill handy at the exit.'
              : isCounterHandoffPending
              ? 'Show this QR at any manned billing counter to pay and collect your physical bill.'
              : exitPass.isFamilyOrder || exitPass.familySessionCode
              ? `Paid by ${exitPass.customerName || 'Family member'} · Shared Exit Pass synced on both phones.`
              : 'Show this signed QR exit pass at the express gate.'}
          </Text>
        </View>

        <View style={styles.qrCard}>
          <View style={styles.qrBox}>
            <QRCode
              value={qrPayloadString}
              size={168}
              color="#111827"
              backgroundColor="#FFFFFF"
            />
          </View>
          <Text style={styles.orderCodeText}>{exitPass.orderId}</Text>
          <Text style={styles.orderMetaCaption}>
            {exitPass.totalItemCount}{' '}
            {exitPass.totalItemCount === 1 ? 'item' : 'items'} ·{' '}
            {(exitPass.cartWeightGrams / 1000).toFixed(2)} kg ·{' '}
            {formatCleanStoreName(undefined, exitPass.storeName)}
          </Text>
        </View>

        <View style={styles.itemsSummaryCard}>
          <Text style={styles.sectionTitle}>Items on this receipt</Text>
          {(exitPass.allPaidItems || exitPass.auditItems).map((item, idx) => {
            const catMatch = catalogCache.find((p) => p.barcode === item.barcode);
            return (
              <View
                key={item.barcode}
                style={[
                  styles.receiptItemRow,
                  idx > 0 && styles.receiptItemDivider,
                ]}
              >
                <ProductThumb
                  barcode={item.barcode}
                  imageUrl={item.imageUrl || catMatch?.imageUrl}
                  brand={item.brand || catMatch?.brand}
                  name={item.name}
                  size={40}
                  colors={COLORS}
                  backgroundColor={COLORS.background}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.receiptItemName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.receiptItemSub}>Qty {item.quantity}</Text>
                </View>
                <Text style={styles.receiptItemPrice}>
                  ₹{item.storePrice * item.quantity}
                </Text>
              </View>
            );
          })}

          {(() => {
            const matchedStore = stores.find(
              (s) => s.name === exitPass.storeName
            );
            const gst = computeGstBreakdown(exitPass, matchedStore?.gstin);
            return (
              <View style={styles.gstInvoiceFooter}>
                <View style={styles.divider} />
                <Text style={styles.billCaption}>
                  Store GSTIN:{' '}
                  {gst.isGstinConfigured
                    ? gst.gstin
                    : 'Pending store registration'}{' '}
                  · Ref {exitPass.physicalBillRef || exitPass.upiRef}
                </Text>
                <View style={styles.billRow}>
                  <Text style={styles.billCaption}>
                    Taxable ₹{gst.taxableValue.toFixed(2)}
                  </Text>
                  <Text style={styles.billCaption}>
                    CGST ₹{gst.cgst.toFixed(2)} · SGST ₹{gst.sgst.toFixed(2)}
                  </Text>
                </View>
                {gst.slabs.map((slab) => (
                  <Text key={slab.rate} style={styles.billCaption}>
                    {formatGstSlabLabel(slab)}
                  </Text>
                ))}
                <TouchableOpacity
                  style={styles.invoiceActionBtn}
                  activeOpacity={0.82}
                  onPress={async () => {
                    await shareOrPrintGstInvoice(exitPass, matchedStore?.gstin);
                    setInvoiceFeedback(true);
                    setTimeout(() => setInvoiceFeedback(false), 2000);
                  }}
                >
                  <Printer
                    size={16}
                    color={COLORS.accent}
                    strokeWidth={ICON.strokeWidth}
                  />
                  <Text style={styles.invoiceActionBtnText}>
                    {invoiceFeedback
                      ? 'GST Invoice ready'
                      : 'Share / Print GST Invoice'}
                  </Text>
                </TouchableOpacity>
              </View>
            );
          })()}
        </View>

        <TouchableOpacity
          style={styles.primaryButton}
          onPress={() => {
            clearCart();
            clearFamilyPaidExitPass();
            if (familySession?.isActive) {
              leaveFamilySession();
            }
            router.replace('/');
          }}
          activeOpacity={0.88}
        >
          <Text style={styles.primaryButtonLabel}>Done</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.secondaryTextLink}
          onPress={() => {
            clearCart();
            clearFamilyPaidExitPass();
            if (familySession?.isActive) {
              leaveFamilySession();
            }
            router.push('/orders');
          }}
        >
          <Text style={styles.secondaryTextLinkLabel}>View all passes</Text>
        </TouchableOpacity>
      </ScrollView>
    );
  }

  // PAYMENT PENDING / CONFIRMING STATE
  if (paymentOutcome?.status === 'pending') {
    return (
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.statusHero}>
          <View style={[styles.statusBadge, styles.statusBadgePending]}>
            {checkingPendingStatus ? (
              <ActivityIndicator size="small" color={COLORS.accent} />
            ) : (
              <Clock
                size={28}
                color={COLORS.accent}
                strokeWidth={ICON.strokeWidth}
              />
            )}
          </View>
          <Text style={styles.pageTitle}>Confirming your payment</Text>
          <Text style={styles.pageBody}>{paymentOutcome.message}</Text>
        </View>

        <View style={styles.surfaceCard}>
          <View style={styles.billRow}>
            <Text style={styles.billLabel}>Amount</Text>
            <Text style={styles.billTotalLabel}>₹{paymentOutcome.amountRupees}</Text>
          </View>
          <View style={styles.billRow}>
            <Text style={styles.billLabel}>Order ID</Text>
            <Text style={styles.billValue}>{paymentOutcome.orderId}</Text>
          </View>
          <View style={styles.billRow}>
            <Text style={styles.billLabel}>Live status</Text>
            <Text style={[styles.billValue, { color: COLORS.accent }]}>
              {checkingPendingStatus
                ? 'Checking with Razorpay...'
                : 'Waiting for UPI / bank confirmation'}
            </Text>
          </View>
          <View style={styles.divider} />
          <Text style={styles.statusReassurance}>
            Please do not pay a second time. We automatically check for confirmation every few seconds, and if any debited payment fails, Razorpay reverses it automatically within 5–7 business days.
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.primaryButton, checkingPendingStatus && { opacity: 0.75 }]}
          disabled={checkingPendingStatus}
          activeOpacity={0.88}
          onPress={() => {
            setPendingPollCount(0);
            void checkPendingOrderStatus(
              paymentOutcome.razorpayOrderId,
              paymentOutcome.orderId,
              paymentOutcome.amountRupees
            );
          }}
        >
          <View style={styles.buttonInlineRow}>
            <RefreshCw
              size={18}
              color={COLORS.white}
              strokeWidth={ICON.strokeWidth}
            />
            <Text style={styles.primaryButtonLabel}>
              {checkingPendingStatus ? 'Checking status...' : 'Check payment status now'}
            </Text>
          </View>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.secondaryButton, { marginTop: SPACING.md }]}
          activeOpacity={0.85}
          onPress={() => router.push('/orders')}
        >
          <Text style={styles.secondaryButtonLabel}>View passes & receipts</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.secondaryTextLink}
          onPress={() => router.push('/legal?tab=contact')}
        >
          <Text style={styles.secondaryTextLinkLabel}>Need help? Contact support</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.secondaryTextLink}
          onPress={() => setPaymentOutcome(null)}
        >
          <Text style={[styles.billCaption, { textAlign: 'center' }]}>
            Return to checkout
          </Text>
        </TouchableOpacity>
      </ScrollView>
    );
  }

  // PAYMENT FAILED STATE
  if (paymentOutcome?.status === 'failed') {
    return (
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.statusHero}>
          <View style={[styles.statusBadge, styles.statusBadgeFailed]}>
            <AlertCircle
              size={28}
              color={COLORS.danger}
              strokeWidth={ICON.strokeWidth}
            />
          </View>
          <Text style={styles.pageTitle}>Payment didn't go through</Text>
          <Text style={styles.pageBody}>{paymentOutcome.reason}</Text>
        </View>

        <View style={styles.surfaceCard}>
          <View style={styles.billRow}>
            <Text style={styles.billLabel}>Amount</Text>
            <Text style={styles.billTotalLabel}>₹{paymentOutcome.amountRupees}</Text>
          </View>
          {paymentOutcome.orderId ? (
            <View style={styles.billRow}>
              <Text style={styles.billLabel}>Order ID</Text>
              <Text style={styles.billValue}>{paymentOutcome.orderId}</Text>
            </View>
          ) : null}
          <View style={styles.divider} />
          <Text style={styles.statusReassurance}>
            No exit pass was issued. If any amount was debited by your bank or UPI app, Razorpay automatically reverses it to your source account.
          </Text>
        </View>

        <TouchableOpacity
          style={styles.primaryButton}
          activeOpacity={0.88}
          onPress={() => {
            setPaymentOutcome(null);
            void handlePayNow();
          }}
        >
          <Text style={styles.primaryButtonLabel}>Try payment again</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.secondaryButton, { marginTop: SPACING.md }]}
          activeOpacity={0.85}
          onPress={() => {
            setPaymentOutcome(null);
            router.replace('/shop');
          }}
        >
          <Text style={styles.secondaryButtonLabel}>Back to cart</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.secondaryTextLink}
          onPress={() => router.push('/legal?tab=refunds')}
        >
          <Text style={styles.secondaryTextLinkLabel}>
            Contact support & refund policy
          </Text>
        </TouchableOpacity>
      </ScrollView>
    );
  }

  // CHECKOUT / UPI SELECTION STATE
  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.introBlock}>
        <Text style={styles.pageTitle}>
          {isForcedCounterCheckout
            ? 'Assisted counter checkout'
            : 'Skip the checkout line'}
        </Text>
        <Text style={styles.pageBody}>
          {isForcedCounterCheckout
            ? 'Complete payment at a manned billing counter to collect your physical bill.'
            : 'Review your bill and pay with UPI to get your exit pass.'}
        </Text>
      </View>

      {totalItemCount === 0 && (
        <View style={[styles.surfaceCard, { gap: SPACING.sm }]}>
          <Text style={styles.billTotalLabel}>Your cart is empty</Text>
          <Text style={styles.pageBody}>
            Scan barcodes in the aisle or browse live store items before checking out.
          </Text>
          <TouchableOpacity
            style={[styles.primaryButton, { height: 44, marginTop: SPACING.xs }]}
            onPress={() => router.push('/shop')}
            activeOpacity={0.85}
          >
            <Text style={styles.primaryButtonLabel}>Scan items</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Bill Summary Surface Card */}
      <View style={styles.surfaceCard}>
        <View style={styles.billRow}>
          <Text style={styles.billLabel}>
            Items ({totalItemCount}) · {(totalWeightGrams / 1000).toFixed(2)} kg
          </Text>
          <Text style={styles.billValue}>₹{totalMrp}</Text>
        </View>

        {totalSavings > 0 && (
          <View style={styles.billRow}>
            <Text style={styles.billLabel}>Deals applied automatically</Text>
            <View style={styles.discountTag}>
              <Text style={styles.discountTagText}>-₹{totalSavings}</Text>
            </View>
          </View>
        )}

        {familySession?.isActive && cart2Count > 0 && (
          <View style={styles.billRow}>
            <Text style={styles.billCaption}>
              Includes shared family cart ({cart1Count} + {cart2Count} items)
            </Text>
          </View>
        )}

        <View style={styles.billRow}>
          <Text style={styles.billCaption}>Includes GST (₹{includedGst})</Text>
        </View>

        <View style={styles.divider} />

        <View style={styles.billTotalRow}>
          <Text style={styles.billTotalLabel}>Total to pay</Text>
          <Text style={styles.billTotalPrice}>₹{totalPrice}</Text>
        </View>
      </View>

      {/* Assisted Counter Checkout Notice (only when required) */}
      {isForcedCounterCheckout && (
        <View style={styles.surfaceCard}>
          <Text style={styles.sectionTitle}>Assisted counter checkout</Text>
          <Text style={styles.pageBody}>
            Please complete billing for this cart at a manned checkout counter.
            Generate your counter handoff code below so the cashier can load your
            scanned items in one scan.
          </Text>
        </View>
      )}

      {/* Scanned Items Review List before Paying */}
      {combinedItems.length > 0 && (
        <View style={styles.itemsSummaryCard}>
          <View style={styles.itemsHeaderRow}>
            <Text style={[styles.sectionTitle, { marginBottom: 0 }]}>
              Items in your cart ({totalItemCount})
            </Text>
            <TouchableOpacity
              style={styles.editCartLink}
              onPress={() => router.push('/shop')}
              activeOpacity={0.75}
            >
              <Text style={styles.editCartLinkText}>Edit cart</Text>
            </TouchableOpacity>
          </View>

          {combinedItems.map((item, idx) => {
            const catMatch =
              catalogCache.find((p) => p.barcode === item.barcode) ||
              CATALOG_BY_BARCODE[item.barcode];
            const { promoDiscount, promoAppliedText } =
              calculateOfflinePromoDiscount(
                {
                  storePrice: item.storePrice,
                  offerType: item.offerType || catMatch?.offerType,
                },
                item.quantity
              );
            const lineTotal =
              item.storePrice * item.quantity - promoDiscount;
            const lineMrp = item.mrp * item.quantity;
            const priceSource = item.priceSource || catMatch?.priceSource;
            const unitLabel = item.unit || `${item.weightGrams} g`;

            return (
              <View
                key={`${item.cartSlot || 1}-${item.barcode}`}
                style={[
                  styles.receiptItemRow,
                  idx > 0 && styles.receiptItemDivider,
                ]}
              >
                <ProductThumb
                  barcode={item.barcode}
                  imageUrl={item.imageUrl || catMatch?.imageUrl}
                  brand={item.brand || catMatch?.brand}
                  name={item.name}
                  size={40}
                  colors={COLORS}
                  backgroundColor={COLORS.background}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.receiptItemName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.receiptItemSub} numberOfLines={1}>
                    Qty {item.quantity} · {unitLabel}
                    {item.cartSlot === 2 ? ' · Cart #2' : ''}
                    {priceSource === 'ESTIMATED' ? ' · Est. price' : ''}
                  </Text>
                  {promoAppliedText ? (
                    <Text
                      style={[styles.receiptItemSub, { color: COLORS.accent }]}
                      numberOfLines={1}
                    >
                      {promoAppliedText}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.receiptPriceCol}>
                  <Text style={styles.receiptItemPrice}>₹{lineTotal}</Text>
                  {lineMrp > lineTotal && (
                    <Text style={styles.receiptOldPrice}>₹{lineMrp}</Text>
                  )}
                </View>
              </View>
            );
          })}
        </View>
      )}

      {walletError && (
        <Text style={[styles.errorText, { marginBottom: SPACING.md }]}>
          {walletError}
        </Text>
      )}

      {!isForcedCounterCheckout &&
        pendingRazorpayOrder &&
        !isProcessingPayment && (
          <View style={styles.pendingCheckBanner}>
            <Text style={styles.billCaption}>
              Closed Razorpay after approving UPI for {pendingRazorpayOrder.internal_order_id}?
            </Text>
            <TouchableOpacity
              style={styles.pendingCheckBtn}
              activeOpacity={0.82}
              onPress={() => {
                setPendingPollCount(0);
                setPaymentOutcome({
                  status: 'pending',
                  orderId: pendingRazorpayOrder.internal_order_id,
                  razorpayOrderId: pendingRazorpayOrder.order_id,
                  amountRupees: totalPrice,
                  message:
                    'Checking whether your UPI payment completed with Razorpay.',
                });
                void checkPendingOrderStatus(
                  pendingRazorpayOrder.order_id,
                  pendingRazorpayOrder.internal_order_id,
                  totalPrice
                );
              }}
            >
              <Text style={styles.pendingCheckBtnText}>
                Already paid? Check payment status
              </Text>
            </TouchableOpacity>
          </View>
        )}

      {familySession?.isActive && !isForcedCounterCheckout && (
        <Text style={[styles.billCaption, { textAlign: 'center', marginBottom: SPACING.sm }]}>
          Shared family cart · Only one phone needs to pay. Both phones automatically get the same Exit QR.
        </Text>
      )}

      {/* Single Primary Action */}
      <TouchableOpacity
        style={[styles.primaryButton, isProcessingPayment && { opacity: 0.7 }]}
        onPress={handlePayNow}
        disabled={isProcessingPayment}
        activeOpacity={0.88}
      >
        <Text style={styles.primaryButtonLabel}>
          {isForcedCounterCheckout
            ? 'Generate counter handoff QR'
            : !sessionToken || !userProfile?.isVerified
            ? `Sign in to pay ₹${totalPrice}`
            : isProcessingPayment
            ? 'Opening payment gateway...'
            : `Pay ₹${totalPrice}`}
        </Text>
      </TouchableOpacity>

      {!isForcedCounterCheckout && (
        <Text style={styles.gatewayCaption}>
          UPI (GPay, PhonePe, Paytm), Cards &amp; NetBanking · Secured by Razorpay
        </Text>
      )}

      <TouchableOpacity
        style={styles.secondaryTextLink}
        onPress={() => router.push('/legal')}
        activeOpacity={0.75}
      >
        <Text style={[styles.billCaption, { textAlign: 'center' }]}>
          By checking out, you agree to exit gate verification rules ·{' '}
          <Text style={{ color: COLORS.accent, fontWeight: TYPOGRAPHY.weightSemibold }}>
            Terms, Privacy & Refund Policy
          </Text>
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const createStyles = (COLORS: ThemeColors) => StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  scrollContent: {
    paddingHorizontal: SPACING.page,
    paddingTop: SPACING.page,
    paddingBottom: SPACING.xl,
  },
  introBlock: {
    marginBottom: SPACING.section,
  },
  successHeaderBlock: {
    alignItems: 'flex-start',
    marginBottom: SPACING.section,
    gap: SPACING.sm,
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
    lineHeight: 22,
  },
  surfaceCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    padding: SPACING.page,
    marginBottom: SPACING.section,
    gap: SPACING.sm,
  },
  billRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  billLabel: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textPrimary,
  },
  billValue: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  billCaption: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  discountTag: {
    backgroundColor: COLORS.discountBg,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.card,
  },
  discountTagText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.discountText,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.divider,
    marginVertical: SPACING.xs,
  },
  billTotalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  billTotalLabel: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
  },
  billTotalPrice: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.titleSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
  },
  paymentSection: {
    marginBottom: SPACING.section,
  },
  sectionTitle: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
    marginBottom: SPACING.md,
  },
  surfaceListCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    paddingHorizontal: SPACING.page,
  },
  paymentOptionRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    paddingVertical: SPACING.md,
  },
  paymentOptionLabel: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textPrimary,
  },
  paymentOptionLabelSelected: {
    color: COLORS.accent,
    fontWeight: TYPOGRAPHY.weightSemibold,
  },
  paymentOptionSub: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  topUpChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: COLORS.discountBg,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.card,
  },
  topUpChipText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.discountText,
  },
  errorText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.danger,
    marginTop: SPACING.sm,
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
  qrCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    padding: SPACING.section,
    alignItems: 'center',
    marginBottom: SPACING.section,
  },
  qrBox: {
    padding: SPACING.page,
    backgroundColor: COLORS.white,
    borderRadius: RADIUS.card,
    marginBottom: SPACING.md,
  },
  orderCodeText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
    marginBottom: SPACING.xs,
  },
  orderMetaCaption: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  itemsSummaryCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    padding: SPACING.page,
    marginBottom: SPACING.section,
  },
  receiptItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    paddingVertical: SPACING.sm,
  },
  receiptItemDivider: {
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  receiptThumb: {
    width: 40,
    height: 40,
    borderRadius: RADIUS.card,
    backgroundColor: COLORS.background,
  },
  receiptItemName: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textPrimary,
  },
  receiptItemSub: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  receiptItemPrice: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
  },
  secondaryTextLink: {
    minHeight: TOUCH_TARGET.min,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: SPACING.sm,
  },
  secondaryTextLinkLabel: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.accent,
  },
  gstInvoiceFooter: {
    marginTop: SPACING.xs,
    gap: SPACING.xs,
  },
  invoiceActionBtn: {
    marginTop: SPACING.sm,
    minHeight: TOUCH_TARGET.min,
    borderRadius: RADIUS.card,
    backgroundColor: COLORS.tagBg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
    paddingHorizontal: SPACING.md,
  },
  invoiceActionBtnText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.accent,
  },
  successBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusHero: {
    alignItems: 'flex-start',
    marginBottom: SPACING.section,
    gap: SPACING.sm,
  },
  statusBadge: {
    width: 52,
    height: 52,
    borderRadius: RADIUS.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.xs,
  },
  statusBadgePending: {
    backgroundColor: COLORS.tagBg,
  },
  statusBadgeFailed: {
    backgroundColor: COLORS.dangerBg,
  },
  statusReassurance: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    lineHeight: 18,
  },
  buttonInlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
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
  pendingCheckBanner: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    gap: SPACING.xs,
  },
  pendingCheckBtn: {
    alignSelf: 'flex-start',
    paddingVertical: SPACING.xs,
  },
  pendingCheckBtnText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.accent,
  },
  itemsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACING.sm,
  },
  editCartLink: {
    paddingVertical: SPACING.xs,
    paddingHorizontal: SPACING.xs,
  },
  editCartLinkText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.accent,
  },
  receiptPriceCol: {
    alignItems: 'flex-end',
  },
  receiptOldPrice: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    color: COLORS.textSecondary,
    textDecorationLine: 'line-through',
  },
  gatewayCaption: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    textAlign: 'center',
    marginTop: SPACING.sm,
  },
});
