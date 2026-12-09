import React, { useState, useEffect } from 'react';
import { ScrollView, View } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCartStore } from '../store/useCartStore';
import { RADII, SPACE } from '../theme/ec';
import { Button, Card, Glass, ScreenHeader, Segmented, Text, useTheme } from '../components/ui';

type LegalTab = 'terms' | 'privacy' | 'refunds' | 'contact';

interface LegalSection {
  title: string;
  body: string;
}

const SUPPORT_EMAIL =
  process.env.EXPO_PUBLIC_SUPPORT_EMAIL || 'support@silvyos.in';
const PRIVACY_EMAIL =
  process.env.EXPO_PUBLIC_PRIVACY_EMAIL || 'privacy@silvyos.in';
const SUPPORT_PHONE =
  process.env.EXPO_PUBLIC_SUPPORT_PHONE ||
  'Available via support email & participating store help desks';
const BUSINESS_ADDRESS =
  process.env.EXPO_PUBLIC_BUSINESS_ADDRESS || 'SilvyOS (ExpressCart India), India';

const TERMS_SECTIONS: LegalSection[] = [
  {
    title: '1. Scope & Service Operator',
    body: 'ExpressCart India is operated by SilvyOS for participating Indian retail partner stores. By signing in, scanning products in-store, or checking out on ExpressCart India, you agree to these Terms & Conditions.',
  },
  {
    title: '2. Account & SMS OTP Verification',
    body: 'Customer sign-in requires a valid 10-digit Indian mobile number verified via one-time SMS OTP (delivered via MSG91). Store staff terminal access requires a store-issued Employee ID and secret Staff PIN verified by the server.',
  },
  {
    title: '3. Scan-As-You-Shop & Family Carts',
    body: 'Every physical item placed into your basket, shopping bag, or live-synced family cart must be scanned before payment. Items scanned in one store branch may only be purchased and cleared at that store.',
  },
  {
    title: '4. Pricing, GST & Razorpay Payments',
    body: 'All product prices are listed in INR inclusive of applicable per-item Indian GST slabs (0%, 5%, 12%, 18%, or 28%), itemized on your GST invoice. All online payments are processed exclusively via Razorpay (PCI-DSS compliant, RBI-regulated payment aggregator). ExpressCart does not operate a prepaid wallet or bypass payment verification.',
  },
  {
    title: '5. Exit Gate Verification, Single-Use QR & 45-Minute Expiry',
    body: 'Completed online payments generate a cryptographically signed, single-use Exit Pass QR valid for 45 minutes from payment. Exit staff scan your QR (with server-enforced reuse protection), may perform a random 2 to 5 item spot-check, and verify basket weight using a connected exit weighing scale or manual check (±75 g packaging tolerance).',
  },
  {
    title: '6. Assisted Counter Checkout & Physical Bill Clearance',
    body: 'Participating stores may route an order to a manned POS billing counter when manual assistance is required. When an order is billed or re-billed at a physical counter, the digital QR pass is permanently closed to prevent reuse.',
  },
  {
    title: '7. Anti-Theft & Misuse Policy',
    body: 'Deliberate barcode swapping, concealing unscanned merchandise, obstructing Cart-Watch camera/weight checks, or attempting to reuse an already-used or expired QR pass violates store rules and applicable provisions of Indian law (including the Bharatiya Nyaya Sanhita, 2023) and may result in suspension of self-checkout access.',
  },
  {
    title: '8. Governing Law & Jurisdiction',
    body: 'These Terms & Conditions are governed by the laws of India, with disputes subject to applicable Indian consumer and civil jurisdiction.',
  },
];

