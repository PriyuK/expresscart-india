import { Platform } from 'react-native';
import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  ConfirmationResult,
} from 'firebase/auth';

const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY || '',
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN || '',
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || '',
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID || '',
};

export const RECAPTCHA_CONTAINER_ID = 'expresscart-recaptcha-container';

let activeConfirmation: ConfirmationResult | null = null;
let activeRecaptcha: RecaptchaVerifier | null = null;

export function isFirebasePhoneAuthConfigured(): boolean {
  return (
    Platform.OS === 'web' &&
    Boolean(
      firebaseConfig.apiKey &&
        firebaseConfig.authDomain &&
        firebaseConfig.projectId &&
        firebaseConfig.appId
    )
  );
}

function getFirebaseApp(): FirebaseApp {
  return getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
}

export function clearFirebasePhoneSession(
  containerId = RECAPTCHA_CONTAINER_ID
): void {
  if (activeRecaptcha) {
    try {
      activeRecaptcha.clear();
    } catch {}
    activeRecaptcha = null;
  }
  activeConfirmation = null;

  if (typeof document !== 'undefined') {
    const el = document.getElementById(containerId);
    if (el) {
      el.innerHTML = '';
    }
  }
}

function mapFirebaseAuthError(err: any, fallback: string): string {
  const code = String(err?.code || '');
  switch (code) {
    case 'auth/invalid-phone-number':
      return 'Invalid 10-digit Indian mobile number.';
    case 'auth/too-many-requests':
      return 'Too many OTP requests. Please wait a few minutes and try again.';
    case 'auth/quota-exceeded':
      return 'Daily SMS quota exceeded on this Firebase plan. Try again tomorrow.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Authentication settings.';
    case 'auth/captcha-check-failed':
      return 'Verification challenge failed. Please refresh and try again.';
    case 'auth/operation-not-allowed':
      return 'Phone sign-in is not enabled in Firebase Authentication.';
    case 'auth/invalid-verification-code':
      return 'Incorrect OTP code. Please check the SMS and try again.';
    case 'auth/code-expired':
      return 'OTP expired. Please request a new code.';
    default:
      return err?.message ? String(err.message) : fallback;
  }
}

export async function sendFirebasePhoneOtp(
  phone10: string,
  containerId = RECAPTCHA_CONTAINER_ID
): Promise<{ ok: boolean; error?: string }> {
  if (!isFirebasePhoneAuthConfigured()) {
    return {
      ok: false,
      error: 'Firebase Phone Auth is not configured for this environment.',
    };
  }

  const cleanPhone = phone10.replace(/\D/g, '').slice(-10);
  if (cleanPhone.length !== 10) {
    return { ok: false, error: 'Please enter a valid 10-digit mobile number.' };
  }

  try {
    clearFirebasePhoneSession(containerId);

    const app = getFirebaseApp();
    const auth = getAuth(app);
    auth.useDeviceLanguage();

    const verifier = new RecaptchaVerifier(auth, containerId, {
      size: 'invisible',
    });
    activeRecaptcha = verifier;

    const confirmation = await signInWithPhoneNumber(
      auth,
      `+91${cleanPhone}`,
      verifier
    );
    activeConfirmation = confirmation;
    return { ok: true };
  } catch (err: any) {
    clearFirebasePhoneSession(containerId);
    return {
      ok: false,
      error: mapFirebaseAuthError(err, 'Failed to send SMS OTP via Firebase.'),
    };
  }
}

export async function confirmFirebasePhoneOtp(
  otp6: string
): Promise<{ ok: boolean; idToken?: string; error?: string }> {
  const cleanOtp = otp6.trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    return { ok: false, error: 'Please enter the 6-digit OTP.' };
  }
  if (!activeConfirmation) {
    return {
      ok: false,
      error: 'Verification session expired. Please request a new OTP.',
    };
  }

  try {
    const cred = await activeConfirmation.confirm(cleanOtp);
    const idToken = await cred.user.getIdToken(true);
    clearFirebasePhoneSession();
    return { ok: true, idToken };
  } catch (err: any) {
    return {
      ok: false,
      error: mapFirebaseAuthError(err, 'Invalid OTP code. Please try again.'),
    };
  }
}
