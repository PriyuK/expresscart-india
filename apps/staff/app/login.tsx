import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { useCartStore } from '../../../store/useCartStore';
import { getThemeColors, RADIUS, SPACING, ThemeColors, TOUCH_TARGET, TYPOGRAPHY } from '../../../theme/tokens';
import { useSessionLoaded, useStaff } from '../lib/staffSession';

export default function StaffLogin() {
  const router = useRouter();
  const loaded = useSessionLoaded();
  const staff = useStaff();
  const { isDarkMode, loginAsStaff } = useCartStore();
  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  const [employeeId, setEmployeeId] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (loaded && staff) return <Redirect href="/" />;

  const submit = async () => {
    if (busy) return;
    setError('');
    setBusy(true);
    const r = await loginAsStaff({ employeeId, staffPin: pin });
    setBusy(false);
    if (!r.ok) {
      setError(r.error || 'Could not sign in.');
      setPin('');
      return;
    }
    router.replace('/');
  };

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.card}>
        <Text style={styles.brand}>ExpressCart Staff</Text>
        <Text style={styles.sub}>Sign in with your employee ID and staff PIN.</Text>

        <Text style={styles.label}>Employee ID</Text>
        <TextInput
          style={styles.input}
          value={employeeId}
          onChangeText={(t) => setEmployeeId(t.toUpperCase())}
          autoCapitalize="characters"
          autoCorrect={false}
          placeholder="e.g. MGR-001"
          placeholderTextColor={COLORS.textSecondary}
          returnKeyType="next"
          accessibilityLabel="Employee ID"
        />

        <Text style={styles.label}>Staff PIN</Text>
        <TextInput
          style={styles.input}
          value={pin}
          onChangeText={(t) => setPin(t.replace(/\D/g, '').slice(0, 6))}
          keyboardType="number-pad"
          secureTextEntry
          placeholder="4 to 6 digits"
          placeholderTextColor={COLORS.textSecondary}
          onSubmitEditing={submit}
          accessibilityLabel="Staff PIN"
        />

        {error ? (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}

        <TouchableOpacity
          style={[styles.button, (!employeeId || pin.length < 4 || busy) && styles.buttonDisabled]}
          onPress={submit}
          disabled={!employeeId || pin.length < 4 || busy}
          activeOpacity={0.88}
          accessibilityRole="button"
        >
          {busy ? <ActivityIndicator color={COLORS.white} /> : <Text style={styles.buttonLabel}>Sign in</Text>}
        </TouchableOpacity>

        <Text style={styles.footnote}>
          Forgot your PIN? Ask your store manager to reset it. Shopping? Use the ExpressCart app instead.
        </Text>
      </View>
    </KeyboardAvoidingView>
  );
}

const createStyles = (C: ThemeColors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: C.pageBg, justifyContent: 'center', padding: SPACING.page },
    card: {
      backgroundColor: C.blockBg,
      borderRadius: RADIUS.block,
      padding: SPACING.section,
      width: '100%',
      maxWidth: 420,
      alignSelf: 'center',
      gap: SPACING.sm,
    },
    brand: { fontSize: TYPOGRAPHY.titleSize, fontWeight: TYPOGRAPHY.weightSemibold, color: C.textPrimary },
    sub: { fontSize: TYPOGRAPHY.bodySize, color: C.textSecondary, marginBottom: SPACING.md },
    label: { fontSize: TYPOGRAPHY.captionSize, color: C.captionText, fontWeight: TYPOGRAPHY.weightMedium, marginTop: SPACING.sm },
    input: {
      height: TOUCH_TARGET.primaryButtonHeight,
      borderRadius: RADIUS.card,
      backgroundColor: C.surface,
      paddingHorizontal: SPACING.page,
      fontSize: TYPOGRAPHY.sectionHeadingSize,
      color: C.textPrimary,
    },
    error: { color: C.danger, fontSize: TYPOGRAPHY.bodySize, marginTop: SPACING.sm },
    button: {
      height: TOUCH_TARGET.primaryButtonHeight,
      borderRadius: RADIUS.button,
      backgroundColor: C.primaryButtonBg,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: SPACING.md,
    },
    buttonDisabled: { opacity: 0.5 },
    buttonLabel: { color: C.white, fontSize: TYPOGRAPHY.sectionHeadingSize, fontWeight: TYPOGRAPHY.weightSemibold },
    footnote: { fontSize: TYPOGRAPHY.captionSize, color: C.textSecondary, marginTop: SPACING.md, lineHeight: TYPOGRAPHY.captionLineHeight },
  });