const PRIVACY_SECTIONS: LegalSection[] = [
  {
    title: '1. DPDP Act 2023 & IT Act 2000 Compliance',
    body: 'SilvyOS processes personal data in accordance with India’s Digital Personal Data Protection Act, 2023 (DPDP Act) and the Information Technology Act, 2000. We collect only the minimum information required for OTP login, GST billing, store selection, and exit gate verification.',
  },
  {
    title: '2. Personal Data We Collect',
    body: 'We process your name, 10-digit Indian mobile number, SMS OTP verification metadata (via MSG91), optional GPS coordinates (only when you tap "Use current location" to detect the nearest participating store), consent timestamp/version, and itemized order/GST receipt history. ExpressCart never collects your full 12-digit Aadhaar number or biometrics.',
  },
  {
    title: '3. Camera, Cart-Watch & Scale Privacy (On-Device Only)',
    body: 'Live camera frames used for scanning barcodes/QR passes and running real-time on-device Cart-Watch checks (covered-lens check, unscanned basket motion, and packaging color comparison) are processed strictly in temporary device memory and discarded immediately. No video, photos, facial geometry, or audio are ever recorded or uploaded.',
  },
  {
    title: '4. Payment & Refund Security (Razorpay)',
    body: 'Online payments and refunds are processed directly by Razorpay. ExpressCart never accesses, transmits, or stores your UPI PIN, netbanking password, or full card CVV/credentials.',
  },
  {
    title: '5. Data Retention & Statutory GST Records',
    body: 'Your account profile is retained while your account stays active. If you delete your account, your name, mobile number, and OTP challenges are permanently erased; historical invoice numbers and GST tax totals are anonymized ("Deleted User") strictly to comply with statutory Indian GST accounting laws.',
  },
  {
    title: '6. Your Rights & Account Deletion',
    body: `Under the DPDP Act 2023, you have the right to access your data, withdraw consent, or permanently delete your account and personal data anytime inside Account -> "Delete my account & data" or by emailing ${PRIVACY_EMAIL} (response within 48 hours).`,
  },
];

const REFUND_SECTIONS: LegalSection[] = [
  {
    title: '1. Order Modifications & Cancellations',
    body: 'You may add or remove items freely in your cart prior to payment. Once an online payment is completed, if you need to change items or switch to counter billing before exiting the store, inform exit gate staff to route the order for a physical POS counter re-bill.',
  },
  {
    title: '2. Counter Re-Bill Refunds via Razorpay',
    body: 'If an online-paid ExpressCart order is fully re-billed at a physical store POS counter and cleared by store staff as a full re-bill, ExpressCart automatically initiates a full refund through Razorpay back to your original payment method (UPI, card, or netbanking). Your Razorpay Refund ID is displayed on Passes & receipts.',
  },
  {
    title: '3. Failed or Duplicate Payment Debits',
    body: 'If money was debited from your bank or UPI account for a failed, timed-out, or unconfirmed checkout where no active Exit Pass was issued, Razorpay automatically reverses the uncaptured/failed payment to your source account.',
  },
  {
    title: '4. Refund Settlement Timeline',
    body: 'Once initiated via Razorpay, refunds are processed immediately by our system and typically reflect in your UPI app, bank account, or card statement within 5 to 7 business days depending on your issuing bank or card network.',
  },
  {
    title: '5. Post-Exit Product Returns & Exchanges',
    body: 'Returns, damaged product replacements, or exchanges after you have exited the store are governed by the participating retail store’s return policy and handled directly at the store customer service desk upon presenting your ExpressCart GST tax invoice or physical POS receipt.',
  },
  {
    title: '6. Refund Support',
    body: `If an approved refund has not settled within 7 business days, email ${SUPPORT_EMAIL} with your Order ID, store name, and Razorpay Payment/Refund ID for priority tracking.`,
  },
];

const CONTACT_SECTIONS: LegalSection[] = [
  {
    title: 'Service Operator',
    body: `SilvyOS (ExpressCart India)\nAddress: ${BUSINESS_ADDRESS}`,
  },
  {
    title: 'Customer, Billing & Refund Support',
    body: `Email: ${SUPPORT_EMAIL}\nPhone / Desk: ${SUPPORT_PHONE}\nHours: Monday to Saturday, 9:00 AM – 7:00 PM IST`,
  },
  {
    title: 'Grievance Officer (DPDP Act 2023 & IT Rules 2021)',
    body: `Name: Priyanshu Kottapalli\nEmail: ${PRIVACY_EMAIL}\nSupport Email: ${SUPPORT_EMAIL}\nAcknowledgement & Resolution: Within 48 hours of receipt`,
  },
  {
    title: 'Participating Store Disputes',
    body: 'For in-store item swaps, damaged goods, or counter billing queries, please also share your ExpressCart Order ID and Store GSTIN shown on your GST Tax Invoice.',
  },
];

