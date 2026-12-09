import { Platform } from 'react-native';
import { getApiAuthToken } from '../../../utils/apiClient';

/** Yesterday as an India date, e.g. 2026-12-08. */
export function yesterdayInIndia(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60 * 1000 - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Downloads the store's sales for one day as an Excel file (web). */
export async function downloadSales(day: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return { ok: false, error: 'Downloads work in the browser version of the staff app.' };
  }
  const token = getApiAuthToken();
  if (!token) return { ok: false, error: 'Sign in again to download.' };
  try {
    const res = await fetch(`/api/sales-export?date=${encodeURIComponent(day)}&format=xlsx`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      return { ok: false, error: body?.error || `Download failed (${res.status}).` };
    }
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `sales-${day}.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return { ok: true };
  } catch {
    return { ok: false, error: 'No connection. Try again.' };
  }
}
