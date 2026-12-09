import React, { useState, useEffect, useCallback } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as WebBrowser from 'expo-web-browser';
import * as ExpoLinking from 'expo-linking';
import QRCode from 'react-native-qrcode-svg';
import { AlertCircle, Check, Clock, Lock, Printer, RefreshCw, Store } from 'lucide-react-native';
import {
  useCartStore,
  ExitPassPayload,
  COUNTER_CHECKOUT_TRUST_THRESHOLD,
  computeInternalCheckoutTrustDelta,
} from '../store/useCartStore';
import { computeGstBreakdown, formatGstSlabLabel, resolveItemGstRate, shareOrPrintGstInvoice } from '../utils/gstInvoice';
import { callRazorpayApi, buildRazorpayCheckoutPageUrl } from '../utils/apiClient';
import { openRazorpayCheckoutModal } from '../utils/razorpayCheckout';
import { CATALOG_BY_BARCODE, calculateOfflinePromoDiscount } from '../data/mockStoreCatalog';
import { formatCleanStoreName, buildCompactExitPassQrString } from '../theme/tokens';
import { LIGHT, RADII, SPACE, rupees } from '../theme/ec';
import { displayName } from '../utils/cartSummary';
import { Button, Card, Glass, PackThumb, ScreenHeader, Tag, Text, useTheme } from '../components/ui';

