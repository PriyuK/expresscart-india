import { Platform } from 'react-native';

const MSG91_WIDGET_ID = process.env.EXPO_PUBLIC_MSG91_WIDGET_ID || '';
const MSG91_TOKEN_AUTH = process.env.EXPO_PUBLIC_MSG91_TOKEN_AUTH || '';
const MSG91_SCRIPT_SRC = 'https://verify.msg91.com/otp-provider.js';

declare global {
  interface Window {
    initSendOTP?: (config: Record<string, any>) => void;
  }
}

export function isMsg91WidgetConfigured(): boolean {
  return (
    Platform.OS === 'web' && Boolean(MSG91_WIDGET_ID && MSG91_TOKEN_AUTH)
  );
}

let _scriptLoadPromise: Promise<void> | null = null;

export function loadMsg91WidgetScript(): Promise<void> {
  if (Platform.OS !== 'web' || typeof document === 'undefined') {
    return Promise.reject(new Error('MSG91 web widget is only supported on web'));
  }

  if (typeof window !== 'undefined' && typeof window.initSendOTP === 'function') {
    return Promise.resolve();
  }

  if (_scriptLoadPromise) {
    return _scriptLoadPromise;
  }

  _scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(
      `script[src="${MSG91_SCRIPT_SRC}"]`
    ) as HTMLScriptElement | null;

    const finishWhenReady = () => {
      let checks = 0;
      const poll = setInterval(() => {
        checks += 1;
        if (typeof window !== 'undefined' && typeof window.initSendOTP === 'function') {
          clearInterval(poll);
          resolve();
        } else if (checks >= 30) {
          clearInterval(poll);
          _scriptLoadPromise = null;
          reject(new Error('MSG91 OTP script loaded without initSendOTP'));
        }
      }, 100);
    };

    if (existing) {
      finishWhenReady();
      return;
    }

    const script = document.createElement('script');
    script.src = MSG91_SCRIPT_SRC;
    script.async = true;
    script.onload = finishWhenReady;
    script.onerror = () => {
      _scriptLoadPromise = null;
      reject(new Error('Failed to load MSG91 OTP verification script.'));
    };
    document.head.appendChild(script);
  });

  return _scriptLoadPromise;
}

function extractAccessToken(data: any): string {
  if (typeof data === 'string') return data.trim();
  const candidates = [
    data?.['access-token'],
    data?.accessToken,
    data?.token,
    data?.to?.['access-token'],
    data?.data?.['access-token'],
    data?.message,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

export async function openMsg91OtpWidget(
  phone10: string
): Promise<{ ok: boolean; accessToken?: string; error?: string }> {
  if (!isMsg91WidgetConfigured()) {
    return {
      ok: false,
      error: 'MSG91 OTP widget is not configured for this environment.',
    };
  }

  const cleanPhone = phone10.replace(/\D/g, '').slice(-10);
  if (cleanPhone.length !== 10) {
    return { ok: false, error: 'Please enter a valid 10-digit mobile number.' };
  }

  try {
    await loadMsg91WidgetScript();
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unable to load SMS OTP verification widget.',
    };
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = (result: { ok: boolean; accessToken?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      window.initSendOTP?.({
        widgetId: MSG91_WIDGET_ID,
        tokenAuth: MSG91_TOKEN_AUTH,
        identifier: `91${cleanPhone}`,
        exposeMethods: false,
        success: (data: any) => {
          const token = extractAccessToken(data);
          if (!token) {
            done({
              ok: false,
              error: 'OTP verified, but verification token was missing.',
            });
            return;
          }
          done({ ok: true, accessToken: token });
        },
        failure: (err: any) => {
          const msg =
            typeof err === 'string'
              ? err
              : err?.message ||
                err?.error ||
                'OTP verification was cancelled or failed.';
          done({ ok: false, error: String(msg) });
        },
      });
    } catch (err: any) {
      done({
        ok: false,
        error: err?.message || 'Could not open SMS OTP widget.',
      });
    }
  });
}
