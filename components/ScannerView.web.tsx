import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
} from 'react-native';
import {
  BarcodeDetector,
  prepareZXingModule,
  type BarcodeFormat,
} from 'barcode-detector/ponyfill';
import {
  Camera,
  ScanLine,
  AlertTriangle,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  X,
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
  playScanErrorTone,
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
import { DARK as EC_DARK, LIGHT as EC_LIGHT, FONT as EC_FONT } from '../theme/ec';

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

const DIFFERENT_BARCODE_DEBOUNCE_MS = 550;
const MOVE_AWAY_RELEASE_MS = 1100;
const LENS_ALARM_REPEAT_MS = 4000;
const TROUBLE_HINT_DELAY_MS = 5000;

let zxingPrepared = false;
function ensureZXingConfigured() {
  if (zxingPrepared) return;
  zxingPrepared = true;
  try {
    prepareZXingModule({
      overrides: {
        locateFile: (path: string, prefix: string) => {
          if (path.endsWith('.wasm')) {
            return '/zxing_reader.wasm';
          }
          return `${prefix}${path}`;
        },
      },
    });
  } catch {
    // Ignore if module overrides were already locked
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
  manualValue,
  onManualChange,
  onManualSubmitOverride,
}: ScannerViewProps) {
  const isDarkMode = useCartStore((s) => s.isDarkMode);
  const COLORS = useMemo(() => scannerColors(isDarkMode), [isDarkMode]);
  const styles = useMemo(() => createStyles(COLORS), [COLORS]);

  const resolvedHudPrompt =
    hudPrompt ||
    (scanMode === 'qr'
      ? 'Center customer exit QR in frame'
      : 'Align barcode inside the box');
  const resolvedCooldownLabel =
    cooldownLabel ||
    (scanMode === 'qr' ? 'Exit pass scanned' : 'Added to cart');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const startRequestIdRef = useRef<number>(0);

  const lastScannedTime = useRef<number>(0);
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
  const heldBarcodeRef = useRef<string | null>(null);
  const lastSeenHeldAtRef = useRef<number>(0);

  const [flashActive, setFlashActive] = useState(false);
  const [cooldownActive, setCooldownActive] = useState(false);
  const [isHoldingSameBarcode, setIsHoldingSameBarcode] = useState(false);
  const [cameraStarted, setCameraStarted] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [needsUserGesture, setNeedsUserGesture] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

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
  const [scanHint, setScanHint] = useState<{
    kind: 'low_light' | 'trouble';
    text: string;
  } | null>(null);
  const [cartWatchStatus, setCartWatchStatus] = useState<
    'idle' | 'watching' | 'covered' | 'motion'
  >('idle');

  useEffect(() => {
    unlockScannerAudio();
    ensureZXingConfigured();
  }, []);

  const triggerScan = useCallback(
    (data: string, options?: { bypassHoldLock?: boolean }) => {
      const cleaned = data.trim();
      if (!cleaned) return;
      const now = Date.now();
      if (
        !options?.bypassHoldLock &&
        now - lastScannedTime.current < DIFFERENT_BARCODE_DEBOUNCE_MS
      ) {
        return;
      }
      lastScannedTime.current = now;
      if (!options?.bypassHoldLock) {
        heldBarcodeRef.current = cleaned;
        lastSeenHeldAtRef.current = now;
        setIsHoldingSameBarcode(false);
      }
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
      }, DIFFERENT_BARCODE_DEBOUNCE_MS);

      playSuccessBeep();
      onScanRef.current(cleaned);
    },
    [onWakeScanner]
  );

  const stopCamera = useCallback(() => {
    startRequestIdRef.current += 1;
    heldBarcodeRef.current = null;
    lastSeenHeldAtRef.current = 0;
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
      } catch {
        // Ignore cleanup errors
      }
    }
    if (isMountedRef.current) {
      setCameraStarted(false);
      setTorchSupported(false);
      setTorchOn(false);
      setScanHint(null);
      setIsHoldingSameBarcode(false);
    }
  }, []);

  const startCamera = useCallback(async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraError('Camera API unavailable — type barcode below.');
      setNeedsUserGesture(true);
      return;
    }

    unlockScannerAudio();
    ensureZXingConfigured();
    stopCamera();
    const reqId = startRequestIdRef.current;
    setCameraError(null);
    setNeedsUserGesture(false);
    setScanHint(null);

    const constraintsToTry: MediaStreamConstraints[] = [
      {
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      },
      {
        video: { facingMode: 'environment' },
        audio: false,
      },
      {
        video: true,
        audio: false,
      },
    ];

    let stream: MediaStream | null = null;
    let lastErr: unknown = null;

    for (const constraints of constraintsToTry) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (reqId !== startRequestIdRef.current || !isMountedRef.current) {
      stream?.getTracks().forEach((t) => t.stop());
      return;
    }

    if (!stream) {
      const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
      setCameraStarted(false);
      setNeedsUserGesture(true);
      setCameraError(
        msg.includes('NotAllowedError') || msg.includes('Permission')
          ? `Allow camera access to scan ${scanMode === 'qr' ? 'QR codes' : 'barcodes'}.`
          : scanMode === 'qr'
          ? 'Point camera at customer exit QR or search below.'
          : 'Point camera at a barcode or enter the number below.'
      );
      return;
    }

    streamRef.current = stream;
    const videoEl = videoRef.current;
    if (!videoEl) {
      stream.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      return;
    }

    videoEl.setAttribute('playsinline', 'true');
    videoEl.setAttribute('webkit-playsinline', 'true');
    videoEl.srcObject = stream;
    try {
      await videoEl.play();
    } catch {
      // Autoplay might need user gesture on strict mobile browsers
    }

    const track = stream.getVideoTracks()[0];
    if (track) {
      const caps = track.getCapabilities?.() as
        | (MediaTrackCapabilities & {
            torch?: boolean;
            focusMode?: string[];
          })
        | undefined;

      if (caps?.focusMode?.includes('continuous')) {
        track
          .applyConstraints({
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          })
          .catch(() => {});
      }
      if (caps?.torch && isMountedRef.current) {
        setTorchSupported(true);
      }
    }

    if (isMountedRef.current) {
      cameraStartedAtRef.current = Date.now();
      setCameraStarted(true);
    }
  }, [scanMode, stopCamera]);

  const handleToggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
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
  }, [torchOn]);

  const handlePhotoCaptureChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;

      unlockScannerAudio();
      ensureZXingConfigured();

      const formats: BarcodeFormat[] =
        scanMode === 'qr'
          ? ['qr_code']
          : [
              'ean_13',
              'ean_8',
              'upc_a',
              'upc_e',
              'code_128',
              'code_39',
              'itf',
              'qr_code',
            ];

      try {
        const detector = new BarcodeDetector({ formats });
        const bitmap = await createImageBitmap(file);
        try {
          const hits = await detector.detect(bitmap);
          const match = hits.find((h) => Boolean(h?.rawValue?.trim()));
          if (match?.rawValue) {
            triggerScan(match.rawValue, { bypassHoldLock: true });
            return;
          }
        } finally {
          bitmap.close();
        }
        playScanErrorTone();
        setScanHint({
          kind: 'trouble',
          text: 'No barcode detected in photo — try flatter framing or enter digits',
        });
      } catch {
        playScanErrorTone();
        setScanHint({
          kind: 'trouble',
          text: 'Could not inspect photo — try brighter light or enter digits',
        });
      }
    },
    [scanMode, triggerScan]
  );

  const effectiveActiveScan = isScanning && !isRollingSleep;

  useEffect(() => {
    isMountedRef.current = true;
    if (effectiveActiveScan) {
      const timer = setTimeout(() => {
        startCamera();
      }, 100);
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

  // ZXing-C++ WebAssembly BarcodeDetector Loop (Full Frame + Magnified Center Band)
  useEffect(() => {
    if (!cameraStarted || isRollingSleep || typeof document === 'undefined') {
      return;
    }

    ensureZXingConfigured();
    const formats: BarcodeFormat[] =
      scanMode === 'qr'
        ? ['qr_code']
        : [
            'ean_13',
            'ean_8',
            'upc_a',
            'upc_e',
            'code_128',
            'code_39',
            'itf',
            'qr_code',
          ];

    let detector: BarcodeDetector;
    try {
      detector = new BarcodeDetector({ formats });
    } catch {
      return;
    }

    const scanCanvas = document.createElement('canvas');
    const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
    if (!scanCtx) return;

    let cancelled = false;
    let tickCount = 0;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const runDetectTick = async () => {
      if (cancelled) return;

      const video = videoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const useCenterCrop = scanMode === 'barcode' && tickCount % 2 === 1;
        tickCount += 1;

        try {
          if (useCenterCrop) {
            const sx = Math.round(vw * 0.1);
            const sy = Math.round(vh * 0.2);
            const sw = Math.max(120, Math.round(vw * 0.8));
            const sh = Math.max(80, Math.round(vh * 0.6));
            const targetW = Math.min(840, sw);
            const targetH = Math.max(80, Math.round((targetW * sh) / sw));
            if (scanCanvas.width !== targetW || scanCanvas.height !== targetH) {
              scanCanvas.width = targetW;
              scanCanvas.height = targetH;
            }
            scanCtx.drawImage(video, sx, sy, sw, sh, 0, 0, targetW, targetH);
          } else {
            const targetW = Math.min(960, vw);
            const targetH = Math.max(96, Math.round((targetW * vh) / vw));
            if (scanCanvas.width !== targetW || scanCanvas.height !== targetH) {
              scanCanvas.width = targetW;
              scanCanvas.height = targetH;
            }
            scanCtx.drawImage(video, 0, 0, targetW, targetH);
          }

          const hits = await detector.detect(scanCanvas);
          const match = hits?.find((h) => Boolean(h?.rawValue?.trim()));
          if (match?.rawValue && !cancelled) {
            const cleaned = match.rawValue.trim();
            if (heldBarcodeRef.current === cleaned) {
              lastSeenHeldAtRef.current = Date.now();
              setScanHint(null);
              setIsHoldingSameBarcode(true);
            } else {
              triggerScan(cleaned);
            }
          } else if (
            heldBarcodeRef.current &&
            Date.now() - lastSeenHeldAtRef.current >= MOVE_AWAY_RELEASE_MS
          ) {
            heldBarcodeRef.current = null;
            setIsHoldingSameBarcode(false);
          }
        } catch {
          // Ignore single-frame decode errors
        }
      }

      if (!cancelled) {
        timeoutId = setTimeout(runDetectTick, 140);
      }
    };

    timeoutId = setTimeout(runDetectTick, 160);
    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [cameraStarted, isRollingSleep, scanMode, triggerScan]);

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
      const video = videoRef.current;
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
      if (heldBarcodeRef.current) {
        setScanHint(null);
      } else if (analysis.meanLuma < 52) {
        setScanHint({
          kind: 'low_light',
          text: 'Low light — move to brighter light or turn on flash',
        });
      } else if (idleSinceMs >= TROUBLE_HINT_DELAY_MS) {
        setScanHint({
          kind: 'trouble',
          text: 'Hold barcode 15–20 cm away · tap Photo icon or type digits',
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
  }, [enableCartWatch, cameraStarted, scanMode]);

  const handleManualSubmit = () => {
    const cleaned = currentManualValue.trim();
    if (!cleaned) return;
    if (onManualSubmitOverride) {
      onManualSubmitOverride(cleaned);
      return;
    }
    triggerScan(cleaned, { bypassHoldLock: true });
    updateManualValue('');
  };

  return (
    <View style={styles.container}>
      <View
        style={[
          styles.readerContainer,
          !showManualEntry && styles.fullHeightLayer,
        ]}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            minWidth: '100%',
            minHeight: '100%',
            objectFit: 'cover',
            objectPosition: 'center center',
            display: 'block',
            opacity: effectiveActiveScan ? 1 : 0,
            pointerEvents: 'none',
            WebkitTransform: 'translateZ(0)',
            transform: 'translateZ(0)',
          }}
        />
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handlePhotoCaptureChange}
          style={{ display: 'none' }}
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
          <Text style={styles.overlaySub} numberOfLines={2}>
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
                  scanHint && !isHoldingSameBarcode && styles.liveHudTextWarn,
                ]}
                numberOfLines={2}
              >
                {cooldownActive
                  ? resolvedCooldownLabel
                  : isHoldingSameBarcode
                  ? 'Already scanned · move away or scan next item'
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
          <View style={styles.manualInputWrap}>
            <TextInput
              style={styles.manualInput}
              value={currentManualValue}
              onChangeText={updateManualValue}
              placeholder={manualPlaceholder}
              placeholderTextColor={COLORS.textSecondary}
              onSubmitEditing={handleManualSubmit}
              returnKeyType="done"
            />
            {currentManualValue.length > 0 && (
              <TouchableOpacity
                style={styles.manualClearBtn}
                onPress={() => updateManualValue('')}
                accessibilityLabel="Clear input"
              >
                <X
                  size={15}
                  color={COLORS.textSecondary}
                  strokeWidth={ICON.strokeWidth}
                />
              </TouchableOpacity>
            )}
          </View>
          {scanMode === 'barcode' && (
            <TouchableOpacity
              style={styles.photoScanBtn}
              onPress={() => photoInputRef.current?.click()}
              activeOpacity={0.8}
              accessibilityLabel="Scan barcode from photo"
            >
              <ImagePlus
                size={18}
                color={COLORS.textPrimary}
                strokeWidth={ICON.strokeWidth}
              />
            </TouchableOpacity>
          )}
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

type ScannerColors = ThemeColors & { onAccent: string };

/** Old token shape, filled from the new ExpressCart palette. */
function scannerColors(isDarkMode?: boolean): ScannerColors {
  const p = isDarkMode ? EC_DARK : EC_LIGHT;
  return {
    ...getThemeColors(isDarkMode),
    accent: p.green,
    onAccent: p.onGreen,
    danger: p.danger,
    background: p.bg,
    surface: p.surface,
    divider: p.border,
    textPrimary: p.text,
    textSecondary: p.textMuted,
  };
}

const createStyles = (COLORS: ScannerColors) =>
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
      overflow: 'hidden',
      backgroundColor: '#000000',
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
      fontFamily: EC_FONT,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.textPrimary,
      marginBottom: SPACING.xs,
    },
    standbySub: {
      fontFamily: EC_FONT,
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
      fontFamily: EC_FONT,
      fontSize: TYPOGRAPHY.bodySize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.onAccent,
    },
    overlaySub: {
      fontFamily: EC_FONT,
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
      height: 112,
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
      fontFamily: EC_FONT,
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
      right: 68,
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
      fontFamily: EC_FONT,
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
      fontFamily: EC_FONT,
      fontSize: TYPOGRAPHY.sectionHeadingSize,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.white,
      textAlign: 'center',
    },
    coveredAlarmSub: {
      fontFamily: EC_FONT,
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
      fontFamily: EC_FONT,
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
      gap: 6,
    },
    manualInputWrap: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      height: 38,
      backgroundColor: COLORS.surface,
      borderRadius: RADIUS.card,
      paddingLeft: SPACING.md,
      paddingRight: 4,
    },
    manualInput: {
      flex: 1,
      height: 38,
      minWidth: 0,
      fontFamily: EC_FONT,
      fontSize: 16,
      fontWeight: TYPOGRAPHY.weightRegular,
      color: COLORS.textPrimary,
    },
    manualClearBtn: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
    photoScanBtn: {
      width: 38,
      height: 38,
      borderRadius: RADIUS.card,
      backgroundColor: COLORS.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    manualSubmitBtn: {
      height: 38,
      paddingHorizontal: SPACING.md,
      backgroundColor: COLORS.accent,
      borderRadius: RADIUS.card,
      alignItems: 'center',
      justifyContent: 'center',
    },
    manualSubmitBtnDisabled: {
      opacity: 0.4,
    },
    manualSubmitText: {
      fontFamily: EC_FONT,
      fontSize: 13,
      fontWeight: TYPOGRAPHY.weightSemibold,
      color: COLORS.onAccent,
    },
  });