/** Matches the platform default for exit pass expiry (shared/config.ts). */
const EXIT_PASS_MINUTES = 45;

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
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const {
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
  const [showReceipt, setShowReceipt] = useState(false);
  const passLeft = usePassCountdown(exitPass?.timestamp);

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
  // GST is already inside shelf prices; work it out per item at that item's own rate.
  const includedGst = Math.round(
    combinedItems.reduce((sum, i) => {
      const cat = CATALOG_BY_BARCODE[i.barcode];
      const { promoDiscount } = calculateOfflinePromoDiscount(
        { storePrice: i.storePrice, offerType: i.offerType || cat?.offerType },
        i.quantity
      );
      const net = Math.max(0, i.storePrice * i.quantity - promoDiscount);
      const rate = resolveItemGstRate(i);
      return sum + (net * rate) / (100 + rate);
    }, 0)
  );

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
            color: LIGHT.green,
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

  const leaveToHome = (to: '/' | '/orders') => {
    clearCart();
    clearFamilyPaidExitPass();
    if (familySession?.isActive) leaveFamilySession();
    if (to === '/') router.replace('/');
    else router.push('/orders');
  };
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/shop'));
  const page = { paddingHorizontal: SPACE.lg, paddingTop: insets.top + SPACE.lg, paddingBottom: insets.bottom + SPACE.xxxl };

  // EXIT PASS (paid), COUNTER HANDOFF, or CLEARED AT COUNTER
  if (exitPass) {
    const qrPayloadString = buildCompactExitPassQrString(exitPass);
    const clearedAtCounter = exitPass.verificationMode === 'PHYSICAL_COUNTER_BILL';
    const payAtCounter = Boolean(exitPass.requiresCounterCheckout) && !exitPass.exitVerified;
    const matchedStore = stores.find((s) => s.name === exitPass.storeName);
    const gst = computeGstBreakdown(exitPass, matchedStore?.gstin);
    const paidItems = exitPass.allPaidItems || exitPass.auditItems;

    const heading = clearedAtCounter
      ? 'Billed at the counter.'
      : payAtCounter
      ? 'Pay at the counter.'
      : exitPass.exitVerified
      ? 'Checked at the gate.'
      : passLeft.expired
      ? 'This pass has expired.'
      : "Paid. You're good to go.";
    const lead = clearedAtCounter
      ? 'Keep your paper bill with you at the exit.'
      : payAtCounter
      ? 'Show this code at any billing counter. The cashier loads your whole cart in one scan.'
      : exitPass.exitVerified
      ? 'Thanks for shopping. See you next time.'
      : passLeft.expired
      ? 'Show it to the staff at the exit. They can still let you out after a quick check.'
      : exitPass.isFamilyOrder || exitPass.familySessionCode
      ? `Paid by ${exitPass.customerName || 'a family member'}. The same pass is on both phones.`
      : 'Show this code at the exit gate.';
    const badgeTone = payAtCounter || (passLeft.expired && !exitPass.exitVerified && !clearedAtCounter) ? 'amber' : 'green';

    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={page} showsVerticalScrollIndicator={false}>
        <View style={{ alignItems: 'center', marginTop: SPACE.lg }}>
          <View
            style={{
              width: 64,
              height: 64,
              borderRadius: 32,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: badgeTone === 'green' ? c.greenSoft : c.amberSoft,
            }}
          >
            {badgeTone === 'green' ? (
              <Check size={32} color={c.greenText} strokeWidth={3} />
            ) : payAtCounter ? (
              <Store size={30} color={c.amber} strokeWidth={2.2} />
            ) : (
              <Clock size={30} color={c.amber} strokeWidth={2.2} />
            )}
          </View>
          <Text variant="display" style={{ textAlign: 'center', marginTop: SPACE.lg }} accessibilityRole="header">
            {heading}
          </Text>
          <Text tone="muted" style={{ textAlign: 'center', marginTop: SPACE.sm, maxWidth: 320 }}>
            {lead}
          </Text>
        </View>

        <Card style={{ alignItems: 'center', marginTop: SPACE.xxl, paddingVertical: SPACE.xxl }}>
          <View style={{ padding: SPACE.md, backgroundColor: '#FFFFFF', borderRadius: RADII.md }}>
            <QRCode value={qrPayloadString} size={200} color="#111317" backgroundColor="#FFFFFF" />
          </View>
          {!payAtCounter && !clearedAtCounter && !exitPass.exitVerified ? (
            <Tag
              tone={passLeft.expired ? 'danger' : 'green'}
              label={passLeft.expired ? 'Expired' : `Valid for ${passLeft.label}`}
              style={{ alignSelf: 'center', marginTop: SPACE.lg }}
            />
          ) : null}
          <Text variant="heading" style={{ marginTop: SPACE.md, letterSpacing: 0.5 }} selectable>
            {exitPass.orderId}
          </Text>
          <Text variant="caption" tone="muted" style={{ marginTop: 2, textAlign: 'center' }}>
            {exitPass.totalItemCount} {exitPass.totalItemCount === 1 ? 'item' : 'items'} · {rupees(exitPass.totalPrice)} ·{' '}
            {formatCleanStoreName(undefined, exitPass.storeName)}
          </Text>
        </Card>

        {exitPass.totalSavings > 0 ? (
          <Card tone="green" style={{ marginTop: SPACE.md, flexDirection: 'row', alignItems: 'center', gap: SPACE.md }}>
            <Text variant="bodyStrong" tone="green" style={{ flex: 1 }}>
              You saved {rupees(exitPass.totalSavings)} on this trip
            </Text>
          </Card>
        ) : null}

        <Pressable
          onPress={() => setShowReceipt((v) => !v)}
          accessibilityRole="button"
          accessibilityState={{ expanded: showReceipt }}
          style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: SPACE.lg, marginTop: SPACE.sm }}
        >
          <Text variant="heading" style={{ flex: 1 }}>
            Receipt
          </Text>
          <Text variant="label" tone="green">
            {showReceipt ? 'Hide' : `Show ${paidItems.length} ${paidItems.length === 1 ? 'line' : 'lines'}`}
          </Text>
        </Pressable>

        {showReceipt ? (
          <Card>
            {paidItems.map((item, idx) => (
              <View
                key={`${item.cartSlot || 1}-${item.barcode}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: SPACE.md,
                  paddingVertical: SPACE.sm,
                  borderTopWidth: idx ? 1 : 0,
                  borderTopColor: c.border,
                }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text variant="label" numberOfLines={1}>
                    {displayName(item.name)}
                  </Text>
                  <Text variant="caption" tone="muted">
                    {item.quantity} × {rupees(item.storePrice)}
                  </Text>
                </View>
                <Text variant="label">{rupees(item.storePrice * item.quantity)}</Text>
              </View>
            ))}
            <View style={{ borderTopWidth: 1, borderTopColor: c.border, marginTop: SPACE.sm, paddingTop: SPACE.md, gap: 4 }}>
              {(() => {
                const gross = paidItems.reduce((sum, i) => sum + i.storePrice * i.quantity, 0);
                const offers = Math.max(0, Math.round((gross - exitPass.totalPrice) * 100) / 100);
                return offers > 0 ? <BillLine label="Offers" value={`− ${rupees(offers)}`} tone="green" /> : null;
              })()}
              <BillLine label="Paid" value={rupees(exitPass.totalPrice)} strong />
              <View style={{ height: SPACE.sm }} />
              <BillLine label="Taxable value" value={`₹${gst.taxableValue.toFixed(2)}`} />
              <BillLine label="CGST + SGST" value={`₹${gst.cgst.toFixed(2)} + ₹${gst.sgst.toFixed(2)}`} />
              {gst.slabs.map((slab) => (
                <Text key={slab.rate} variant="caption" tone="muted">
                  {formatGstSlabLabel(slab)}
                </Text>
              ))}
              <Text variant="caption" tone="muted">
                GSTIN {gst.isGstinConfigured ? gst.gstin : 'pending registration'} · Ref {exitPass.physicalBillRef || exitPass.upiRef}
              </Text>
            </View>
            <Button
              label={invoiceFeedback ? 'Invoice ready' : 'Share or print GST invoice'}
              kind="secondary"
              size="md"
              icon={<Printer size={18} color={c.text} strokeWidth={2} />}
              style={{ marginTop: SPACE.lg }}
              onPress={async () => {
                await shareOrPrintGstInvoice(exitPass, matchedStore?.gstin);
                setInvoiceFeedback(true);
                setTimeout(() => setInvoiceFeedback(false), 2000);
              }}
            />
          </Card>
        ) : null}

        <Button label="Done" style={{ marginTop: SPACE.xxl }} onPress={() => leaveToHome('/')} />
        <Button label="All passes and receipts" kind="ghost" size="md" style={{ marginTop: SPACE.sm }} onPress={() => leaveToHome('/orders')} />
      </ScrollView>
    );
  }

  // PAYMENT BEING CONFIRMED
  if (paymentOutcome?.status === 'pending') {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={page} showsVerticalScrollIndicator={false}>
        <StatusHero
          tone="green"
          icon={checkingPendingStatus ? <ActivityIndicator color={c.greenText} /> : <Clock size={30} color={c.greenText} strokeWidth={2.2} />}
          title="Confirming your payment"
          body="This usually takes a few seconds. Please don't pay again."
        />
        <Card style={{ marginTop: SPACE.xxl, gap: SPACE.sm }}>
          <BillLine label="Amount" value={rupees(paymentOutcome.amountRupees)} strong />
          <BillLine label="Order" value={paymentOutcome.orderId} />
          <BillLine label="Status" value={checkingPendingStatus ? 'Checking now…' : 'Waiting for your bank'} />
          <Text variant="caption" tone="muted" style={{ marginTop: SPACE.sm }}>
            We check again every few seconds. If money left your account but the payment fails, it comes back to you
            automatically within 5–7 working days.
          </Text>
        </Card>
        <Button
          label={checkingPendingStatus ? 'Checking…' : 'Check again now'}
          loading={checkingPendingStatus}
          style={{ marginTop: SPACE.xxl }}
          icon={<RefreshCw size={18} color={c.onGreen} strokeWidth={2.2} />}
          onPress={() => {
            setPendingPollCount(0);
            void checkPendingOrderStatus(paymentOutcome.razorpayOrderId, paymentOutcome.orderId, paymentOutcome.amountRupees);
          }}
        />
        <Button label="Passes and receipts" kind="secondary" size="md" style={{ marginTop: SPACE.md }} onPress={() => router.push('/orders')} />
        <Button label="Get help" kind="ghost" size="md" style={{ marginTop: SPACE.xs }} onPress={() => router.push('/legal?tab=contact')} />
        <Button label="Back to checkout" kind="ghost" size="sm" onPress={() => setPaymentOutcome(null)} />
      </ScrollView>
    );
  }

  // PAYMENT FAILED
  if (paymentOutcome?.status === 'failed') {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={page} showsVerticalScrollIndicator={false}>
        <StatusHero
          tone="danger"
          icon={<AlertCircle size={30} color={c.danger} strokeWidth={2.2} />}
          title="Payment didn't go through"
          body={paymentOutcome.reason}
        />
        <Card style={{ marginTop: SPACE.xxl, gap: SPACE.sm }}>
          <BillLine label="Amount" value={rupees(paymentOutcome.amountRupees)} strong />
          {paymentOutcome.orderId ? <BillLine label="Order" value={paymentOutcome.orderId} /> : null}
          <Text variant="caption" tone="muted" style={{ marginTop: SPACE.sm }}>
            No exit pass was made. If your bank took money, it is returned to you automatically.
          </Text>
        </Card>
        <Button
          label="Try again"
          style={{ marginTop: SPACE.xxl }}
          onPress={() => {
            setPaymentOutcome(null);
            void handlePayNow();
          }}
        />
        <Button
          label="Back to cart"
          kind="secondary"
          size="md"
          style={{ marginTop: SPACE.md }}
          onPress={() => {
            setPaymentOutcome(null);
            router.replace('/shop');
          }}
        />
        <Button label="Help and refund policy" kind="ghost" size="md" style={{ marginTop: SPACE.xs }} onPress={() => router.push('/legal?tab=refunds')} />
      </ScrollView>
    );
  }

  // REVIEW AND PAY
  const needsSignIn = !sessionToken || !userProfile?.isVerified;
  const payLabel = isForcedCounterCheckout
    ? 'Get counter code'
    : needsSignIn
    ? `Sign in to pay ${rupees(totalPrice)}`
    : isProcessingPayment
    ? 'Opening payment…'
    : `Pay ${rupees(totalPrice)}`;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ ...page, paddingBottom: insets.bottom + 200 }}
        showsVerticalScrollIndicator={false}
      >
        <ScreenHeader
          title={isForcedCounterCheckout ? 'Pay at the counter' : 'Review and pay'}
          subtitle={formatCleanStoreName(undefined, activeStore)}
          onBack={goBack}
        />

        {totalItemCount === 0 ? (
          <Card style={{ alignItems: 'center', paddingVertical: SPACE.xxxl, gap: SPACE.sm }}>
            <Text variant="heading">Your cart is empty</Text>
            <Text tone="muted" style={{ textAlign: 'center' }}>
              Scan a few items first, then come back here to pay.
            </Text>
            <Button label="Scan items" size="md" style={{ marginTop: SPACE.md, alignSelf: 'stretch' }} onPress={() => router.replace('/shop')} />
          </Card>
        ) : (
          <>
            {totalSavings > 0 ? (
              <Card tone="green" style={{ marginBottom: SPACE.lg }}>
                <Text variant="heading" tone="green">
                  You save {rupees(totalSavings)} on this trip
                </Text>
                <Text variant="caption" tone="green" style={{ marginTop: 2, opacity: 0.85 }}>
                  Offers and store prices are applied automatically.
                </Text>
              </Card>
            ) : null}

            {isForcedCounterCheckout ? (
              <Card tone="amber" style={{ marginBottom: SPACE.lg }}>
                <Text variant="bodyStrong" tone="amber">
                  This trip is billed at a counter
                </Text>
                <Text variant="caption" tone="amber" style={{ marginTop: 2 }}>
                  Get your counter code below. The cashier scans it once and your whole cart appears on their screen.
                </Text>
              </Card>
            ) : null}

            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: SPACE.sm }}>
              <Text variant="heading" style={{ flex: 1 }}>
                {totalItemCount} {totalItemCount === 1 ? 'item' : 'items'}
              </Text>
              <Button label="Edit cart" kind="ghost" size="sm" onPress={goBack} />
            </View>

            <Card style={{ paddingVertical: SPACE.xs }}>
              {combinedItems.map((item, idx) => {
                const catMatch = catalogCache.find((p) => p.barcode === item.barcode) || CATALOG_BY_BARCODE[item.barcode];
                const { promoDiscount, promoAppliedText } = calculateOfflinePromoDiscount(
                  { storePrice: item.storePrice, offerType: item.offerType || catMatch?.offerType },
                  item.quantity
                );
                const lineTotal = item.storePrice * item.quantity - promoDiscount;
                const lineMrp = item.mrp * item.quantity;
                const estimated = (item.priceSource || catMatch?.priceSource) === 'ESTIMATED';
                return (
                  <View
                    key={`${item.cartSlot || 1}-${item.barcode}`}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: SPACE.md,
                      paddingVertical: SPACE.md,
                      borderTopWidth: idx ? 1 : 0,
                      borderTopColor: c.border,
                    }}
                  >
                    <PackThumb
                      size={44}
                      radius={RADII.sm}
                      imageUrl={item.imageUrl || catMatch?.imageUrl}
                      color={item.packageColorHex || catMatch?.packageColorHex}
                      brand={item.brand || catMatch?.brand}
                      name={item.name}
                      category={catMatch?.category}
                    />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text variant="label" numberOfLines={1}>
                        {displayName(item.name)}
                      </Text>
                      <Text variant="caption" tone="muted" numberOfLines={1}>
                        Qty {item.quantity}
                        {item.cartSlot === 2 ? ' · Family cart' : ''}
                        {estimated ? ' · Price to be confirmed' : ''}
                      </Text>
                      {promoAppliedText ? (
                        <Text variant="caption" tone="green" numberOfLines={1}>
                          {promoAppliedText}
                        </Text>
                      ) : null}
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text variant="label">{rupees(lineTotal)}</Text>
                      {lineMrp > lineTotal ? (
                        <Text variant="caption" tone="muted" style={{ textDecorationLine: 'line-through' }}>
                          {rupees(lineMrp)}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </Card>

            <Card style={{ marginTop: SPACE.lg, gap: SPACE.sm }}>
              <BillLine label="Price on pack (MRP)" value={rupees(totalMrp)} />
              {totalSavings > 0 ? <BillLine label="Your savings" value={`− ${rupees(totalSavings)}`} tone="green" /> : null}
              {familySession?.isActive && cart2Count > 0 ? (
                <BillLine label="Family cart included" value={`${cart1Count} + ${cart2Count} items`} />
              ) : null}
              <View style={{ height: 1, backgroundColor: c.border, marginVertical: SPACE.xs }} />
              <BillLine label="To pay" value={rupees(totalPrice)} strong />
              <Text variant="caption" tone="muted">
                Includes {rupees(includedGst)} GST
              </Text>
            </Card>

            {walletError ? (
              <Card tone="danger" style={{ marginTop: SPACE.lg }}>
                <Text variant="label" tone="danger">
                  {walletError}
                </Text>
              </Card>
            ) : null}

            {!isForcedCounterCheckout && pendingRazorpayOrder && !isProcessingPayment ? (
              <Card style={{ marginTop: SPACE.lg, gap: SPACE.sm }}>
                <Text variant="label">Already paid in your UPI app?</Text>
                <Text variant="caption" tone="muted">
                  If you closed the payment window after approving, check before paying again.
                </Text>
                <Button
                  label="Check my payment"
                  kind="secondary"
                  size="sm"
                  style={{ alignSelf: 'flex-start' }}
                  onPress={() => {
                    setPendingPollCount(0);
                    setPaymentOutcome({
                      status: 'pending',
                      orderId: pendingRazorpayOrder.internal_order_id,
                      razorpayOrderId: pendingRazorpayOrder.order_id,
                      amountRupees: totalPrice,
                      message: 'Checking whether your UPI payment went through.',
                    });
                    void checkPendingOrderStatus(pendingRazorpayOrder.order_id, pendingRazorpayOrder.internal_order_id, totalPrice);
                  }}
                />
              </Card>
            ) : null}

            {familySession?.isActive && !isForcedCounterCheckout ? (
              <Text variant="caption" tone="muted" style={{ marginTop: SPACE.lg, textAlign: 'center' }}>
                Only one phone needs to pay. Both phones get the same exit pass.
              </Text>
            ) : null}

            <Pressable onPress={() => router.push('/legal')} accessibilityRole="link" style={{ marginTop: SPACE.lg }}>
              <Text variant="caption" tone="muted" style={{ textAlign: 'center' }}>
                Your bag may be checked at the exit.{' '}
                <Text variant="caption" tone="green">
                  Terms and refunds
                </Text>
              </Text>
            </Pressable>
          </>
        )}
      </ScrollView>

      {totalItemCount > 0 ? (
        <Glass radius={RADII.xl} style={{ position: 'absolute', left: SPACE.md, right: SPACE.md, bottom: insets.bottom + 16 }}>
          <View style={{ padding: SPACE.sm, gap: SPACE.xs }}>
            <Button
              label={payLabel}
              loading={isProcessingPayment}
              icon={!isForcedCounterCheckout && !needsSignIn ? <Lock size={18} color={c.onGreen} strokeWidth={2.4} /> : undefined}
              onPress={handlePayNow}
            />
            {!isForcedCounterCheckout ? (
              <Text variant="tiny" tone="muted" style={{ textAlign: 'center', paddingBottom: 2 }}>
                UPI · GPay · PhonePe · Paytm · Cards · Secured by Razorpay
              </Text>
            ) : null}
          </View>
        </Glass>
      ) : null}
    </View>
  );
}

function BillLine({ label, value, strong, tone }: { label: string; value?: string; strong?: boolean; tone?: 'green' }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.md }}>
      <Text variant={strong ? 'heading' : 'body'} tone={strong ? 'default' : 'muted'} style={{ flex: 1 }}>
        {label}
      </Text>
      <Text variant={strong ? 'heading' : 'bodyStrong'} tone={tone || 'default'} selectable>
        {value || '—'}
      </Text>
    </View>
  );
}

function StatusHero({ tone, icon, title, body }: { tone: 'green' | 'danger'; icon: React.ReactNode; title: string; body: string }) {
  const { c } = useTheme();
  return (
    <View style={{ alignItems: 'center', marginTop: SPACE.xxxl }}>
      <View
        style={{
          width: 64,
          height: 64,
          borderRadius: 32,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: tone === 'green' ? c.greenSoft : c.dangerSoft,
        }}
      >
        {icon}
      </View>
      <Text variant="title" style={{ textAlign: 'center', marginTop: SPACE.lg }} accessibilityRole="header">
        {title}
      </Text>
      <Text tone="muted" style={{ textAlign: 'center', marginTop: SPACE.sm, maxWidth: 320 }}>
        {body}
      </Text>
    </View>
  );
}

/** Time left on a paid exit pass, ticking every second while it is on screen. */
function usePassCountdown(timestamp?: string, minutes = EXIT_PASS_MINUTES) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timestamp) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [timestamp]);
  const issued = timestamp ? new Date(timestamp).getTime() : NaN;
  if (!Number.isFinite(issued)) return { expired: false, label: `${minutes} min` };
  const left = Math.max(0, issued + minutes * 60_000 - now);
  const m = Math.floor(left / 60_000);
  const s = Math.floor((left % 60_000) / 1000);
  return { expired: left === 0, label: `${m}:${String(s).padStart(2, '0')}` };
}
