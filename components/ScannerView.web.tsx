import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
} from 'react-native';
import { Html5Qrcode } from 'html5-qrcode';
import { Camera, ScanLine } from 'lucide-react-native';
import { useCartStore } from '../store/useCartStore';
import {
  analyzeVideoFrame,
  comparePackageColors,
  CartWatchEvent,
} from '../utils/cartWatchCv';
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
}

const DEBOUNCE_MS = 1000;

function play880HzBeep() {
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);

    gain.gain.setValueAtTime(0.16, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.14);
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 200);
  } catch {
    // Ignore audio context errors if browser blocked audio
  }
}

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
  enableCartWatch = false,
  lastScannedProduct = null,
  onCartWatchEvent,
}: ScannerViewProps) {
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = getThemeColors(isDarkMode);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  const readerElementId = useMemo(
    () => `expresscart-scanner-${Math.random().toString(36).slice(2, 9)}`,
    []
  );

  const resolvedHudPrompt =
    hudPrompt ||
    (scanMode === 'qr'
      ? 'Center customer exit QR in frame'
      : 'Center barcode in frame');
  const resolvedCooldownLabel =
    cooldownLabel ||
    (scanMode === 'qr' ? 'Exit pass scanned' : 'Added to cart');

  const lastScannedTime = useRef<number>(0);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const prevGrayRef = useRef<Uint8Array | null>(null);
  const coveredStreakRef = useRef<number>(0);
  const motionStreakRef = useRef<number>(0);
  const lastCoveredEmitRef = useRef<number>(0);
  const lastMotionEmitRef = useRef<number>(0);
  const checkedScanAtRef = useRef<number>(0);
  const onCartWatchEventRef = useRef(onCartWatchEvent);
  onCartWatchEventRef.current = onCartWatchEvent;
  const lastScannedProductRef = useRef(lastScannedProduct);
  lastScannedProductRef.current = lastScannedProduct;
  const cartItemCountRef = useRef(cartItemCount);
  cartItemCountRef.current = cartItemCount;

  const [flashActive, setFlashActive] = useState(false);
  const [cooldownActive, setCooldownActive] = useState(false);
  const [cameraStarted, setCameraStarted] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [needsUserGesture, setNeedsUserGesture] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');
  const [cartWatchStatus, setCartWatchStatus] = useState<
    'idle' | 'watching' | 'covered' | 'motion'
  >('idle');

  const triggerScan = useCallback(
    (data: string) => {
      const cleaned = data.trim();
      if (!cleaned) return;
      const now = Date.now();
      if (now - lastScannedTime.current < DEBOUNCE_MS) {
        return;
      }
      lastScannedTime.current = now;

      if (onWakeScanner) {
        onWakeScanner();
      }

      setFlashActive(true);
      setCooldownActive(true);
      setTimeout(() => {
        if (isMountedRef.current) setFlashActive(false);
      }, 220);
      setTimeout(() => {
        if (isMountedRef.current) setCooldownActive(false);
      }, DEBOUNCE_MS);

      play880HzBeep();
      onScanRef.current(cleaned);
    },
    [onWakeScanner]
  );

  const stopCamera = useCallback(async () => {
    const instance = scannerRef.current;
    if (!instance) return;
    try {
      if (instance.isScanning) {
        await instance.stop();
      }
      instance.clear();
    } catch {
      // Ignore cleanup race conditions
    } finally {
      scannerRef.current = null;
      if (isMountedRef.current) {
        setCameraStarted(false);
      }
    }
  }, []);

  const startCamera = useCallback(async () => {
    if (typeof document === 'undefined') return;
    const containerEl = document.getElementById(readerElementId);
    if (!containerEl) return;

    await stopCamera();
    setCameraError(null);
    setNeedsUserGesture(false);

    try {
      const html5QrCode = new Html5Qrcode(readerElementId);
      scannerRef.current = html5QrCode;

      await html5QrCode.start(
        { facingMode: 'environment' },
        {
          fps: 12,
          qrbox:
            scanMode === 'qr'
              ? { width: 148, height: 148 }
              : { width: 190, height: 68 },
          aspectRatio: 1.777,
        },
        (decodedText) => {
          triggerScan(decodedText);
        },
        () => {}
      );

      if (isMountedRef.current) {
        setCameraStarted(true);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMountedRef.current) {
        setCameraStarted(false);
        setNeedsUserGesture(true);
        setCameraError(
          msg.includes('NotAllowedError') || msg.includes('Permission')
            ? `Allow camera access to scan ${scanMode === 'qr' ? 'QR codes' : 'barcodes'}.`
            : scanMode === 'qr'
            ? 'Point camera at customer exit QR or search below.'
            : 'Point camera at a barcode or enter the number below.'
        );
      }
    }
  }, [readerElementId, scanMode, stopCamera, triggerScan]);

  const effectiveActiveScan = isScanning && !isRollingSleep;

  useEffect(() => {
    isMountedRef.current = true;
    if (effectiveActiveScan) {
      const timer = setTimeout(() => {
        startCamera();
      }, 150);
      return () => {
        clearTimeout(timer);
        stopCamera();
      };
    } else {
      stopCamera();
    }
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, [effectiveActiveScan, startCamera, stopCamera]);

  // Live On-Device Camera Cart-Watch Computer Vision Loop
  useEffect(() => {
    if (
      !enableCartWatch ||
      !cameraStarted ||
      scanMode !== 'barcode' ||
      typeof document === 'undefined'
    ) {
      prevGrayRef.current = null;
      coveredStreakRef.current = 0;
      motionStreakRef.current = 0;
      setCartWatchStatus('idle');
      return;
    }

    const canvas = document.createElement('canvas');
    setCartWatchStatus('watching');

    const cvTimer = setInterval(() => {
      const containerEl = document.getElementById(readerElementId);
      const video = containerEl?.querySelector('video') as HTMLVideoElement | null;
      if (!video) return;

      const analysis = analyzeVideoFrame(video, prevGrayRef.current, canvas);
      if (!analysis) return;
      prevGrayRef.current = analysis.gray;

      const now = Date.now();

      // 1. Lens Covered / Obstructed Check
      if (analysis.isCovered) {
        coveredStreakRef.current += 1;
        motionStreakRef.current = 0;
        if (coveredStreakRef.current >= 4) {
          setCartWatchStatus('covered');
          if (now - lastCoveredEmitRef.current > 15000) {
            lastCoveredEmitRef.current = now;
            onCartWatchEventRef.current?.({
              type: 'CAMERA_COVERED',
              meanLuma: Math.round(analysis.meanLuma),
            });
          }
        }
        return;
      }

      coveredStreakRef.current = 0;

      // 2. Post-Scan Package Color Anti-Swap Check (0.9s - 4.5s after barcode scan)
      const recentScan = lastScannedProductRef.current;
      if (
        recentScan &&
        checkedScanAtRef.current !== recentScan.scannedAt &&
        now - recentScan.scannedAt >= 900 &&
        now - recentScan.scannedAt <= 4500 &&
        recentScan.packageColorHex
      ) {
        checkedScanAtRef.current = recentScan.scannedAt;
        const colorCheck = comparePackageColors(
          recentScan.packageColorHex,
          analysis.dominantColorHex,
          analysis.dominantColorName,
          analysis.dominantSaturation
        );
        if (colorCheck.mismatch) {
          onCartWatchEventRef.current?.({
            type: 'COLOR_MISMATCH',
            barcode: recentScan.barcode,
            productName: recentScan.name,
            storePrice: recentScan.storePrice,
            expectedColor: recentScan.packageColorName || recentScan.packageColorHex,
            detectedColor: analysis.dominantColorHex,
            detectedColorName: analysis.dominantColorName,
            hueDiffDeg: colorCheck.hueDiffDeg,
          });
        }
      }

      // 3. Sustained Basket Drop Motion Outside Scan Window
      if (
        analysis.motionScore >= 24 &&
        cartItemCountRef.current > 0 &&
        now - lastScannedTime.current > 6000
      ) {
        motionStreakRef.current += 1;
        if (motionStreakRef.current >= 2) {
          motionStreakRef.current = 0;
          setCartWatchStatus('motion');
          if (now - lastMotionEmitRef.current > 20000) {
            lastMotionEmitRef.current = now;
            onCartWatchEventRef.current?.({
              type: 'UNSCANNED_MOTION',
              motionScore: analysis.motionScore,
            });
          }
        }
      } else {
        motionStreakRef.current = 0;
        setCartWatchStatus('watching');
      }
    }, 500);

    return () => {
      clearInterval(cvTimer);
      prevGrayRef.current = null;
    };
  }, [enableCartWatch, cameraStarted, scanMode, readerElementId]);

  const handleManualSubmit = () => {
    if (!manualBarcode.trim()) return;
    triggerScan(manualBarcode.trim());
    setManualBarcode('');
  };

  return (
    <View style={styles.container}>
      <View
        style={[
          styles.readerContainer,
          !showManualEntry && styles.fullHeightLayer,
        ]}
      >
        <div
          id={readerElementId}
          style={{
            width: '100%',
            height: '100%',
            overflow: 'hidden',
            display: effectiveActiveScan ? 'block' : 'none',
          }}
        />
      </View>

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
      ) : !cameraStarted || needsUserGesture ? (
        <View
          style={[
            styles.overlayBox,
            !showManualEntry && styles.fullHeightLayer,
          ]}
        >
          <TouchableOpacity
            style={styles.enableCameraBtn}
            activeOpacity={0.85}
            onPress={() => {
              play880HzBeep();
              startCamera();
            }}
          >
            <Camera
              size={ICON.size}
              color={COLORS.white}
              strokeWidth={ICON.strokeWidth}
            />
            <Text style={styles.enableCameraBtnText}>Enable camera</Text>
          </TouchableOpacity>
          <Text style={styles.overlaySub} numberOfLines={1}>
            {cameraError ||
              (scanMode === 'qr'
                ? 'Point camera at customer exit QR'
                : 'Point camera at a barcode or enter it below')}
          </Text>
        </View>
      ) : (
        <View
          style={[
            styles.liveHud,
            !showManualEntry && styles.fullHeightLayer,
          ]}
          pointerEvents="none"
        >
          {enableCartWatch && (
            <View style={styles.cartWatchBadge}>
              <View
                style={[
                  styles.cartWatchDot,
                  {
                    backgroundColor:
                      cartWatchStatus === 'covered'
                        ? COLORS.danger
                        : COLORS.accent,
                  },
                ]}
              />
              <Text style={styles.cartWatchBadgeText}>
                {cartWatchStatus === 'covered' ? 'Lens covered' : 'Cart-Watch'}
              </Text>
            </View>
          )}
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
      )}

      {showManualEntry && (
        <View style={styles.manualEntryBar}>
          <TextInput
            style={styles.manualInput}
            value={manualBarcode}
            onChangeText={setManualBarcode}
            placeholder={manualPlaceholder}
            placeholderTextColor={COLORS.textSecondary}
            onSubmitEditing={handleManualSubmit}
            returnKeyType="done"
          />
          <TouchableOpacity
            style={[
              styles.manualSubmitBtn,
              !manualBarcode.trim() && styles.manualSubmitBtnDisabled,
            ]}
            disabled={!manualBarcode.trim()}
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
    readerContainer: {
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
      bottom: 52,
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
    cartWatchBadge: {
      position: 'absolute',
      top: SPACING.md,
      left: SPACING.md,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: 'rgba(17, 24, 39, 0.72)',
      paddingHorizontal: SPACING.sm,
      paddingVertical: 4,
      borderRadius: RADIUS.full,
    },
    cartWatchDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
    },
    cartWatchBadgeText: {
      fontFamily: FONTS.sans,
      fontSize: 11,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.white,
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
