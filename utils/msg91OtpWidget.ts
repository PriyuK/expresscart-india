import { Platform } from 'react-native';

const MSG91_WIDGET_ID = process.env.EXPO_PUBLIC_MSG91_WIDGET_ID || '';
const MSG91_TOKEN_AUTH = process.env.EXPO_PUBLIC_MSG91_TOKEN_AUTH || '';
const MSG91_SCRIPT_SRC = 'https://verify.msg91.com/otp-provider.js';

declare global {
  interface Window {
    initSendOTP?: (config: Record<string, any>) => any;
    sendOtp?: (
      identifier: string,
      success?: (data: any) => void,
      failure?: (err: any) => void
    ) => Promise<any> | void;
    verifyOtp?: (
      otp: string,
      success?: (data: any) => void,
      failure?: (err: any) => void,
      reqId?: string
    ) => Promise<any> | void;
    retryOtp?: (
      channel: string | null,
      success?: (data: any) => void,
      failure?: (err: any) => void,
      reqId?: string
    ) => Promise<any> | void;
    getWidgetData?: () => any;
    hcaptcha?: any;
  }
}

export function isMsg91WidgetConfigured(): boolean {
  return (
    Platform.OS === 'web' && Boolean(MSG91_WIDGET_ID && MSG91_TOKEN_AUTH)
  );
}

let _scriptLoadPromise: Promise<void> | null = null;
let _initPromise: Promise<void> | null = null;
let _isInitialized = false;
let _currentReqId: string | null = null;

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

