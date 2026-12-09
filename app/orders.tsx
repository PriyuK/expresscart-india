import React, { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';
import { ChevronDown, ChevronUp, Printer, RefreshCw, ShoppingBag } from 'lucide-react-native';
import { useCartStore, ExitPassPayload } from '../store/useCartStore';
import { callRazorpayApi } from '../utils/apiClient';
import { computeGstBreakdown, formatGstSlabLabel, shareOrPrintGstInvoice } from '../utils/gstInvoice';
import { formatCleanStoreName, buildCompactExitPassQrString } from '../theme/tokens';
import { RADII, SPACE, rupees } from '../theme/ec';
import { displayName } from '../utils/cartSummary';
import { Button, Card, ScreenHeader, Tag, Text, useTheme } from '../components/ui';

/** Matches the platform default for exit pass expiry (shared/config.ts). */
const EXIT_PASS_MINUTES = 45;

type Status = { label: string; tone: 'green' | 'muted' | 'danger' | 'offer'; hint: string; showQr: boolean };

function statusOf(order: ExitPassPayload): Status {
  const refunded = Boolean(order.razorpayRefundId) && order.refundStatus === 'PROCESSED';
  const refundStarted = Boolean(order.razorpayRefundId) && order.refundStatus !== 'PROCESSED';
  const counterBill = Boolean(order.exitVerified) && order.verificationMode === 'PHYSICAL_COUNTER_BILL';
  const counterPending =
    !order.exitVerified && (Boolean(order.requiresCounterCheckout) || order.counterStatus === 'SENT_TO_COUNTER');
  const pending = order.paymentStatus === 'PENDING';
  const failed = order.paymentStatus === 'FAILED';
  const created = new Date(order.timestamp).getTime();
  const expired =
    !order.exitVerified &&
    !pending &&
    !failed &&
    !counterPending &&
    Number.isFinite(created) &&
    Date.now() - created > EXIT_PASS_MINUTES * 60_000;

  if (refunded) return { label: 'Refunded', tone: 'muted', hint: 'This order was refunded.', showQr: false };
  if (refundStarted) return { label: 'Refund started', tone: 'offer', hint: 'Your refund is on its way.', showQr: false };
  if (failed) return { label: 'Not paid', tone: 'danger', hint: "The payment didn't go through. Pay again before you leave.", showQr: false };
  if (pending) return { label: 'Confirming', tone: 'offer', hint: "We're still waiting for your bank to confirm.", showQr: false };
  if (counterBill) return { label: 'Billed at counter', tone: 'muted', hint: 'Paid at the counter. Keep your paper bill.', showQr: false };
  if (order.exitVerified) return { label: 'Done', tone: 'muted', hint: 'Checked at the exit gate.', showQr: false };
  if (expired) return { label: 'Expired', tone: 'danger', hint: 'Older than 45 minutes. Show it to the staff at the exit.', showQr: true };
  if (counterPending) return { label: 'Pay at counter', tone: 'offer', hint: 'Show this code at any billing counter.', showQr: true };
  return { label: 'Ready to use', tone: 'green', hint: 'Show this code at the exit gate.', showQr: true };
}

/** Every exit pass and receipt for this shopper, newest first. */
export default function OrdersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const { stores, orderHistory, lastExitPass, recordVerifiedExitPass, fetchOrderHistory } = useCartStore();

  const [expandedOrderId, setExpandedOrderId] = useState<string | null | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [sharedOrderId, setSharedOrderId] = useState<string | null>(null);
  const [checkingOrderId, setCheckingOrderId] = useState<string | null>(null);

  useEffect(() => {
    fetchOrderHistory();
  }, [fetchOrderHistory]);

  const refresh = async () => {
    setRefreshing(true);
    await fetchOrderHistory();
    setRefreshing(false);
  };

  const orders: ExitPassPayload[] = [...orderHistory];
  if (lastExitPass && !orders.some((o) => o.orderId === lastExitPass.orderId)) orders.unshift(lastExitPass);
  // Open the newest order until the shopper picks one.
  const openId = expandedOrderId === undefined ? orders[0]?.orderId ?? null : expandedOrderId;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ paddingHorizontal: SPACE.lg, paddingTop: insets.top + SPACE.lg, paddingBottom: insets.bottom + SPACE.xxxl }}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={c.green} />}
    >
      <ScreenHeader
        title="Passes and receipts"
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        right={
          <Pressable
            onPress={refresh}
            accessibilityRole="button"
            accessibilityLabel="Refresh"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}
          >
            <RefreshCw size={19} color={c.text} strokeWidth={2} />
          </Pressable>
        }
      />

      {orders.length === 0 ? (
        <Card style={{ alignItems: 'center', paddingVertical: SPACE.xxxl, gap: SPACE.sm }}>
          <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
            <ShoppingBag size={24} color={c.textMuted} strokeWidth={2} />
          </View>
          <Text variant="heading" style={{ marginTop: SPACE.sm }}>
            No passes yet
          </Text>
          <Text tone="muted" style={{ textAlign: 'center' }}>
            Scan your items in the store and pay on your phone. Your exit pass shows up here.
          </Text>
          <Button label="Start shopping" size="md" style={{ marginTop: SPACE.md, alignSelf: 'stretch' }} onPress={() => router.push('/shop')} />
        </Card>
      ) : (
        <View style={{ gap: SPACE.md }}>
          {orders.map((order) => {
            const open = openId === order.orderId;
            const status = statusOf(order);
            const lines = order.allPaidItems || order.auditItems || [];
            const matchedStore = stores.find((s) => s.name === order.storeName);
            const when = new Date(order.timestamp);
            const whenLabel = Number.isFinite(when.getTime())
              ? when.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
              : '';

            return (
              <Card key={order.orderId} style={{ padding: 0, overflow: 'hidden' }}>
                <Pressable
                  onPress={() => setExpandedOrderId(open ? null : order.orderId)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: SPACE.md, padding: SPACE.lg, opacity: pressed ? 0.8 : 1 })}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Tag label={status.label} tone={status.tone} />
                    <Text variant="label" numberOfLines={1}>
                      {formatCleanStoreName(undefined, order.storeName)}
                    </Text>
                    <Text variant="caption" tone="muted" numberOfLines={1}>
                      {whenLabel} · {order.totalItemCount} {order.totalItemCount === 1 ? 'item' : 'items'}
                    </Text>
                  </View>
                  <Text variant="heading">{rupees(order.totalPrice)}</Text>
                  {open ? <ChevronUp size={20} color={c.textMuted} /> : <ChevronDown size={20} color={c.textMuted} />}
                </Pressable>

                {open ? (
                  <View style={{ borderTopWidth: 1, borderTopColor: c.border, padding: SPACE.lg, gap: SPACE.lg }}>
                    {status.showQr ? (
                      <View style={{ alignItems: 'center', gap: SPACE.sm }}>
                        <View style={{ padding: SPACE.md, backgroundColor: '#FFFFFF', borderRadius: RADII.md, borderWidth: 1, borderColor: c.border }}>
                          <QRCode value={buildCompactExitPassQrString(order)} size={180} color="#111317" backgroundColor="#FFFFFF" />
                        </View>
                        <Text variant="label" selectable>
                          {order.orderId}
                        </Text>
                      </View>
                    ) : null}

                    <Text variant="body" tone={status.tone === 'danger' ? 'danger' : 'muted'} style={{ textAlign: status.showQr ? 'center' : 'left' }}>
                      {status.hint}
                      {order.razorpayRefundId ? ` ${rupees(order.refundAmount ?? order.totalPrice)} back to your account.` : ''}
                    </Text>

                    {order.paymentStatus === 'PENDING' && order.razorpayOrderId ? (
                      <Button
                        label="Check payment again"
                        size="md"
                        loading={checkingOrderId === order.orderId}
                        onPress={async () => {
                          if (!order.razorpayOrderId) return;
                          setCheckingOrderId(order.orderId);
                          const res = await callRazorpayApi<{ ok: boolean; exitPass?: ExitPassPayload }>(
                            `/api/order-status/${order.razorpayOrderId}`,
                            { method: 'GET' }
                          );
                          setCheckingOrderId(null);
                          if (res.ok && res.data?.exitPass) recordVerifiedExitPass(res.data.exitPass);
                          else await fetchOrderHistory();
                        }}
                      />
                    ) : null}

                    <View>
                      {lines.map((item, idx) => (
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
                    </View>

                    <ReceiptTotals lines={lines} paid={order.totalPrice} />

                    {(() => {
                      const gst = computeGstBreakdown(order, matchedStore?.gstin);
                      return (
                        <View style={{ gap: 2 }}>
                          <Text variant="caption" tone="muted">
                            Taxable ₹{gst.taxableValue.toFixed(2)} · CGST ₹{gst.cgst.toFixed(2)} · SGST ₹{gst.sgst.toFixed(2)}
                          </Text>
                          {gst.slabs.map((slab) => (
                            <Text key={slab.rate} variant="caption" tone="muted">
                              {formatGstSlabLabel(slab)}
                            </Text>
                          ))}
                          <Text variant="caption" tone="muted">
                            GSTIN {gst.isGstinConfigured ? gst.gstin : 'pending registration'} · Ref {order.physicalBillRef || order.upiRef}
                          </Text>
                        </View>
                      );
                    })()}

                    <Button
                      label={sharedOrderId === order.orderId ? 'Invoice ready' : 'Share or print GST invoice'}
                      kind="secondary"
                      size="md"
                      icon={<Printer size={18} color={c.text} strokeWidth={2} />}
                      onPress={async () => {
                        await shareOrPrintGstInvoice(order, matchedStore?.gstin);
                        setSharedOrderId(order.orderId);
                        setTimeout(() => setSharedOrderId(null), 2000);
                      }}
                    />
                  </View>
                ) : null}
              </Card>
            );
          })}
        </View>
      )}
    </ScrollView>
  );
}

/** Offer discount and the amount paid, under the receipt lines, so the lines add up. */
function ReceiptTotals({ lines, paid }: { lines: ExitPassPayload['auditItems']; paid: number }) {
  const { c } = useTheme();
  const gross = lines.reduce((sum, i) => sum + i.storePrice * i.quantity, 0);
  const offers = Math.max(0, Math.round((gross - paid) * 100) / 100);
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: SPACE.md, gap: 4 }}>
      {offers > 0 ? (
        <View style={{ flexDirection: 'row' }}>
          <Text tone="green" style={{ flex: 1 }}>
            Offers
          </Text>
          <Text tone="green">− {rupees(offers)}</Text>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row' }}>
        <Text variant="bodyStrong" style={{ flex: 1 }}>
          Paid
        </Text>
        <Text variant="bodyStrong">{rupees(paid)}</Text>
      </View>
    </View>
  );
}
