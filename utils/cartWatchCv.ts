export type CartWatchEvent =
  | { type: 'CAMERA_COVERED'; meanLuma: number }
  | { type: 'UNSCANNED_MOTION'; motionScore: number }
  | {
      type: 'COLOR_MISMATCH';
      barcode: string;
      productName: string;
      storePrice: number;
      expectedColor: string;
      detectedColor: string;
      detectedColorName: string;
      hueDiffDeg: number;
    };

export interface FrameAnalysis {
  gray: Uint8Array;
  meanLuma: number;
  lumaStdDev: number;
  isCovered: boolean;
  motionScore: number;
  dominantColorHex: string;
  dominantColorName: string;
  dominantSaturation: number;
}

const FRAME_W = 64;
const FRAME_H = 48;

function rgbToHsv(
  r: number,
  g: number,
  b: number
): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) {
      h = ((gn - bn) / d) % 6;
    } else if (max === gn) {
      h = (bn - rn) / d + 2;
    } else {
      h = (rn - gn) / d + 4;
    }
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function parseHexToRgb(
  hex: string
): { r: number; g: number; b: number } | null {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)
      ? null
      : { r, g, b };
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)
      ? null
      : { r, g, b };
  }
  return null;
}

function hueToColorName(h: number, s: number): string {
  if (s < 0.22) return 'Neutral';
  if (h < 18 || h >= 342) return 'Red';
  if (h < 42) return 'Orange';
  if (h < 68) return 'Yellow';
  if (h < 155) return 'Green';
  if (h < 192) return 'Teal';
  if (h < 258) return 'Blue';
  if (h < 305) return 'Purple';
  return 'Pink';
}

export function analyzeVideoFrame(
  video: HTMLVideoElement,
  prevGray: Uint8Array | null,
  canvas?: HTMLCanvasElement
): FrameAnalysis | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }

  const targetCanvas =
    canvas ||
    (typeof document !== 'undefined' ? document.createElement('canvas') : null);
  if (!targetCanvas) return null;

  if (targetCanvas.width !== FRAME_W) targetCanvas.width = FRAME_W;
  if (targetCanvas.height !== FRAME_H) targetCanvas.height = FRAME_H;

  const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, FRAME_W, FRAME_H);
  const { data } = ctx.getImageData(0, 0, FRAME_W, FRAME_H);
  const totalPixels = FRAME_W * FRAME_H;
  const gray = new Uint8Array(totalPixels);

  let sumLuma = 0;
  let movedPixels = 0;

  let satCount = 0;
  let satSumR = 0;
  let satSumG = 0;
  let satSumB = 0;
  let cropCount = 0;
  let cropSumR = 0;
  let cropSumG = 0;
  let cropSumB = 0;

  for (let y = 0; y < FRAME_H; y += 1) {
    const inCenterY = y >= 14 && y < 34;
    for (let x = 0; x < FRAME_W; x += 1) {
      const i = y * FRAME_W + x;
      const offset = i * 4;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];

      const luma = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      gray[i] = luma;
      sumLuma += luma;

      if (prevGray && Math.abs(luma - prevGray[i]) > 22) {
        movedPixels += 1;
      }

      if (inCenterY && x >= 19 && x < 45) {
        cropCount += 1;
        cropSumR += r;
        cropSumG += g;
        cropSumB += b;

        const { s, v } = rgbToHsv(r, g, b);
        if (s >= 0.22 && v >= 0.12) {
          satCount += 1;
          satSumR += r;
          satSumG += g;
          satSumB += b;
        }
      }
    }
  }

  const meanLuma = sumLuma / totalPixels;
  let sqDiffSum = 0;
  for (let i = 0; i < totalPixels; i += 1) {
    const diff = gray[i] - meanLuma;
    sqDiffSum += diff * diff;
  }
  const lumaStdDev = Math.sqrt(sqDiffSum / totalPixels);
  const isCovered = meanLuma < 18 && lumaStdDev < 8;
  const motionScore = prevGray ? Math.round((movedPixels / totalPixels) * 100) : 0;

  const useChromatic = satCount >= Math.max(8, Math.floor(cropCount * 0.12));
  const avgR = useChromatic ? satSumR / satCount : cropSumR / Math.max(1, cropCount);
  const avgG = useChromatic ? satSumG / satCount : cropSumG / Math.max(1, cropCount);
  const avgB = useChromatic ? satSumB / satCount : cropSumB / Math.max(1, cropCount);

  const hsv = rgbToHsv(avgR, avgG, avgB);
  const dominantColorHex = rgbToHex(avgR, avgG, avgB);
  const dominantColorName = hueToColorName(hsv.h, hsv.s);

  return {
    gray,
    meanLuma,
    lumaStdDev,
    isCovered,
    motionScore,
    dominantColorHex,
    dominantColorName,
    dominantSaturation: hsv.s,
  };
}

export function comparePackageColors(
  expectedHex: string,
  detectedHex: string,
  detectedColorName: string,
  detectedSaturation: number
): { mismatch: boolean; hueDiffDeg: number } {
  const expectedRgb = parseHexToRgb(expectedHex);
  const detectedRgb = parseHexToRgb(detectedHex);
  if (!expectedRgb || !detectedRgb) {
    return { mismatch: false, hueDiffDeg: 0 };
  }

  const expHsv = rgbToHsv(expectedRgb.r, expectedRgb.g, expectedRgb.b);
  const detHsv = rgbToHsv(detectedRgb.r, detectedRgb.g, detectedRgb.b);

  if (expHsv.s < 0.28 || detectedSaturation < 0.28 || detectedColorName === 'Neutral') {
    return { mismatch: false, hueDiffDeg: 0 };
  }

  const rawDiff = Math.abs(expHsv.h - detHsv.h);
  const hueDiffDeg = Math.round(Math.min(rawDiff, 360 - rawDiff));
  return {
    mismatch: hueDiffDeg >= 75,
    hueDiffDeg,
  };
}