function extractErrorMessage(err: any, fallback: string): string {
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  const candidates = [
    err?.message,
    err?.data?.message,
    err?.error,
    Array.isArray(err?.errors) ? err.errors[0] : undefined,
    Array.isArray(err?.data?.errors) ? err.data.errors[0] : undefined,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return fallback;
}

export async function initMsg91Headless(): Promise<void> {
  if (!isMsg91WidgetConfigured()) {
    throw new Error('MSG91 OTP widget is not configured for this environment.');
  }

  if (
    _isInitialized &&
    typeof window !== 'undefined' &&
    typeof window.sendOtp === 'function' &&
    window.getWidgetData?.()
  ) {
    return;
  }

  if (_initPromise) {
    return _initPromise;
  }

  _initPromise = (async () => {
    try {
      await loadMsg91WidgetScript();

      window.initSendOTP?.({
        widgetId: MSG91_WIDGET_ID,
        tokenAuth: MSG91_TOKEN_AUTH,
        exposeMethods: true,
        success: () => {},
        failure: () => {},
      });

      let widgetData: any = null;
      for (let i = 0; i < 60; i += 1) {
        if (
          typeof window !== 'undefined' &&
          typeof window.sendOtp === 'function' &&
          typeof window.getWidgetData === 'function'
        ) {
          const wd = window.getWidgetData();
          if (wd) {
            widgetData = wd;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      if (!widgetData) {
        throw new Error('SMS verification service took too long to initialize.');
      }

      if (
        widgetData.captchaValidations &&
        widgetData.widgetMeta?.captcha_type === 1
      ) {
        for (let i = 0; i < 40; i += 1) {
          if (typeof window.hcaptcha !== 'undefined') {
            break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      _isInitialized = true;
    } catch (err) {
      _isInitialized = false;
      _initPromise = null;
      throw err;
    }
  })();

  return _initPromise;
}

export function getMsg91WidgetConfig(): {
  otpLength: number;
  retryTimeSec: number;
  retryCount: number;
} {
  const wd =
    typeof window !== 'undefined' && typeof window.getWidgetData === 'function'
      ? window.getWidgetData()
      : null;

  return {
    otpLength: Number(wd?.otpLength) || 4,
    retryTimeSec: Number(wd?.retryTime) || 10,
    retryCount: Number(wd?.retryCount ?? 2),
  };
}

export function resetMsg91OtpSession(): void {
  _currentReqId = null;
}

export async function sendMsg91Otp(phone10: string): Promise<{
  ok: boolean;
  reqId?: string;
  autoVerifiedAccessToken?: string;
  error?: string;
}> {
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
    await initMsg91Headless();
  } catch (err: any) {
    return {
      ok: false,
      error: extractErrorMessage(err, 'Unable to initialize SMS verification.'),
    };
  }

  if (typeof window.sendOtp !== 'function') {
    return { ok: false, error: 'SMS OTP sender is not ready. Please try again.' };
  }

  _currentReqId = null;

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const done = (result: {
      ok: boolean;
      reqId?: string;
      autoVerifiedAccessToken?: string;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      done({ ok: false, error: 'Sending OTP timed out. Please try again.' });
    }, 20000);

    try {
      const maybePromise = window.sendOtp?.(
        `91${cleanPhone}`,
        (data: any) => {
          const reqId =
            data?.message ||
            data?.data?.request_id ||
            data?.data?.requestId ||
            data?.data?.reqId ||
            '';
          _currentReqId =
            typeof reqId === 'string' && reqId.trim() ? reqId.trim() : null;

          if (data?.invisibleVerified && data?.['access-token']) {
            done({
              ok: true,
              reqId: _currentReqId || undefined,
              autoVerifiedAccessToken: String(data['access-token']),
            });
            return;
          }

          done({
            ok: true,
            reqId: _currentReqId || undefined,
          });
        },
        (err: any) => {
          done({
            ok: false,
            error: extractErrorMessage(
              err,
              'Could not send SMS OTP. Please try again.'
            ),
          });
        }
      );

      if (maybePromise && typeof (maybePromise as Promise<any>).then === 'function') {
        (maybePromise as Promise<any>)
          .then(() => {
            if (!settled) {
              setTimeout(() => {
                done({
                  ok: false,
                  error:
                    'Verification check did not complete. Please try again.',
                });
              }, 150);
            }
          })
          .catch((err: any) => {
            done({
              ok: false,
              error: extractErrorMessage(
                err,
                'Could not send SMS OTP. Please try again.'
              ),
            });
          });
      }
    } catch (err: any) {
      done({
        ok: false,
        error: extractErrorMessage(
          err,
          'Could not send SMS OTP. Please try again.'
        ),
      });
    }
  });
}

export async function verifyMsg91Otp(otp: string): Promise<{
  ok: boolean;
  accessToken?: string;
  error?: string;
}> {
  const cleanOtp = otp.replace(/\D/g, '');
  if (cleanOtp.length < 4 || cleanOtp.length > 6) {
    return { ok: false, error: 'Please enter a valid OTP.' };
  }

  if (typeof window === 'undefined' || typeof window.verifyOtp !== 'function') {
    return {
      ok: false,
      error: 'OTP verification is not ready. Please request a new OTP.',
    };
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const done = (result: { ok: boolean; accessToken?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      done({ ok: false, error: 'OTP verification timed out. Please try again.' });
    }, 15000);

    try {
      const maybePromise = window.verifyOtp?.(
        cleanOtp,
        (data: any) => {
          const accessToken = extractAccessToken(data);
          if (!accessToken) {
            done({
              ok: false,
              error: 'OTP verified, but verification token was missing.',
            });
            return;
          }
          _currentReqId = null;
          done({ ok: true, accessToken });
        },
        (err: any) => {
          done({
            ok: false,
            error: extractErrorMessage(
              err,
              'Invalid or expired OTP. Please try again.'
            ),
          });
        },
        _currentReqId || undefined
      );

      if (maybePromise && typeof (maybePromise as Promise<any>).catch === 'function') {
        (maybePromise as Promise<any>).catch((err: any) => {
          done({
            ok: false,
            error: extractErrorMessage(
              err,
              'Invalid or expired OTP. Please try again.'
            ),
          });
        });
      }
    } catch (err: any) {
      done({
        ok: false,
        error: extractErrorMessage(
          err,
          'Invalid or expired OTP. Please try again.'
        ),
      });
    }
  });
}

export async function retryMsg91Otp(
  channel: '11' | '12' = '11'
): Promise<{ ok: boolean; error?: string }> {
  if (
    typeof window === 'undefined' ||
    typeof window.retryOtp !== 'function' ||
    !_currentReqId
  ) {
    return {
      ok: false,
      error: 'Please request a fresh OTP first.',
    };
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const done = (result: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    timer = setTimeout(() => {
      done({ ok: false, error: 'Resend request timed out. Please try again.' });
    }, 15000);

    try {
      const maybePromise = window.retryOtp?.(
        channel,
        () => {
          done({ ok: true });
        },
        (err: any) => {
          done({
            ok: false,
            error: extractErrorMessage(err, 'Could not resend OTP right now.'),
          });
        },
        _currentReqId || undefined
      );

      if (maybePromise && typeof (maybePromise as Promise<any>).catch === 'function') {
        (maybePromise as Promise<any>).catch((err: any) => {
          done({
            ok: false,
            error: extractErrorMessage(err, 'Could not resend OTP right now.'),
          });
        });
      }
    } catch (err: any) {
      done({
        ok: false,
        error: extractErrorMessage(err, 'Could not resend OTP right now.'),
      });
    }
  });
}
