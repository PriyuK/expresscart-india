import React, { useState, useMemo, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
  ScrollView,
  SafeAreaView,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { ChevronRight, LogOut, Check } from 'lucide-react-native';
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

export default function AuthScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string }>();
  const {
    isDarkMode,
    legalAccepted,
    setLegalAccepted,
    userProfile,
    sessionToken,
    requestShopperOtp,
    loginWithOtp,
    loginWithFirebaseToken,
    loginWithMsg91Token,
    loginAsStaff,
    deleteMyAccount,
    logoutUser,
  } = useCartStore();

  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  const [authTab, setAuthTab] = useState<'shopper' | 'staff'>(
    params.mode === 'staff' ? 'staff' : 'shopper'
  );
  const [name, setName] = useState(userProfile?.name || '');
  const [phone, setPhone] = useState(userProfile?.phone || '');
  const [employeeId, setEmployeeId] = useState(
    userProfile?.employeeId || ''
  );
  const [staffPin, setStaffPin] = useState('');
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

  const handleStaffLogin = async () => {
    if (!employeeId.trim()) {
      setErrorMsg('Please enter your employee ID (e.g. EMP-101).');
      return;
    }
    if (!/^\d{4,6}$/.test(staffPin.trim())) {
      setErrorMsg('Please enter your 4 to 6 digit Staff PIN.');
      return;
    }
    if (!legalAccepted) {
      setErrorMsg(
        'Please accept the Terms & Conditions and Privacy Policy to continue.'
      );
      return;
    }

    setErrorMsg(null);
    setIsSubmitting(true);
    const res = await loginAsStaff({
      employeeId,
      staffPin,
    });
    setIsSubmitting(false);

    if (!res.ok) {
      setErrorMsg(res.error || 'Invalid Employee ID or Staff PIN.');
      return;
    }

    router.replace('/guard');
  };

  const userInitial =
    userProfile?.name ? userProfile.name.trim().charAt(0).toUpperCase() : 'U';

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {isSignedIn && userProfile ? (
          userProfile.role === 'STORE_STAFF' ? (
            /* SIGNED-IN STORE STAFF */
            <View>
              <View style={styles.profileHeader}>
                <View style={styles.avatarLarge}>
                  <Text style={styles.avatarInitialText}>{userInitial}</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.profileName} numberOfLines={1}>
                    {userProfile.name}
                  </Text>
                  <Text style={styles.profileMeta} numberOfLines={1}>
                    Staff {userProfile.employeeId} · +91 {userProfile.phone}
                  </Text>
                </View>
              </View>

              <TouchableOpacity
                style={styles.primaryButton}
                onPress={() => router.replace('/guard')}
                activeOpacity={0.88}
              >
                <Text style={styles.primaryButtonLabel}>
                  Open staff terminal
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.signOutRow}
                onPress={logoutUser}
                activeOpacity={0.7}
              >
                <LogOut
                  size={ICON.size}
                  color={COLORS.danger}
                  strokeWidth={ICON.strokeWidth}
                />
                <Text style={styles.signOutText}>Sign out</Text>
              </TouchableOpacity>
            </View>
          ) : (
            /* SIGNED-IN SHOPPER */
            <View>
              <View style={styles.profileHeader}>
                <View style={styles.avatarLarge}>
                  <Text style={styles.avatarInitialText}>{userInitial}</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.profileName} numberOfLines={1}>
                    {userProfile.name}
                  </Text>
                  <Text style={styles.profileMeta}>+91 {userProfile.phone}</Text>
                </View>
              </View>

              <TouchableOpacity
                style={styles.primaryButton}
                onPress={() => router.push('/shop')}
                activeOpacity={0.88}
              >
                <Text style={styles.primaryButtonLabel}>Start shopping</Text>
              </TouchableOpacity>

              <View style={styles.plainListSection}>
                <TouchableOpacity
                  style={styles.plainListRow}
                  onPress={() => router.push('/orders')}
                  activeOpacity={0.7}
                >
                  <Text style={styles.plainListLabel}>Passes & receipts</Text>
                  <ChevronRight
                    size={ICON.size}
                    color={COLORS.textSecondary}
                    strokeWidth={ICON.strokeWidth}
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.plainListRow, styles.plainListDivider]}
                  onPress={() => router.push('/legal')}
                  activeOpacity={0.7}
                >
                  <Text style={styles.plainListLabel}>
                    Terms, privacy & refund policy
                  </Text>
                  <ChevronRight
                    size={ICON.size}
                    color={COLORS.textSecondary}
                    strokeWidth={ICON.strokeWidth}
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.plainListRow, styles.plainListDivider]}
                  onPress={() => router.push('/legal?tab=contact')}
                  activeOpacity={0.7}
                >
                  <Text style={styles.plainListLabel}>
                    Contact & grievance desk
                  </Text>
                  <ChevronRight
                    size={ICON.size}
                    color={COLORS.textSecondary}
                    strokeWidth={ICON.strokeWidth}
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.plainListRow, styles.plainListDivider]}
                  onPress={logoutUser}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.plainListLabel, { color: COLORS.danger }]}>
                    Sign out
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.plainListRow, styles.plainListDivider]}
                  onPress={() => {
                    setDeleteFeedback(null);
                    setConfirmDeleteOpen((prev) => !prev);
                  }}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.plainListLabel, { color: COLORS.danger }]}>
                    Delete my account & data
                  </Text>
                </TouchableOpacity>
              </View>

              {confirmDeleteOpen && (
                <View style={styles.deleteConfirmCard}>
                  <Text style={styles.deleteConfirmTitle}>
                    Permanently delete your account?
                  </Text>
                  <Text style={styles.deleteConfirmBody}>
                    This removes your profile, mobile number, and OTP records
                    under India’s DPDP Act 2023. Tax totals on past GST
                    invoices remain anonymized as required by law.
                  </Text>
                  {deleteFeedback && (
                    <Text style={styles.errorText}>{deleteFeedback}</Text>
                  )}
                  <View style={styles.deleteActionsRow}>
                    <TouchableOpacity
                      style={styles.deleteCancelBtn}
                      disabled={deletingAccount}
                      onPress={() => setConfirmDeleteOpen(false)}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.deleteCancelText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.deleteConfirmBtn}
                      disabled={deletingAccount}
                      onPress={async () => {
                        setDeleteFeedback(null);
                        setDeletingAccount(true);
                        const res = await deleteMyAccount();
                        setDeletingAccount(false);
                        if (!res.ok) {
                          setDeleteFeedback(
                            res.error || 'Could not delete account right now.'
                          );
                          return;
                        }
                        setConfirmDeleteOpen(false);
                        setName('');
                        setPhone('');
                        setOtpSent(false);
                        setOtpInput('');
                        setStatusHint(
                          'Your account and personal data have been permanently deleted.'
                        );
                      }}
                      activeOpacity={0.85}
                    >
                      <Text style={styles.deleteConfirmBtnText}>
                        {deletingAccount ? 'Deleting...' : 'Confirm delete'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
            </View>
          )
        ) : (
          /* SIGN-IN FLOW */
          <View>
            <View style={styles.introBlock}>
              <Text style={styles.pageTitle}>
                {authTab === 'staff' ? 'Staff sign in' : 'Sign in'}
              </Text>
              <Text style={styles.pageBody}>
                {authTab === 'staff'
                  ? 'Enter your Employee ID and Staff PIN assigned by your store.'
                  : usingMsg91Sms
                  ? 'Enter your mobile number to receive a 4-digit SMS OTP.'
                  : 'Enter your mobile number to receive a 6-digit verification OTP.'}
              </Text>
            </View>

            {authTab === 'staff' ? (
              <View style={styles.formSection}>
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Employee ID</Text>
                  <TextInput
                    style={styles.textInput}
                    value={employeeId}
                    onChangeText={(t) => setEmployeeId(t.toUpperCase())}
                    placeholder="EMP-101"
                    placeholderTextColor={COLORS.textSecondary}
                    autoCapitalize="characters"
                  />
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Staff PIN</Text>
                  <TextInput
                    style={styles.textInput}
                    value={staffPin}
                    onChangeText={(t) =>
                      setStaffPin(t.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="4 to 6 digit PIN"
                    placeholderTextColor={COLORS.textSecondary}
                    keyboardType="numeric"
                    secureTextEntry
                    maxLength={6}
                  />
                </View>

                <View style={styles.consentRow}>
                  <TouchableOpacity
                    style={[
                      styles.consentCheckbox,
                      legalAccepted && styles.consentCheckboxChecked,
                    ]}
                    onPress={() => {
                      setLegalAccepted(!legalAccepted);
                      setErrorMsg(null);
                    }}
                    activeOpacity={0.75}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: legalAccepted }}
                  >
                    {legalAccepted && (
                      <Check
                        size={14}
                        color={COLORS.white}
                        strokeWidth={ICON.strokeWidth}
                      />
                    )}
                  </TouchableOpacity>

                  <View style={styles.consentTextWrap}>
                    <Text style={styles.consentText}>
                      I agree to the{' '}
                      <Text
                        style={styles.consentLink}
                        onPress={() => router.push('/legal?tab=terms')}
                      >
                        Terms & Conditions
                      </Text>
                      ,{' '}
                      <Text
                        style={styles.consentLink}
                        onPress={() => router.push('/legal?tab=privacy')}
                      >
                        Privacy Policy
                      </Text>
                      , and{' '}
                      <Text
                        style={styles.consentLink}
                        onPress={() => router.push('/legal?tab=refunds')}
                      >
                        Refund Policy
                      </Text>{' '}
                      (incl. exit gate verification).
                    </Text>
                  </View>
                </View>

                {errorMsg && <Text style={styles.errorText}>{errorMsg}</Text>}

                <TouchableOpacity
                  style={styles.primaryButton}
                  disabled={isSubmitting}
                  onPress={handleStaffLogin}
                  activeOpacity={0.88}
                >
                  <Text style={styles.primaryButtonLabel}>
                    {isSubmitting
                      ? 'Verifying...'
                      : 'Verify & open staff terminal'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.formSection}>
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Your name</Text>
                  <TextInput
                    style={styles.textInput}
                    value={name}
                    onChangeText={setName}
                    placeholder="Aarav Sharma"
                    placeholderTextColor={COLORS.textSecondary}
                    editable={!otpSent}
                  />
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Mobile number</Text>
                  <View style={styles.phoneInputRow}>
                    <View style={styles.countryPrefix}>
                      <Text style={styles.countryPrefixText}>+91</Text>
                    </View>
                    <TextInput
                      style={[styles.textInput, { flex: 1 }]}
                      value={phone}
                      onChangeText={(t) =>
                        setPhone(t.replace(/\D/g, '').slice(0, 10))
                      }
                      placeholder="10-digit mobile number"
                      placeholderTextColor={COLORS.textSecondary}
                      keyboardType="phone-pad"
                      maxLength={10}
                      editable={!otpSent}
                    />
                  </View>
                </View>

                {otpSent && (
                  <View style={styles.fieldGroup}>
                    <Text style={styles.fieldLabel}>
                      {otpLength}-digit OTP sent to +91 {phone}
                    </Text>
                    {pilotOtpHint && (
                      <View style={styles.pilotBanner}>
                        <Text style={styles.pilotBannerText}>
                          SMS gateway not configured · Pilot OTP: {pilotOtpHint}
                        </Text>
                      </View>
                    )}
                    <TextInput
                      style={[styles.textInput, styles.otpTextInput]}
                      value={otpInput}
                      onChangeText={(t) =>
                        setOtpInput(t.replace(/\D/g, '').slice(0, otpLength))
                      }
                      placeholder={'•'.repeat(otpLength)}
                      placeholderTextColor={COLORS.textSecondary}
                      keyboardType="numeric"
                      maxLength={otpLength}
                      autoFocus
                      autoComplete="one-time-code"
                      textContentType="oneTimeCode"
                      onSubmitEditing={handleVerifyOtp}
                    />
                    {statusHint && (
                      <Text style={styles.statusHintText}>{statusHint}</Text>
                    )}
                  </View>
                )}

                <View style={styles.consentRow}>
                  <TouchableOpacity
                    style={[
                      styles.consentCheckbox,
                      legalAccepted && styles.consentCheckboxChecked,
                    ]}
                    onPress={() => {
                      setLegalAccepted(!legalAccepted);
                      setErrorMsg(null);
                    }}
                    activeOpacity={0.75}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: legalAccepted }}
                  >
                    {legalAccepted && (
                      <Check
                        size={14}
                        color={COLORS.white}
                        strokeWidth={ICON.strokeWidth}
                      />
                    )}
                  </TouchableOpacity>

                  <View style={styles.consentTextWrap}>
                    <Text style={styles.consentText}>
                      I agree to the{' '}
                      <Text
                        style={styles.consentLink}
                        onPress={() => router.push('/legal?tab=terms')}
                      >
                        Terms & Conditions
                      </Text>
                      ,{' '}
                      <Text
                        style={styles.consentLink}
                        onPress={() => router.push('/legal?tab=privacy')}
                      >
                        Privacy Policy
                      </Text>
                      , and{' '}
                      <Text
                        style={styles.consentLink}
                        onPress={() => router.push('/legal?tab=refunds')}
                      >
                        Refund Policy
                      </Text>{' '}
                      (incl. exit gate verification).
                    </Text>
                  </View>
                </View>

                {errorMsg && <Text style={styles.errorText}>{errorMsg}</Text>}

                <TouchableOpacity
                  style={styles.primaryButton}
                  disabled={isSubmitting}
                  onPress={otpSent ? handleVerifyOtp : handleRequestOtp}
                  activeOpacity={0.88}
                >
                  <Text style={styles.primaryButtonLabel}>
                    {!otpSent
                      ? isSubmitting
                        ? 'Sending OTP...'
                        : 'Send OTP'
                      : isSubmitting
                      ? 'Verifying...'
                      : 'Verify & continue'}
                  </Text>
                </TouchableOpacity>

                {otpSent && (
                  <View style={styles.otpActionsRow}>
                    {usingMsg91Sms ? (
                      resendCooldownSec > 0 ? (
                        <Text style={styles.cooldownText}>
                          Resend OTP in {resendCooldownSec}s
                        </Text>
                      ) : retryCountUsed < maxRetries ? (
                        <View style={styles.resendGroup}>
                          <TouchableOpacity
                            style={styles.otpActionLink}
                            disabled={isSubmitting}
                            onPress={() => handleRetryMsg91Otp('11')}
                          >
                            <Text style={styles.switchRoleText}>Resend SMS</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={styles.otpActionLink}
                            disabled={isSubmitting}
                            onPress={() => handleRetryMsg91Otp('12')}
                          >
                            <Text style={styles.switchRoleText}>WhatsApp</Text>
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <Text style={styles.cooldownText}>
                          Resend limit reached
                        </Text>
                      )
                    ) : (
                      <TouchableOpacity
                        style={styles.otpActionLink}
                        disabled={isSubmitting}
                        onPress={handleRequestOtp}
                      >
                        <Text style={styles.switchRoleText}>Resend OTP</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      style={styles.otpActionLink}
                      onPress={() => {
                        clearFirebasePhoneSession();
                        resetMsg91OtpSession();
                        setOtpSent(false);
                        setOtpInput('');
                        setPilotOtpHint(null);
                        setStatusHint(null);
                        setResendCooldownSec(0);
                        setRetryCountUsed(0);
                        setErrorMsg(null);
                      }}
                    >
                      <Text style={styles.switchRoleText}>
                        Change number
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}

                <View nativeID={RECAPTCHA_CONTAINER_ID} />
              </View>
            )}

            <TouchableOpacity
              style={styles.switchRoleLink}
              onPress={() => {
                clearFirebasePhoneSession();
                resetMsg91OtpSession();
                setAuthTab(authTab === 'shopper' ? 'staff' : 'shopper');
                setOtpSent(false);
                setOtpInput('');
                setPilotOtpHint(null);
                setStatusHint(null);
                setResendCooldownSec(0);
                setRetryCountUsed(0);
                setErrorMsg(null);
              }}
            >
              <Text style={styles.switchRoleText}>
                {authTab === 'shopper'
                  ? 'Store staff? Sign in here'
                  : 'Back to customer sign in'}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (COLORS: ThemeColors) => StyleSheet.create({
  safeArea: {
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
  pageTitle: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.titleSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
    letterSpacing: -0.3,
    marginBottom: SPACING.xs,
  },
  pageBody: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    lineHeight: 22,
  },
  formSection: {
    gap: SPACING.page,
  },
  fieldGroup: {
    gap: SPACING.xs,
  },
  fieldLabel: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  pilotBanner: {
    backgroundColor: COLORS.tagBg,
    borderRadius: RADIUS.card,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
  },
  pilotBannerText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.tagText,
  },
  textInput: {
    height: 48,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    paddingHorizontal: SPACING.page,
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textPrimary,
  },
  otpTextInput: {
    height: 54,
    fontSize: 22,
    fontWeight: TYPOGRAPHY.weightSemibold,
    letterSpacing: 12,
    textAlign: 'center',
  },
  statusHintText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.accent,
    marginTop: 2,
  },
  phoneInputRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  countryPrefix: {
    height: 48,
    paddingHorizontal: SPACING.page,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countryPrefixText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
  },
  errorText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.danger,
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
  otpActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.md,
  },
  resendGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.page,
  },
  otpActionLink: {
    minHeight: TOUCH_TARGET.min,
    justifyContent: 'center',
  },
  cooldownText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
  },
  switchRoleLink: {
    minHeight: TOUCH_TARGET.min,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: SPACING.md,
  },
  switchRoleText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.accent,
  },
  profileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.page,
    marginBottom: SPACING.section,
  },
  avatarLarge: {
    width: 52,
    height: 52,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.discountBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitialText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.titleSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.accent,
  },
  profileName: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.titleSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
  },
  profileMeta: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  plainListSection: {
    marginTop: SPACING.section,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: COLORS.divider,
  },
  plainListRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: SPACING.md,
  },
  plainListDivider: {
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  plainListLabel: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textPrimary,
  },
  signOutRow: {
    minHeight: TOUCH_TARGET.min,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
    marginTop: SPACING.section,
  },
  signOutText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.danger,
  },
  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
    paddingTop: SPACING.xs,
  },
  consentCheckbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.textSecondary,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  consentCheckboxChecked: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  consentTextWrap: {
    flex: 1,
  },
  consentText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    lineHeight: 18,
  },
  consentLink: {
    color: COLORS.accent,
    fontWeight: TYPOGRAPHY.weightSemibold,
  },
  deleteConfirmCard: {
    marginTop: SPACING.page,
    backgroundColor: COLORS.dangerBg,
    borderRadius: RADIUS.card,
    padding: SPACING.page,
    gap: SPACING.sm,
  },
  deleteConfirmTitle: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.bodySize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.danger,
  },
  deleteConfirmBody: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightRegular,
    color: COLORS.textSecondary,
    lineHeight: 18,
  },
  deleteActionsRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  deleteCancelBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: RADIUS.card,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.divider,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteCancelText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.textPrimary,
  },
  deleteConfirmBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: RADIUS.card,
    backgroundColor: COLORS.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteConfirmBtnText: {
    fontFamily: FONTS.sans,
    fontSize: TYPOGRAPHY.captionSize,
    fontWeight: TYPOGRAPHY.weightSemibold,
    color: COLORS.white,
  },
});
