/**
 * ExpressCart design system (redesign, Dec 2026).
 *
 * Calm white (or near-black) screens, green only on things you tap, yellow
 * only on small offer tags, and glass only on surfaces that float over
 * content (top pills, cart bar, sheets, tab bars). On the web glass is a
 * blur approximation; the iOS app will swap in Apple's Liquid Glass inside
 * <Glass> without the screens changing.
 */
import { Platform, TextStyle } from 'react-native';

export interface Palette {
  /** Page background. */
  bg: string;
  /** Quiet filled areas: tiles, inputs, secondary buttons. */
  surface: string;
  /** Cards that sit on the page. */
  card: string;
  border: string;
  text: string;
  textMuted: string;
  /** Primary action fill, and the text/icons on it. */
  green: string;
  onGreen: string;
  /** Green used for text and icons on the page background. */
  greenText: string;
  greenSoft: string;
  /** Offer tags. */
  tagBg: string;
  tagText: string;
  danger: string;
  dangerSoft: string;
  amber: string;
  amberSoft: string;
  /** Floating glass surfaces. */
  glassFill: string;
  glassBorder: string;
  glassHighlight: string;
  shadow: string;
  overlay: string;
  /** Fallback product picture backdrop. */
  thumbBg: string;
}

export const LIGHT: Palette = {
  bg: '#FFFFFF',
  surface: '#F5F5F3',
  card: '#FFFFFF',
  border: '#E9E9E6',
  text: '#16181D',
  textMuted: '#5F6368',
  green: '#0A7A3D',
  onGreen: '#FFFFFF',
  greenText: '#0A7A3D',
  greenSoft: '#EAF6EE',
  tagBg: '#FFF4D1',
  tagText: '#6A4C00',
  danger: '#B3261E',
  dangerSoft: '#FDECEA',
  amber: '#A35300',
  amberSoft: '#FFF1DC',
  glassFill: 'rgba(255,255,255,0.62)',
  glassBorder: 'rgba(255,255,255,0.75)',
  glassHighlight: 'rgba(255,255,255,0.95)',
  shadow: 'rgba(20,20,20,0.12)',
  overlay: 'rgba(10,12,14,0.38)',
  thumbBg: '#F5F5F3',
};

export const DARK: Palette = {
  bg: '#0E0F11',
  surface: '#1A1C1F',
  card: '#151719',
  border: '#2A2D31',
  text: '#F2F3F4',
  textMuted: '#A4A8AE',
  green: '#34C274',
  onGreen: '#04210F',
  greenText: '#5BD892',
  greenSoft: '#11291B',
  tagBg: '#3A300C',
  tagText: '#FFD666',
  danger: '#FF7A6E',
  dangerSoft: '#3A1715',
  amber: '#F2A64A',
  amberSoft: '#3A2A10',
  glassFill: 'rgba(30,32,36,0.62)',
  glassBorder: 'rgba(255,255,255,0.14)',
  glassHighlight: 'rgba(255,255,255,0.22)',
  shadow: 'rgba(0,0,0,0.5)',
  overlay: 'rgba(0,0,0,0.55)',
  thumbBg: '#1E2023',
};

export type ThemeMode = 'system' | 'light' | 'dark';

export const FONT = Platform.select({
  web: "'Plus Jakarta Sans', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  default: undefined,
});

/** Type scale. Weights: 800 for headlines and prices, 700 for labels, 500–600 for body. */
export const TYPE = {
  display: { fontSize: 30, lineHeight: 36, fontWeight: '800', letterSpacing: -0.6 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '800', letterSpacing: -0.3 },
  heading: { fontSize: 17, lineHeight: 22, fontWeight: '800' },
  body: { fontSize: 15, lineHeight: 21, fontWeight: '500' },
  bodyStrong: { fontSize: 15, lineHeight: 21, fontWeight: '700' },
  label: { fontSize: 13, lineHeight: 17, fontWeight: '700' },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
  tiny: { fontSize: 11, lineHeight: 14, fontWeight: '700' },
} satisfies Record<string, TextStyle>;

export type TypeVariant = keyof typeof TYPE;

export const SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 } as const;
export const RADII = { sm: 10, md: 16, lg: 22, xl: 28, pill: 999 } as const;
/** Content width on tablets and laptops: shopper screens stay phone-shaped. */
export const MAX_WIDTH = 480;
export const TOUCH = 44;

/** "₹1,23,456" from rupees (the shopper app still stores rupees). */
export function rupees(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const whole = Math.floor(abs);
  const paise = Math.round((abs - whole) * 100);
  const s = String(whole);
  const grouped = s.length <= 3 ? s : `${s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${s.slice(-3)}`;
  return `${sign}₹${grouped}${paise ? `.${String(paise).padStart(2, '0')}` : ''}`;
}
