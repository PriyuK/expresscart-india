import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
} from 'react-native';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  Camera,
  ScanLine,
  AlertTriangle,
  Flashlight,
  FlashlightOff,
} from 'lucide-react-native';
import { useCartStore } from '../store/useCartStore';
import {
  analyzeVideoFrame,
  comparePackageColors,
  CartWatchEvent,
} from '../utils/cartWatchCv';
import {
  unlockScannerAudio,
  playSuccessBeep,
  playLensCoveredAlarm,
} from '../utils/scannerAudio';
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
const LENS_ALARM_REPEAT_MS = 4000;
const TROUBLE_HINT_DELAY_MS = 5000;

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
  const cameraStartedAtRef = useRef<number>(0);
  const lastAlarmPlayedRef = useRef<number>(0);

  const [flashActive, setFlashActive] = useState(false);
  const [cooldownActive, setCooldownActive] = useState(false);
  const [cameraStarted, setCameraStarted] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [needsUserGesture, setNeedsUserGesture] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [scanHint, setScanHint] = useState<{
    kind: 'low_light' | 'trouble';
    text: string;
  } | null>(null);
  const [cartWatchStatus, setCartWatchStatus] = useState<
    'idle' | 'watching' | 'covered' | 'motion'
  >('idle');

  useEffect(() => {
    unlockScannerAudio();
  }, []);

  const triggerScan = useCallback(
    (data: string) => {
      const cleaned = data.trim();
      if (!cleaned) return;
      const now = Date.now();
      if (now - lastScannedTime.current < DEBOUNCE_MS) {
        return;
      }
      lastScannedTime.current = now;
      setScanHint(null);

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

      playSuccessBeep();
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
        setTorchSupported(false);
        setTorchOn(false);
        setScanHint(null);
      }
    }
  }, []);

  const startCamera = useCallback(async () => {
    if (typeof document === 'undefined') return;
    const containerEl = document.getElementById(readerElementId);
    if (!containerEl) return;

    unlockScannerAudio();
    await stopCamera();
    setCameraError(null);
    setNeedsUserGesture(false);
    setScanHint(null);

    try {
      const formatsToSupport =
        scanMode === 'qr'
          ? [Html5QrcodeSupportedFormats.QR_CODE]
          : [
              Html5QrcodeSupportedFormats.EAN_13,
              Html5QrcodeSupportedFormats.EAN_8,
              Html5QrcodeSupportedFormats.UPC_A,
              Html5QrcodeSupportedFormats.UPC_E,
              Html5QrcodeSupportedFormats.CODE_128,
              Html5QrcodeSupportedFormats.CODE_39,
              Html5QrcodeSupportedFormats.ITF,
              Html5QrcodeSupportedFormats.QR_CODE,
            ];

      const html5QrCode = new Html5Qrcode(readerElementId, {
        verbose: false,
        formatsToSupport,
        useBarCodeDetectorIfSupported: true,
        experimentalFeatures: {
          useBarCodeDetectorIfSupported: true,
        },
      });
      scannerRef.current = html5QrCode;

      const qrboxFn = (viewfinderWidth: number, viewfinderHeight: number) => {
        if (scanMode === 'qr') {
          const size = Math.min(
            Math.floor(Math.min(viewfinderWidth, viewfinderHeight) * 0.72),
            200
          );
          return { width: Math.max(120, size), height: Math.max(120, size) };
        }
        return {
          width: Math.max(180, Math.min(Math.floor(viewfinderWidth * 0.9), 340)),
          height: Math.max(96, Math.min(Math.floor(viewfinderHeight * 0.7), 165)),
        };
      };

      const startConfigBase = {
        fps: 15,
        qrbox: qrboxFn,
        aspectRatio: 1.777,
        disableFlip: false,
      };

      try {
        await html5QrCode.start(
          { facingMode: 'environment' },
          {
            ...startConfigBase,
            videoConstraints: {
              facingMode: 'environment',
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          },
          (decodedText) => {
            triggerScan(decodedText);
          },
          () => {}
        );
      } catch {
        await html5QrCode.start(
          { facingMode: 'environment' },
          startConfigBase,
          (decodedText) => {
            triggerScan(decodedText);
          },
          () => {}
        );
      }

      if (isMountedRef.current) {
        cameraStartedAtRef.current = Date.now();
        setCameraStarted(true);
        setTimeout(() => {
          const videoEl = document
            .getElementById(readerElementId)
            ?.querySelector('video') as HTMLVideoElement | null;
          const stream = videoEl?.srcObject as MediaStream | null;
          const track = stream?.getVideoTracks?.()[0];
          const caps = track?.getCapabilities?.() as
            | (MediaTrackCapabilities & { torch?: boolean })
            | undefined;
          if (isMountedRef.current && caps?.torch) {
            setTorchSupported(true);
          }
        }, 350);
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

  const handleToggleTorch = useCallback(async () => {
    if (typeof document === 'undefined') return;
    const videoEl = document
      .getElementById(readerElementId)
      ?.querySelector('video') as HTMLVideoElement | null;
    const stream = videoEl?.srcObject as MediaStream | null;
    const track = stream?.getVideoTracks?.()[0];
    if (!track || typeof track.applyConstraints !== 'function') return;

    const nextTorch = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: nextTorch } as MediaTrackConstraintSet],
      });
      setTorchOn(nextTorch);
    } catch {
      setTorchSupported(false);
    }
  }, [readerElementId, torchOn]);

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

  // Native Hardware BarcodeDetector Fast-Path Loop (improves 1D EAN-13 retail pouch scans)
  useEffect(() => {
    if (
      !cameraStarted ||
      isRollingSleep ||
      typeof window === 'undefined' ||
      typeof document === 'undefined'
    ) {
      return;
    }

    const BarcodeDetectorCtor = (
      window as unknown as {
        BarcodeDetector?: new (opts?: { formats?: string[] }) => {
          detect: (
            source: HTMLVideoElement
          ) => Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;

    if (typeof BarcodeDetectorCtor !== 'function') {
      return;
    }

    let detector: {
      detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
    } | null = null;
    try {
      detector = new BarcodeDetectorCtor({
        formats:
          scanMode === 'qr'
            ? ['qr_code']
            : ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'],
      });
    } catch {
      return;
    }

    let cancelled = false;
    let busy = false;
    const timer = setInterval(async () => {
      if (cancelled || busy || !detector) return;
      const video = document
        .getElementById(readerElementId)
        ?.querySelector('video') as HTMLVideoElement | null;
      if (!video || video.readyState < 2 || !video.videoWidth) return;

      busy = true;
      try {
        const results = await detector.detect(video);
        const match = results?.find((r) => Boolean(r?.rawValue?.trim()));
        if (match?.rawValue && !cancelled) {
          triggerScan(match.rawValue);
        }
      } catch {
        // Ignore transient detector errors
      } finally {
        busy = false;
      }
    }, 220);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [cameraStarted, isRollingSleep, readerElementId, scanMode, triggerScan]);

  // Live On-Device Camera Cart-Watch CV + Lens-Covered Alarm + Scan Guidance Loop
  useEffect(() => {
    if (
      !cameraStarted ||
      scanMode !== 'barcode' ||
      typeof document === 'undefined'
    ) {
      prevGrayRef.current = null;
      coveredStreakRef.current = 0;
      motionStreakRef.current = 0;
      setCartWatchStatus('idle');
      setScanHint(null);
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

      // 1. Lens Covered / Obstructed Check + Repeating Audible Alarm
      if (analysis.isCovered) {
        coveredStreakRef.current += 1;
        motionStreakRef.current = 0;
        if (coveredStreakRef.current >= 3) {
          setCartWatchStatus('covered');
          setScanHint(null);
          if (now - lastAlarmPlayedRef.current >= LENS_ALARM_REPEAT_MS) {
            lastAlarmPlayedRef.current = now;
            playLensCoveredAlarm();
          }
          if (enableCartWatch && now - lastCoveredEmitRef.current > 12000) {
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

      // Low-light / Unreadable barcode helpful guidance
      const idleSinceMs =
        now - Math.max(cameraStartedAtRef.current, lastScannedTime.current);
      if (analysis.meanLuma < 52) {
        setScanHint({
          kind: 'low_light',
          text: 'Low light — move to brighter light or turn on flash',
        });
      } else if (idleSinceMs >= TROUBLE_HINT_DELAY_MS) {
        setScanHint({
          kind: 'trouble',
          text: "Can't read barcode yet — hold flat 15–20 cm away or type digits below",
        });
      } else {
        setScanHint(null);
      }

      if (!enableCartWatch) {
        setCartWatchStatus('watching');
        return;
      }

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
              unlockScannerAudio();
              playSuccessBeep();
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
          pointerEvents="box-none"
        >
          {enableCartWatch && (
            <View style={styles.cartWatchBadge} pointerEvents="none">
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

          {torchSupported && (
            <TouchableOpacity
              style={styles.torchBtn}
              onPress={handleToggleTorch}
              activeOpacity={0.8}
              accessibilityLabel={torchOn ? 'Turn flash off' : 'Turn flash on'}
            >
              {torchOn ? (
                <FlashlightOff
                  size={16}
                  color={COLORS.white}
                  strokeWidth={ICON.strokeWidth}
                />
              ) : (
                <Flashlight
                  size={16}
                  color={COLORS.white}
                  strokeWidth={ICON.strokeWidth}
                />
              )}
              <Text style={styles.torchBtnText}>
                {torchOn ? 'Flash on' : 'Flash'}
              </Text>
            </TouchableOpacity>
          )}

          {cartWatchStatus === 'covered' ? (
            <View style={styles.coveredAlarmOverlay} pointerEvents="none">
              <AlertTriangle
                size={30}
                color={COLORS.white}
                strokeWidth={ICON.strokeWidth}
              />
              <Text style={styles.coveredAlarmTitle}>Camera lens covered</Text>
              <Text style={styles.coveredAlarmSub}>
                Uncover the camera lens to continue scanning
              </Text>
            </View>
          ) : (
            <View style={styles.hudCenterGroup} pointerEvents="none">
              <View
                style={[
                  styles.reticle,
                  scanMode === 'qr' && styles.reticleQr,
                  flashActive && styles.reticleFlash,
                ]}
              />
              <Text
                style={[
                  styles.liveHudText,
                  scanHint && styles.liveHudTextWarn,
                ]}
                numberOfLines={2}
              >
                {cooldownActive
                  ? resolvedCooldownLabel
                  : scanHint
                  ? scanHint.text
                  : resolvedHudPrompt}
              </Text>
            </View>
          )}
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
      width: 248,
      height: 108,
      borderRadius: RADIUS.card,
      borderWidth: 1.5,
      borderColor: COLORS.white,
    },
    hudCenterGroup: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: SPACING.sm,
      paddingHorizontal: SPACING.page,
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
      backgroundColor: 'rgba(17, 24, 39, 0.72)',
      paddingHorizontal: SPACING.md,
      paddingVertical: SPACING.xs,
      borderRadius: RADIUS.full,
      textAlign: 'center',
      maxWidth: 320,
    },
    liveHudTextWarn: {
      backgroundColor: 'rgba(180, 83, 9, 0.9)',
      fontWeight: TYPOGRAPHY.weightSemibold,
    },
    torchBtn: {
      position: 'absolute',
      top: SPACING.md,
      right: SPACING.md,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: 'rgba(17, 24, 39, 0.76)',
      paddingHorizontal: SPACING.sm,
      paddingVertical: 6,
      borderRadius: RADIUS.full,
      minHeight: 32,
    },
    torchBtnText: {
      fontFamily: FONTS.sans,
      fontSize: 11,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.white,
    },
    coveredAlarmOverlay: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      backgroundColor: 'rgba(185, 28, 28, 0.9)',
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: SPACING.page,
      gap: SPACING.xs,
    },
    coveredAlarmTitle: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.sectionHeadingSize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.white,
      textAlign: 'center',
    },
    coveredAlarmSub: {
      fontFamily: FONTS.sans,
      fontSize: TYPOGRAPHY.captionSize,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.white,
      textAlign: 'center',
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
