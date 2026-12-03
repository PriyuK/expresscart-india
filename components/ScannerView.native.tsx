import React, { useMemo, useRef, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
} from 'react-native';
import { CameraView, useCameraPermissions, BarcodeScanningResult } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { Camera, ScanLine } from 'lucide-react-native';
import { useCartStore } from '../store/useCartStore';
import { CartWatchEvent } from '../utils/cartWatchCv';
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

export interface ScannerViewProps {
  onScan: (data: string) => void;
  isScanning: boolean;
  isRollingSleep?: boolean;
  onWakeScanner?: () => void;
  cartTotalPrice?: number;
  cartItemCount?: number;
  manualPlaceholder?: string;
  scanMode?: 'barcode' | 'qr';
  hudPrompt?: string;
  cooldownLabel?: string;
  manualSubmitLabel?: string;
  showManualEntry?: boolean;
  enableCartWatch?: boolean;
  lastScannedProduct?: {
    barcode: string;
    name: string;
    storePrice: number;
    packageColorHex?: string;
    packageColorName?: string;
    scannedAt: number;
  } | null;
  onCartWatchEvent?: (event: CartWatchEvent) => void;
  manualValue?: string;
  onManualChange?: (text: string) => void;
  onManualSubmitOverride?: (text: string) => void;
}

const DIFFERENT_BARCODE_DEBOUNCE_MS = 600;
const SAME_BARCODE_COOLDOWN_MS = 3500;

