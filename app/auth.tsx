import React, { useState, useEffect } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, FileText, LifeBuoy, LogOut, Ticket, Trash2 } from 'lucide-react-native';
import { useCartStore } from '../store/useCartStore';
import {
  isFirebasePhoneAuthConfigured,
  sendFirebasePhoneOtp,
  confirmFirebasePhoneOtp,
  clearFirebasePhoneSession,
  RECAPTCHA_CONTAINER_ID,
} from '../utils/firebasePhoneAuth';
import {
  isMsg91WidgetConfigured,
  initMsg91Headless,
  getMsg91WidgetConfig,
  sendMsg91Otp,
  verifyMsg91Otp,
  retryMsg91Otp,
  resetMsg91OtpSession,
} from '../utils/msg91OtpWidget';
import { SPACE } from '../theme/ec';
import { Button, Card, Field, Row, ScreenHeader, Text, useTheme } from '../components/ui';

export default function AuthScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const {
    legalAccepted,
    setLegalAccepted,
    userProfile,
    sessionToken,
    requestShopperOtp,
    loginWithOtp,
    loginWithFirebaseToken,
    loginWithMsg91Token,
    deleteMyAccount,
    logoutUser,
  } = useCartStore();


  const [name, setName] = useState(userProfile?.name || '');
  const [phone, setPhone] = useState(userProfile?.phone || '');
  const [otpSent, setOtpSent] = useState(false);
  const [otpInput, setOtpInput] = useState('');
  const [pilotOtpHint, setPilotOtpHint] = useState<string | null>(null);
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);
  const [retryCountUsed, setRetryCountUsed] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<string | null>(null);

  const isSignedIn = Boolean(userProfile?.isVerified && sessionToken);
  const usingMsg91Sms = isMsg91WidgetConfigured();
  const usingFirebaseSms = !usingMsg91Sms && isFirebasePhoneAuthConfigured();
  const otpLength = usingMsg91Sms ? getMsg91WidgetConfig().otpLength : 6;
  const maxRetries = usingMsg91Sms ? getMsg91WidgetConfig().retryCount : 3;

  useEffect(() => {
    if (usingMsg91Sms && !isSignedIn) {
      initMsg91Headless().catch(() => {});
    }
  }, [usingMsg91Sms, isSignedIn]);

  useEffect(() => {
    return () => {
      clearFirebasePhoneSession();
      resetMsg91OtpSession();
    };
  }, []);

  useEffect(() => {
    if (resendCooldownSec <= 0) return;
    const timer = setTimeout(() => {
      setResendCooldownSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [resendCooldownSec]);

  const handleRequestOtp = async () => {
    const cleanPhone = phone.replace(/\D/g, '');
    if (!name.trim()) {
      setErrorMsg('Please enter your name.');
      return;
    }
    if (cleanPhone.length !== 10) {
      setErrorMsg('Please enter a 10-digit mobile number.');
      return;
    }
    if (!legalAccepted) {
      setErrorMsg(
        'Please accept the Terms & Conditions and Privacy Policy to continue.'
      );
      return;
    }

    setErrorMsg(null);
    setStatusHint(null);
    setIsSubmitting(true);

    if (usingMsg91Sms) {
      const sendRes = await sendMsg91Otp(cleanPhone);
      if (!sendRes.ok) {
        setIsSubmitting(false);
        setErrorMsg(sendRes.error || 'Could not send SMS OTP.');
        return;
      }
      if (sendRes.autoVerifiedAccessToken) {
        const loginRes = await loginWithMsg91Token(
          name,
          sendRes.autoVerifiedAccessToken,
          cleanPhone
        );
        setIsSubmitting(false);
        if (!loginRes.ok) {
          setErrorMsg(loginRes.error || 'Could not complete SMS sign in.');
          return;
        }
        router.replace('/');
        return;
      }
      setIsSubmitting(false);
      setPilotOtpHint(null);
      setOtpInput('');
      setOtpSent(true);
      setRetryCountUsed(0);
      setResendCooldownSec(getMsg91WidgetConfig().retryTimeSec || 10);
      return;
    }

    if (usingFirebaseSms) {
      const fbRes = await sendFirebasePhoneOtp(cleanPhone);
      setIsSubmitting(false);
      if (!fbRes.ok) {
        setErrorMsg(fbRes.error || 'Could not send SMS OTP.');
        return;
      }
      setPilotOtpHint(null);
      setOtpInput('');
      setOtpSent(true);
      return;
    }

    const res = await requestShopperOtp(cleanPhone);
    setIsSubmitting(false);

    if (!res.ok) {
      setErrorMsg(res.error || 'Could not send verification code.');
      return;
    }

    setPilotOtpHint(res.pilotOtp || null);
    setOtpInput('');
    setOtpSent(true);
  };

  const handleRetryMsg91Otp = async (channel: '11' | '12') => {
    if (isSubmitting || resendCooldownSec > 0) return;
    setErrorMsg(null);
    setStatusHint(null);
    setIsSubmitting(true);

    const res = await retryMsg91Otp(channel);
    setIsSubmitting(false);

    if (!res.ok) {
      setErrorMsg(res.error || 'Could not resend OTP.');
      return;
    }

    setRetryCountUsed((prev) => prev + 1);
    setResendCooldownSec(getMsg91WidgetConfig().retryTimeSec || 10);
    setStatusHint(
      channel === '12'
        ? 'OTP sent to your WhatsApp.'
        : 'New OTP sent via SMS.'
    );
  };

  const handleVerifyOtp = async () => {
    const code = otpInput.trim();
    const otpRegex = new RegExp(`^\\d{${otpLength}}$`);
    if (!otpRegex.test(code)) {
      setErrorMsg(`Please enter the ${otpLength}-digit OTP.`);
      return;
    }

    setErrorMsg(null);
    setStatusHint(null);
    setIsSubmitting(true);

    if (usingMsg91Sms) {
      const verifyRes = await verifyMsg91Otp(code);
      if (!verifyRes.ok || !verifyRes.accessToken) {
        setIsSubmitting(false);
        setErrorMsg(verifyRes.error || 'Invalid OTP.');
        return;
      }
      const loginRes = await loginWithMsg91Token(
        name,
        verifyRes.accessToken,
        phone.replace(/\D/g, '').slice(-10)
      );
      setIsSubmitting(false);
      if (!loginRes.ok) {
        setErrorMsg(loginRes.error || 'Could not complete sign in.');
        return;
      }
      router.replace('/');
      return;
    }

    if (usingFirebaseSms) {
      const confirmRes = await confirmFirebasePhoneOtp(code);
      if (!confirmRes.ok || !confirmRes.idToken) {
        setIsSubmitting(false);
        setErrorMsg(confirmRes.error || 'OTP verification failed.');
        return;
      }
      const loginRes = await loginWithFirebaseToken(name, confirmRes.idToken);
      setIsSubmitting(false);
      if (!loginRes.ok) {
        setErrorMsg(loginRes.error || 'Could not complete sign in.');
        return;
      }
      router.replace('/');
      return;
    }

    const res = await loginWithOtp(name, phone, code);
    setIsSubmitting(false);

    if (!res.ok) {
      setErrorMsg(res.error || 'OTP verification failed.');
      return;
    }

    router.replace('/');
  };

  const resetOtpStep = () => {
    clearFirebasePhoneSession();
    resetMsg91OtpSession();
    setOtpSent(false);
    setOtpInput('');
    setPilotOtpHint(null);
    setStatusHint(null);
    setResendCooldownSec(0);
    setRetryCountUsed(0);
    setErrorMsg(null);
  };
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const page = { paddingHorizontal: SPACE.lg, paddingTop: insets.top + SPACE.lg, paddingBottom: insets.bottom + SPACE.xxxl };
  const userInitial = userProfile?.name ? userProfile.name.trim().charAt(0).toUpperCase() : 'U';

  // SIGNED IN: profile
  if (isSignedIn && userProfile) {
    if (userProfile.role === 'STORE_STAFF') {
      return (
        <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={page}>
          <ScreenHeader title="Account" onBack={goBack} />
          <Text tone="muted">Store staff use the ExpressCart Staff app.</Text>
          <Button label="Sign out" kind="danger" style={{ marginTop: SPACE.xl }} onPress={logoutUser} />
        </ScrollView>
      );
    }
    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={page} showsVerticalScrollIndicator={false}>
        <ScreenHeader title="Your account" onBack={goBack} />

        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.lg }}>
          <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: c.greenSoft, alignItems: 'center', justifyContent: 'center' }}>
            <Text variant="title" tone="green">
              {userInitial}
            </Text>
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text variant="heading" numberOfLines={1}>
              {userProfile.name}
            </Text>
            <Text tone="muted">+91 {userProfile.phone}</Text>
          </View>
        </Card>

        <Button label="Start shopping" style={{ marginTop: SPACE.xl }} onPress={() => router.push('/shop')} />

        <Card style={{ marginTop: SPACE.xl, paddingVertical: SPACE.xs }}>
          <Row icon={<Ticket size={20} color={c.text} strokeWidth={2} />} title="Passes and receipts" onPress={() => router.push('/orders')} />
          <Row icon={<FileText size={20} color={c.text} strokeWidth={2} />} title="Terms, privacy and refunds" onPress={() => router.push('/legal')} divider />
          <Row icon={<LifeBuoy size={20} color={c.text} strokeWidth={2} />} title="Help and complaints" onPress={() => router.push('/legal?tab=contact')} divider />
        </Card>

        <Card style={{ marginTop: SPACE.lg, paddingVertical: SPACE.xs }}>
          <Row icon={<LogOut size={20} color={c.danger} strokeWidth={2} />} title="Sign out" danger onPress={logoutUser} />
          <Row
            icon={<Trash2 size={20} color={c.danger} strokeWidth={2} />}
            title="Delete my account and data"
            danger
            divider
            onPress={() => {
              setDeleteFeedback(null);
              setConfirmDeleteOpen((prev) => !prev);
            }}
          />
        </Card>

        {confirmDeleteOpen ? (
          <Card tone="danger" style={{ marginTop: SPACE.lg, gap: SPACE.sm }}>
            <Text variant="heading" tone="danger">
              Delete your account for good?
            </Text>
            <Text variant="caption" tone="danger">
              This removes your name, mobile number and sign-in records, as India's data protection law (DPDP Act 2023)
              allows. Bill totals stay on past GST invoices without your name, because tax law requires it.
            </Text>
            {deleteFeedback ? (
              <Text variant="label" tone="danger">
                {deleteFeedback}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: SPACE.sm, marginTop: SPACE.sm }}>
              <Button label="Keep it" kind="secondary" size="md" style={{ flex: 1 }} disabled={deletingAccount} onPress={() => setConfirmDeleteOpen(false)} />
              <Button
                label="Delete"
                kind="danger"
                size="md"
                style={{ flex: 1, backgroundColor: c.danger }}
                loading={deletingAccount}
                onPress={async () => {
                  setDeleteFeedback(null);
                  setDeletingAccount(true);
                  const res = await deleteMyAccount();
                  setDeletingAccount(false);
                  if (!res.ok) {
                    setDeleteFeedback(res.error || 'Could not delete your account right now.');
                    return;
                  }
                  setConfirmDeleteOpen(false);
                  setName('');
                  setPhone('');
                  setOtpSent(false);
                  setOtpInput('');
                  setStatusHint('Your account and personal data have been deleted.');
                }}
              />
            </View>
          </Card>
        ) : null}
      </ScrollView>
    );
  }

  // SIGN IN
  const cleanPhone = phone.replace(/\D/g, '');
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={page}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <ScreenHeader title="" onBack={goBack} />

      <Text variant="display" accessibilityRole="header">
        {otpSent ? 'Enter the code' : 'Sign in'}
      </Text>
      <Text tone="muted" style={{ marginTop: SPACE.sm, marginBottom: SPACE.xxl }}>
        {otpSent
          ? `We sent a ${otpLength}-digit code to +91 ${cleanPhone}.`
          : 'Your phone number is your account. We send a one-time code to check it is you.'}
      </Text>

      {statusHint && !otpSent ? (
        <Card tone="green" style={{ marginBottom: SPACE.lg }}>
          <Text variant="label" tone="green">
            {statusHint}
          </Text>
        </Card>
      ) : null}

      {!otpSent ? (
        <View style={{ gap: SPACE.lg }}>
          <Field label="Your name" value={name} onChangeText={setName} placeholder="Aarav Sharma" autoComplete="name" textContentType="name" />
          <Field
            label="Mobile number"
            prefix="+91"
            value={phone}
            onChangeText={(t) => setPhone(t.replace(/\D/g, '').slice(0, 10))}
            placeholder="98765 43210"
            keyboardType="phone-pad"
            maxLength={10}
            autoComplete="tel-national"
            textContentType="telephoneNumber"
            onSubmitEditing={handleRequestOtp}
          />

          <Pressable
            onPress={() => {
              setLegalAccepted(!legalAccepted);
              setErrorMsg(null);
            }}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: legalAccepted }}
            style={{ flexDirection: 'row', gap: SPACE.md, alignItems: 'flex-start', paddingVertical: SPACE.xs }}
          >
            <View
              style={{
                width: 24,
                height: 24,
                borderRadius: 7,
                borderWidth: 2,
                borderColor: legalAccepted ? c.green : c.border,
                backgroundColor: legalAccepted ? c.green : 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
                marginTop: 1,
              }}
            >
              {legalAccepted ? <Check size={15} color={c.onGreen} strokeWidth={3} /> : null}
            </View>
            <Text variant="caption" tone="muted" style={{ flex: 1, lineHeight: 19 }}>
              I agree to the{' '}
              <Text variant="caption" tone="green" onPress={() => router.push('/legal?tab=terms')}>
                Terms
              </Text>
              ,{' '}
              <Text variant="caption" tone="green" onPress={() => router.push('/legal?tab=privacy')}>
                Privacy Policy
              </Text>{' '}
              and{' '}
              <Text variant="caption" tone="green" onPress={() => router.push('/legal?tab=refunds')}>
                Refund Policy
              </Text>
              , including bag checks at the exit.
            </Text>
          </Pressable>
        </View>
      ) : (
        <View style={{ gap: SPACE.md }}>
          {pilotOtpHint ? (
            <Card tone="amber">
              <Text variant="label" tone="amber">
                Test mode: SMS is not set up yet. Your code is {pilotOtpHint}
              </Text>
            </Card>
          ) : null}
          <Field
            big
            value={otpInput}
            onChangeText={(t) => setOtpInput(t.replace(/\D/g, '').slice(0, otpLength))}
            placeholder={'•'.repeat(otpLength)}
            keyboardType="number-pad"
            maxLength={otpLength}
            autoFocus
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            onSubmitEditing={handleVerifyOtp}
            accessibilityLabel={`${otpLength}-digit code`}
            style={{ textAlign: 'center' }}
          />
          {statusHint ? (
            <Text variant="caption" tone="green" style={{ textAlign: 'center' }}>
              {statusHint}
            </Text>
          ) : null}
        </View>
      )}

      {errorMsg ? (
        <Card tone="danger" style={{ marginTop: SPACE.lg }}>
          <Text variant="label" tone="danger">
            {errorMsg}
          </Text>
        </Card>
      ) : null}

      <Button
        label={!otpSent ? (isSubmitting ? 'Sending code…' : 'Send code') : isSubmitting ? 'Checking…' : 'Continue'}
        loading={isSubmitting}
        style={{ marginTop: SPACE.xxl }}
        disabled={!otpSent ? !name.trim() || cleanPhone.length !== 10 : otpInput.length !== otpLength}
        onPress={otpSent ? handleVerifyOtp : handleRequestOtp}
      />

      {otpSent ? (
        <View style={{ flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: SPACE.xs, marginTop: SPACE.md }}>
          {usingMsg91Sms ? (
            resendCooldownSec > 0 ? (
              <Text variant="label" tone="muted" style={{ paddingVertical: SPACE.md }}>
                Resend in {resendCooldownSec}s
              </Text>
            ) : retryCountUsed < maxRetries ? (
              <>
                <Button label="Send SMS again" kind="ghost" size="sm" disabled={isSubmitting} onPress={() => handleRetryMsg91Otp('11')} />
                <Button label="Send on WhatsApp" kind="ghost" size="sm" disabled={isSubmitting} onPress={() => handleRetryMsg91Otp('12')} />
              </>
            ) : (
              <Text variant="label" tone="muted" style={{ paddingVertical: SPACE.md }}>
                No more resends. Try again later.
              </Text>
            )
          ) : (
            <Button label="Send code again" kind="ghost" size="sm" disabled={isSubmitting} onPress={handleRequestOtp} />
          )}
          <Button label="Change number" kind="ghost" size="sm" onPress={resetOtpStep} />
        </View>
      ) : null}

      <View nativeID={RECAPTCHA_CONTAINER_ID} />

      {Platform.OS === 'web' && !otpSent ? (
        <Pressable
          onPress={() => {
            if (typeof window !== 'undefined') window.location.assign('/staff');
          }}
          accessibilityRole="link"
          style={{ marginTop: SPACE.xxxl, alignItems: 'center', paddingVertical: SPACE.md }}
        >
          <Text variant="caption" tone="muted">
            Store staff?{' '}
            <Text variant="caption" tone="green">
              Open ExpressCart Staff
            </Text>
          </Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}
