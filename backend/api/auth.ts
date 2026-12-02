import {
  dbGetUser,
  dbUpsertUser,
  dbSaveOtpChallenge,
  dbGetOtpChallenge,
  dbIncrementOtpAttempts,
  dbDeleteOtpChallenge,
  dbGetStaffByEmployeeId,
  dbUpsertStaffAccount,
  BackendUserProfile,
} from '../db/database';
import {
  generateSixDigitOtp,
  hashSecret,
  verifySecret,
  signSessionToken,
  getSessionFromRequest,
  requireStaffSession,
  sendSmsOtp,
} from '../lib/auth';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    const queryAction = String(req.query?.action || '').trim();
    const session = getSessionFromRequest(req);

    if (queryAction === 'me') {
      if (!session) {
        return res
          .status(401)
          .json({ ok: false, error: 'Authentication required. Please sign in.' });
      }
      const user = await dbGetUser(session.phone);
      return res.status(200).json({
        ok: true,
        session,
        userProfile: user,
      });
    }

    const phone = String(req.query?.phone || '').replace(/\D/g, '').slice(-10);
    if (!session) {
      return res
        .status(401)
        .json({ ok: false, error: 'Authentication required. Please sign in.' });
    }
    if (session.role !== 'STORE_STAFF' && session.phone !== phone) {
      return res.status(403).json({ ok: false, error: 'Access denied' });
    }

    const user = await dbGetUser(phone);
    if (!user) {
      return res.status(404).json({ ok: false, error: 'Profile not found' });
    }
    return res.status(200).json({ ok: true, userProfile: user });
  }

  const body =
    typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const {
    action,
    phone,
    name,
    otp,
    trustDelta,
    employeeId,
    staffPin,
    assignedStore,
    isManager,
  } = body;
  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);

  if (action === 'send-otp') {
    if (cleanPhone.length !== 10) {
      return res
        .status(400)
        .json({ ok: false, error: 'Valid 10-digit Indian mobile number required' });
    }

    const existing = await dbGetOtpChallenge(cleanPhone);
    if (existing) {
      const elapsedMs = Date.now() - new Date(existing.lastSentAt).getTime();
      if (elapsedMs < 30_000) {
        const waitSec = Math.ceil((30_000 - elapsedMs) / 1000);
        return res.status(429).json({
          ok: false,
          error: `Please wait ${waitSec}s before requesting another OTP.`,
        });
      }
    }

    const generatedOtp = generateSixDigitOtp();
    const { hash, salt } = hashSecret(generatedOtp);
    const expiresAtIso = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    await dbSaveOtpChallenge(cleanPhone, hash, salt, expiresAtIso);

    const smsResult = await sendSmsOtp(cleanPhone, generatedOtp);
    if (smsResult.deliveryMode !== 'PILOT_FALLBACK' && !smsResult.delivered) {
      return res.status(502).json({
        ok: false,
        error: smsResult.error || 'Failed to send OTP SMS. Please try again.',
      });
    }

    return res.status(200).json({
      ok: true,
      message:
        smsResult.deliveryMode === 'PILOT_FALLBACK'
          ? `Verification code generated for +91 ${cleanPhone}`
          : `6-digit OTP sent via SMS to +91 ${cleanPhone}`,
      deliveryMode: smsResult.deliveryMode,
      expiresInSec: 300,
      ...(smsResult.deliveryMode === 'PILOT_FALLBACK'
        ? { pilotOtp: generatedOtp }
        : {}),
    });
  }

  if (action === 'verify-otp') {
    if (cleanPhone.length !== 10) {
      return res
        .status(400)
        .json({ ok: false, error: 'Valid 10-digit phone number required' });
    }
    const cleanOtp = String(otp || '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      return res
        .status(400)
        .json({ ok: false, error: 'Valid 6-digit OTP is required' });
    }

    const challenge = await dbGetOtpChallenge(cleanPhone);
    if (!challenge) {
      return res.status(401).json({
        ok: false,
        error: 'No active OTP found. Please request a new code.',
      });
    }

    if (new Date(challenge.expiresAt).getTime() < Date.now()) {
      await dbDeleteOtpChallenge(cleanPhone);
      return res.status(401).json({
        ok: false,
        error: 'OTP expired. Please request a new code.',
      });
    }

    if (challenge.attempts >= 5) {
      return res.status(429).json({
        ok: false,
        error: 'Too many incorrect OTP attempts. Please request a new code.',
      });
    }

    const isValid = verifySecret(cleanOtp, challenge.otpHash, challenge.otpSalt);
    if (!isValid) {
      const nextAttempts = await dbIncrementOtpAttempts(cleanPhone);
      const remaining = Math.max(0, 5 - nextAttempts);
      return res.status(401).json({
        ok: false,
        error:
          remaining > 0
            ? `Incorrect OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
            : 'Too many incorrect OTP attempts. Please request a new code.',
      });
    }

    await dbDeleteOtpChallenge(cleanPhone);

    const existing = await dbGetUser(cleanPhone);
    const resolvedName = String(
      name || existing?.name || 'Express Shopper'
    ).trim();

    const profile: BackendUserProfile = {
      name: resolvedName,
      phone: cleanPhone,
      role: 'SHOPPER',
      isVerified: true,
      aadhaarLast4: existing?.aadhaarLast4,
      trustScore: existing?.trustScore ?? 95,
      walletBalance: existing?.walletBalance ?? 0,
      verifiedAt: new Date().toISOString(),
    };

    const saved = await dbUpsertUser(profile);
    const sessionToken = signSessionToken({
      role: 'SHOPPER',
      phone: saved.phone,
      name: saved.name,
    });

    return res.status(200).json({
      ok: true,
      userProfile: saved,
      sessionToken,
    });
  }

  if (action === 'staff-login') {
    const cleanEmpId = String(employeeId || '').trim().toUpperCase();
    const cleanPin = String(staffPin || '').trim();

    if (!cleanEmpId) {
      return res
        .status(400)
        .json({ ok: false, error: 'Employee ID is required' });
    }
    if (!/^\d{4,6}$/.test(cleanPin)) {
      return res
        .status(400)
        .json({ ok: false, error: '4 to 6 digit Staff PIN is required' });
    }

    const staff = await dbGetStaffByEmployeeId(cleanEmpId);
    if (
      !staff ||
      !staff.isActive ||
      !verifySecret(cleanPin, staff.pinHash, staff.pinSalt)
    ) {
      return res.status(401).json({
        ok: false,
        error: 'Invalid Employee ID or Staff PIN',
      });
    }

    const profile: BackendUserProfile = {
      name: staff.name,
      phone: staff.phone,
      role: 'STORE_STAFF',
      employeeId: staff.employeeId,
      assignedStore: staff.assignedStore,
      isVerified: true,
      trustScore: 100,
      walletBalance: 0,
      verifiedAt: new Date().toISOString(),
    };

    const saved = await dbUpsertUser(profile);
    const sessionToken = signSessionToken({
      role: 'STORE_STAFF',
      phone: saved.phone,
      name: saved.name,
      employeeId: staff.employeeId,
      assignedStore: staff.assignedStore,
      isManager: staff.isManager,
    });

    return res.status(200).json({
      ok: true,
      userProfile: saved,
      sessionToken,
      isManager: staff.isManager,
    });
  }

  if (action === 'create-staff') {
    const staffSession = requireStaffSession(req, res);
    if (!staffSession) return;
    if (!staffSession.isManager) {
      return res.status(403).json({
        ok: false,
        error: 'Store manager privileges required to add staff accounts.',
      });
    }

    const cleanEmpId = String(employeeId || '').trim().toUpperCase();
    const cleanPin = String(staffPin || '').trim();
    const cleanName = String(name || '').trim();
    if (!cleanEmpId || !cleanName || cleanPhone.length !== 10 || !/^\d{4,6}$/.test(cleanPin)) {
      return res.status(400).json({
        ok: false,
        error: 'Employee ID, name, 10-digit phone, and 4-6 digit PIN are required.',
      });
    }

    const { hash, salt } = hashSecret(cleanPin);
    const created = await dbUpsertStaffAccount({
      employeeId: cleanEmpId,
      phone: cleanPhone,
      name: cleanName,
      assignedStore:
        assignedStore ||
        staffSession.assignedStore ||
        'Reliance/DMart Express Pilot - Store #01',
      pinHash: hash,
      pinSalt: salt,
      isActive: true,
      isManager: Boolean(isManager),
    });

    return res.status(200).json({
      ok: true,
      staff: {
        employeeId: created.employeeId,
        phone: created.phone,
        name: created.name,
        assignedStore: created.assignedStore,
        isActive: created.isActive,
        isManager: created.isManager,
      },
    });
  }

  if (action === 'adjust-trust') {
    const staffSession = requireStaffSession(req, res);
    if (!staffSession) return;

    const user = await dbGetUser(cleanPhone);
    if (!user) {
      return res.status(404).json({ ok: false, error: 'User not found' });
    }
    user.trustScore = Math.max(
      0,
      Math.min(100, user.trustScore + (Number(trustDelta) || 0))
    );
    const saved = await dbUpsertUser(user);
    return res.status(200).json({ ok: true, userProfile: saved });
  }

  if (action === 'topup-wallet') {
    return res.status(400).json({
      ok: false,
      error: 'Wallet top-ups are disabled. Complete payments directly via Razorpay Checkout.',
    });
  }

  if (action === 'link-kyc') {
    return res.status(400).json({
      ok: false,
      error: 'Manual KYC entry is disabled. Live DigiLocker KYC verification is required.',
    });
  }

  return res.status(400).json({ ok: false, error: 'Unsupported auth action' });
}