function normalizeTab(raw?: string): LegalTab {
  if (raw === 'privacy') return 'privacy';
  if (raw === 'refunds' || raw === 'refund') return 'refunds';
  if (raw === 'contact') return 'contact';
  return 'terms';
}

export default function LegalScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string }>();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const {
    legalAccepted,
    legalAcceptedAt,
    setLegalAccepted,
    userProfile,
    sessionToken,
  } = useCartStore();


  const [activeTab, setActiveTab] = useState<LegalTab>(() =>
    normalizeTab(params.tab)
  );

  useEffect(() => {
    if (params.tab) {
      setActiveTab(normalizeTab(params.tab));
    }
  }, [params.tab]);

  const sections =
    activeTab === 'terms'
      ? TERMS_SECTIONS
      : activeTab === 'privacy'
      ? PRIVACY_SECTIONS
      : activeTab === 'refunds'
      ? REFUND_SECTIONS
      : CONTACT_SECTIONS;

  const pageTitle =
    activeTab === 'terms'
      ? 'Terms and conditions'
      : activeTab === 'privacy'
      ? 'Privacy policy'
      : activeTab === 'refunds'
      ? 'Refunds and cancellations'
      : 'Help and complaints';

  const handleConfirmConsent = () => {
    setLegalAccepted(true);
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: SPACE.lg, paddingTop: insets.top + SPACE.lg, paddingBottom: insets.bottom + 180 }}
        showsVerticalScrollIndicator={false}
      >
        <ScreenHeader title="Terms and privacy" onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))} />

        <Segmented
          options={[
            { value: 'terms', label: 'Terms' },
            { value: 'privacy', label: 'Privacy' },
            { value: 'refunds', label: 'Refunds' },
            { value: 'contact', label: 'Help' },
          ]}
          value={activeTab}
          onChange={setActiveTab}
        />

        <Text variant="title" style={{ marginTop: SPACE.xxl }} accessibilityRole="header">
          {pageTitle}
        </Text>
        <Text variant="caption" tone="muted" style={{ marginTop: 4, marginBottom: SPACE.lg }}>
          Version 2.0 · Updated 3 Dec 2026 · Governed by the laws of India
        </Text>

        <View style={{ gap: SPACE.md }}>
          {sections.map((section) => (
            <Card key={section.title}>
              <Text variant="bodyStrong">{section.title}</Text>
              <Text tone="muted" style={{ marginTop: SPACE.xs, lineHeight: 22 }} selectable>
                {section.body}
              </Text>
            </Card>
          ))}
        </View>

        {(activeTab === 'privacy' || activeTab === 'contact') && Boolean(userProfile?.isVerified && sessionToken) ? (
          <Button label="Manage or delete my account" kind="ghost" size="md" style={{ marginTop: SPACE.lg }} onPress={() => router.push('/auth')} />
        ) : null}
      </ScrollView>

      <Glass radius={RADII.xl} style={{ position: 'absolute', left: SPACE.md, right: SPACE.md, bottom: insets.bottom + 16 }}>
        <View style={{ padding: SPACE.sm, gap: SPACE.xs }}>
          <Text variant="tiny" tone={legalAccepted ? 'green' : 'muted'} style={{ textAlign: 'center', paddingTop: 2 }}>
            {legalAccepted
              ? `You agreed${legalAcceptedAt ? ` on ${new Date(legalAcceptedAt).toLocaleDateString('en-IN')}` : ''}`
              : 'You need to agree before you can pay'}
          </Text>
          <Button label={legalAccepted ? 'Done' : 'I agree'} onPress={handleConfirmConsent} />
        </View>
      </Glass>
    </View>
  );
}
