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
  openMsg91OtpWidget,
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isSignedIn = Boolean(userProfile?.isVerified && sessionToken);
  const usingMsg91Sms = isMsg91WidgetConfigured();
  const usingFirebaseSms = !usingMsg91Sms && isFirebasePhoneAuthConfigured();

  useEffect(() => {
    return () => {
      clearFirebasePhoneSession();
    };
  }, []);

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
    setIsSubmitting(true);

    if (usingMsg91Sms) {
      const widgetRes = await openMsg91OtpWidget(cleanPhone);
      if (!widgetRes.ok || !widgetRes.accessToken) {
        setIsSubmitting(false);
        setErrorMsg(widgetRes.error || 'SMS OTP verification did not complete.');
        return;
      }
      const loginRes = await loginWithMsg91Token(
        name,
        widgetRes.accessToken,
        cleanPhone
      );
      setIsSubmitting(false);
      if (!loginRes.ok) {
        setErrorMsg(loginRes.error || 'Could not complete SMS sign in.');
        return;
      }
      router.replace('/shop');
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

  const handleVerifyOtp = async () => {
    const code = otpInput.trim();
    if (!/^\d{6}$/.test(code)) {
      setErrorMsg('Please enter the 6-digit OTP.');
      return;
    }

    setErrorMsg(null);
    setIsSubmitting(true);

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
      router.replace('/shop');
      return;
    }

    const res = await loginWithOtp(name, phone, code);
    setIsSubmitting(false);

    if (!res.ok) {
      setErrorMsg(res.error || 'OTP verification failed.');
      return;
    }

    router.replace('/shop');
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
                onPress={() => router.replace('/shop')}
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
                    Terms & privacy policy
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
              </View>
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
                  ? 'Enter your mobile number to receive a real SMS OTP.'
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
                      </Text>{' '}
                      and{' '}
                      <Text
                        style={styles.consentLink}
                        onPress={() => router.push('/legal?tab=privacy')}
                      >
                        Privacy Policy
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
                      6-digit OTP sent to +91 {phone}
                    </Text>
                    {pilotOtpHint && (
                      <View style={styles.pilotBanner}>
                        <Text style={styles.pilotBannerText}>
                          SMS gateway not configured · Pilot OTP: {pilotOtpHint}
                        </Text>
                      </View>
                    )}
                    <TextInput
                      style={styles.textInput}
                      value={otpInput}
                      onChangeText={(t) =>
                        setOtpInput(t.replace(/\D/g, '').slice(0, 6))
                      }
                      placeholder="Enter 6-digit OTP"
                      placeholderTextColor={COLORS.textSecondary}
                      keyboardType="numeric"
                      maxLength={6}
                    />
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
                      </Text>{' '}
                      and{' '}
                      <Text
                        style={styles.consentLink}
                        onPress={() => router.push('/legal?tab=privacy')}
                      >
                        Privacy Policy
                      </Text>{' '}
                      (incl. exit gate verification).
                    </Text>
                  </View>
                </View>

                {errorMsg && <Text style={styles.errorText}>{errorMsg}</Text>}

                <TouchableOpacity
                  style={styles.primaryButton}
                  disabled={isSubmitting && !usingMsg91Sms}
                  onPress={otpSent ? handleVerifyOtp : handleRequestOtp}
                  activeOpacity={0.88}
                >
                  <Text style={styles.primaryButtonLabel}>
                    {!otpSent
                      ? usingMsg91Sms
                        ? isSubmitting
                          ? 'Opening SMS verification...'
                          : 'Verify mobile via SMS'
                        : isSubmitting
                        ? 'Sending code...'
                        : 'Continue'
                      : isSubmitting
                      ? 'Verifying...'
                      : 'Verify & start shopping'}
                  </Text>
                </TouchableOpacity>

                {otpSent && (
                  <View style={styles.otpActionsRow}>
                    <TouchableOpacity
                      style={styles.switchRoleLink}
                      disabled={isSubmitting}
                      onPress={handleRequestOtp}
                    >
                      <Text style={styles.switchRoleText}>Resend OTP</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.switchRoleLink}
                      onPress={() => {
                        clearFirebasePhoneSession();
                        setOtpSent(false);
                        setOtpInput('');
                        setPilotOtpHint(null);
                        setErrorMsg(null);
                      }}
                    >
                      <Text style={styles.switchRoleText}>
                        Change mobile number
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
                setAuthTab(authTab === 'shopper' ? 'staff' : 'shopper');
                setOtpSent(false);
                setOtpInput('');
                setPilotOtpHint(null);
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
    alignItems: 'center',
    justifyContent: 'space-between',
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
});