export default function ScannerView({
  onScan,
  isScanning,
  isRollingSleep = false,
  onWakeScanner,
  cartTotalPrice = 0,
  cartItemCount = 0,
  manualPlaceholder = 'Enter barcode number',
  scanMode = 'barcode',
  hudPrompt,
  cooldownLabel,
  manualSubmitLabel = 'Add',
  showManualEntry = true,
  manualValue,
  onManualChange,
  onManualSubmitOverride,
}: ScannerViewProps) {
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  const resolvedHudPrompt =
    hudPrompt ||
    (scanMode === 'qr'
      ? 'Center customer exit QR in frame'
      : 'Center barcode in frame');
  const resolvedCooldownLabel =
    cooldownLabel ||
    (scanMode === 'qr' ? 'Exit pass scanned' : 'Added to cart');

  const [permission, requestPermission] = useCameraPermissions();
  const lastScannedTime = useRef<number>(0);
  const lastScannedCode = useRef<string | null>(null);
  const [flashActive, setFlashActive] = useState(false);
  const [cooldownActive, setCooldownActive] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');

  const isControlledManual =
    manualValue !== undefined && Boolean(onManualChange);
  const currentManualValue = isControlledManual ? manualValue! : manualBarcode;

  const updateManualValue = (val: string) => {
    if (isControlledManual) {
      onManualChange?.(val);
    } else {
      setManualBarcode(val);
    }
  };

  const triggerScan = (data: string, bypassSameLock = false) => {
    const cleaned = data.trim();
    if (!cleaned) return;
    const now = Date.now();
    if (!bypassSameLock) {
      const waitMs =
        lastScannedCode.current === cleaned
          ? SAME_BARCODE_COOLDOWN_MS
          : DIFFERENT_BARCODE_DEBOUNCE_MS;
      if (now - lastScannedTime.current < waitMs) {
        return;
      }
    }
    lastScannedTime.current = now;
    lastScannedCode.current = cleaned;

    if (onWakeScanner) {
      onWakeScanner();
    }

    setFlashActive(true);
    setCooldownActive(true);
    setTimeout(() => setFlashActive(false), 220);
    setTimeout(() => setCooldownActive(false), DIFFERENT_BARCODE_DEBOUNCE_MS);

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    onScan(cleaned);
  };

  const handleBarcodeScanned = (result: BarcodeScanningResult) => {
    if (!isScanning || isRollingSleep || !result?.data) return;
    triggerScan(result.data, false);
  };

  const handleManualSubmit = () => {
    const cleaned = currentManualValue.trim();
    if (!cleaned) return;
    if (onManualSubmitOverride) {
      onManualSubmitOverride(cleaned);
      return;
    }
    triggerScan(cleaned, true);
    updateManualValue('');
  };

  return (
    <View style={styles.container}>
      {isRollingSleep ? (
        <TouchableOpacity
          style={[
            styles.standbyOverlay,
            !showManualEntry && styles.fullHeightLayer,
          ]}
          activeOpacity={0.9}
          onPress={() => onWakeScanner && onWakeScanner()}
        >
          <Text style={styles.standbyPrice}>
            ₹{cartTotalPrice} · {cartItemCount}{' '}
            {cartItemCount === 1 ? 'item' : 'items'}
          </Text>
          <Text style={styles.standbySub}>Tap to resume scanning</Text>
        </TouchableOpacity>
      ) : !permission ? (
        <View
          style={[
            styles.overlayBox,
            !showManualEntry && styles.fullHeightLayer,
          ]}
        >
          <Text style={styles.overlaySub}>Starting camera...</Text>
        </View>
      ) : !permission.granted ? (
        <View
          style={[
            styles.overlayBox,
            !showManualEntry && styles.fullHeightLayer,
          ]}
        >
          <TouchableOpacity
            style={styles.enableCameraBtn}
            onPress={requestPermission}
            activeOpacity={0.85}
          >
            <Camera
              size={ICON.size}
              color={COLORS.white}
              strokeWidth={ICON.strokeWidth}
            />
            <Text style={styles.enableCameraBtnText}>Enable camera</Text>
          </TouchableOpacity>
          <Text style={styles.overlaySub}>
            {scanMode === 'qr'
              ? 'Allow camera access to scan customer exit QR'
              : 'Allow camera access to scan barcodes'}
          </Text>
        </View>
      ) : !isScanning ? (
        <View
          style={[
            styles.overlayBox,
            !showManualEntry && styles.fullHeightLayer,
          ]}
        >
          <ScanLine
            size={ICON.size}
            color={COLORS.textSecondary}
            strokeWidth={ICON.strokeWidth}
          />
          <Text style={styles.overlaySub}>
            {showManualEntry
              ? `Camera paused · Enter ${scanMode === 'qr' ? 'order ID' : 'barcode'} below`
              : 'Camera paused'}
          </Text>
        </View>
      ) : (
        <View
          style={[
            styles.cameraArea,
            !showManualEntry && styles.fullHeightLayer,
          ]}
        >
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{
              barcodeTypes:
                scanMode === 'qr'
                  ? ['qr']
                  : ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'qr'],
            }}
            onBarcodeScanned={handleBarcodeScanned}
          />
          <View style={styles.liveHud} pointerEvents="none">
            <View
              style={[
                styles.reticle,
                scanMode === 'qr' && styles.reticleQr,
                flashActive && styles.reticleFlash,
              ]}
            />
            <Text style={styles.liveHudText} numberOfLines={1}>
              {cooldownActive ? resolvedCooldownLabel : resolvedHudPrompt}
            </Text>
          </View>
        </View>
      )}

      {showManualEntry && (
        <View style={styles.manualEntryBar}>
          <TextInput
            style={styles.manualInput}
            value={currentManualValue}
            onChangeText={updateManualValue}
            placeholder={manualPlaceholder}
            placeholderTextColor={COLORS.textSecondary}
            onSubmitEditing={handleManualSubmit}
            returnKeyType="done"
          />
          <TouchableOpacity
            style={[
              styles.manualSubmitBtn,
              !currentManualValue.trim() && styles.manualSubmitBtnDisabled,
            ]}
            disabled={!currentManualValue.trim()}
            onPress={handleManualSubmit}
            activeOpacity={0.85}
          >
            <Text style={styles.manualSubmitText}>{manualSubmitLabel}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const createStyles = (COLORS: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: COLORS.surface,
      position: 'relative',
      overflow: 'hidden',
    },
    cameraArea: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 52,
      left: 0,
      backgroundColor: COLORS.textPrimary,
    },
    fullHeightLayer: {
      bottom: 0,
    },
    standbyOverlay: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 52,
      left: 0,
      backgroundColor: COLORS.surface,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: SPACING.page,
    },
    standbyPrice: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.textPrimary,
      marginBottom: SPACING.xs,
    },
    standbySub: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.captionSize,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.textSecondary,
    },
    overlayBox: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 52,
      left: 0,
      backgroundColor: COLORS.surface,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: SPACING.page,
      gap: SPACING.sm,
    },
    enableCameraBtn: {
      minHeight: TOUCH_TARGET.min,
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACING.sm,
      backgroundColor: COLORS.accent,
      paddingHorizontal: SPACING.page,
      borderRadius: RADIUS.card,
    },
    enableCameraBtnText: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.white,
    },
    overlaySub: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.captionSize,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.textSecondary,
      textAlign: 'center',
    },
    liveHud: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      alignItems: 'center',
      justifyContent: 'center',
      gap: SPACING.sm,
    },
    reticle: {
      width: 196,
      height: 64,
      borderRadius: RADIUS.card,
      borderWidth: 1.5,
      borderColor: COLORS.white,
    },
    reticleQr: {
      width: 148,
      height: 148,
      borderRadius: RADIUS.card,
    },
    reticleFlash: {
      borderColor: COLORS.accent,
      backgroundColor: 'rgba(11, 107, 79, 0.2)',
    },
    liveHudText: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.captionSize,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.white,
      backgroundColor: 'rgba(17, 24, 39, 0.65)',
      paddingHorizontal: SPACING.md,
      paddingVertical: SPACING.xs,
      borderRadius: RADIUS.full,
    },
    manualEntryBar: {
      position: 'absolute',
      bottom: 0,
      left: 0,
      right: 0,
      height: 52,
      backgroundColor: COLORS.background,
      borderTopWidth: 1,
      borderTopColor: COLORS.divider,
      paddingHorizontal: SPACING.page,
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACING.sm,
    },
    manualInput: {
      flex: 1,
      height: 38,
      backgroundColor: COLORS.surface,
      borderRadius: RADIUS.card,
      paddingHorizontal: SPACING.md,
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.textPrimary,
    },
    manualSubmitBtn: {
      height: 38,
      paddingHorizontal: SPACING.page,
      backgroundColor: COLORS.accent,
      borderRadius: RADIUS.card,
      alignItems: 'center',
      justifyContent: 'center',
    },
    manualSubmitBtnDisabled: {
      opacity: 0.4,
    },
    manualSubmitText: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.white,
    },
  });
