import {
  dbGetUser,
  dbUpsertUser,
  dbDeleteShopperAccount,
  dbSaveOtpChallenge,
  dbGetOtpChallenge,
  dbIncrementOtpAttempts,
  dbDeleteOtpChallenge,
  dbGetStaffByEmployeeId,
  dbUpsertStaffAccount,
  dbRecordStaffLogin,
  dbWriteAudit,
  dbRecordTrustEvent,
  isManagerRole,
  StaffWriteError,
  BackendStaffAccount,
  BackendUserProfile,
  StaffRole,
} from '../db/database';
import {
  generateSixDigitOtp,
  hashSecret,
  verifySecret,
  signSessionToken,
  getSessionFromRequest,
  requireRole,
  staffRoleOf,
  MANAGER_ROLES,
  SessionPayload,
  sendSmsOtp,
  readEnvFileVar,
} from '../lib/auth';
import { clientIp, enforceRateLimits, rule } from '../lib/rateLimit';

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
      const user =
        session.role === 'STORE_STAFF' ? staffProfileFromSession(session) : await dbGetUser(session.phone);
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
    idToken,
    accessToken,
    trustDelta,
    employeeId,
    staffPin,
    assignedStore,
    isManager,
    staffRole,
    legalAcceptedAt,
    legalPolicyVersion,
  } = body;
  const CURRENT_POLICY_VERSION = '2.0';
  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  const ip = clientIp(req);

  if (action === 'msg91-login' || action === 'firebase-login') {
    const blocked = await enforceRateLimits(res, [rule('tokenLoginPerIp', ip)], 'Too many sign-in attempts.');
    if (blocked) return;
  }

  if (action === 'msg91-login') {
    const cleanAccessToken = String(accessToken || '').trim();
    if (!cleanAccessToken) {
      return res
        .status(401)
        .json({ ok: false, error: 'Valid MSG91 verification token required' });
    }

    const authkey = String(
      process.env.MSG91_AUTH_KEY || readEnvFileVar('MSG91_AUTH_KEY') || ''
    ).trim();

    if (!authkey) {
      return res.status(500).json({
        ok: false,
        error: 'MSG91 verification is not configured on the server',
      });
    }

    try {
      const verifyResp = await fetch(
        'https://control.msg91.com/api/v5/widget/verifyAccessToken',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            authkey,
            'access-token': cleanAccessToken,
          }),
        }
      );

      const verifyJson = (await verifyResp.json().catch(() => ({}))) as {
        type?: string;
        message?: string;
        data?: { mobile?: string };
      };

      if (!verifyResp.ok || verifyJson?.type !== 'success') {
        return res.status(401).json({
          ok: false,
          error: 'Invalid or expired MSG91 OTP verification. Please try again.',
        });
      }

      let resolvedDigits = String(
        verifyJson?.message || verifyJson?.data?.mobile || ''
      )
        .replace(/\D/g, '')
        .slice(-10);

      if (resolvedDigits.length !== 10 && cleanAccessToken.split('.').length === 3) {
        try {
          const payloadB64 = cleanAccessToken
            .split('.')[1]
            .replace(/-/g, '+')
            .replace(/_/g, '/');
          const pad = '='.repeat((4 - (payloadB64.length % 4)) % 4);
          const decoded = JSON.parse(
            Buffer.from(payloadB64 + pad, 'base64').toString('utf8')
          );
          resolvedDigits = String(
            decoded?.mobile || decoded?.identifier || decoded?.phone || ''
          )
            .replace(/\D/g, '')
            .slice(-10);
        } catch {}
      }

      if (resolvedDigits.length !== 10) {
        resolvedDigits = cleanPhone;
      }

      if (resolvedDigits.length !== 10) {
        return res.status(401).json({
          ok: false,
          error: 'Verified 10-digit mobile number missing from MSG91 token.',
        });
      }

      const existing = await dbGetUser(resolvedDigits);
      const resolvedName = String(
        name || existing?.name || 'Express Shopper'
      ).trim();

      const profile: BackendUserProfile = {
        name: resolvedName,
        phone: resolvedDigits,
        role: 'SHOPPER',
        isVerified: true,
        aadhaarLast4: existing?.aadhaarLast4,
        trustScore: existing?.trustScore ?? 95,
        walletBalance: existing?.walletBalance ?? 0,
        verifiedAt: new Date().toISOString(),
        legalAcceptedAt:
          legalAcceptedAt || existing?.legalAcceptedAt || new Date().toISOString(),
        legalPolicyVersion:
          legalPolicyVersion || existing?.legalPolicyVersion || CURRENT_POLICY_VERSION,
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
    } catch {
      return res.status(502).json({
        ok: false,
        error: 'Unable to verify MSG91 OTP right now. Please try again.',
      });
    }
  }

  if (action === 'firebase-login') {
    const cleanIdToken = String(idToken || '').trim();
    const tokenParts = cleanIdToken.split('.');
    if (!cleanIdToken || tokenParts.length !== 3) {
      return res
        .status(401)
        .json({ ok: false, error: 'Valid Firebase verification token required' });
    }

    const expectedProjectId = String(
      process.env.FIREBASE_PROJECT_ID ||
        process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID ||
        readEnvFileVar('FIREBASE_PROJECT_ID') ||
        readEnvFileVar('EXPO_PUBLIC_FIREBASE_PROJECT_ID') ||
        'expresscart-577dd'
    ).trim();

    try {
      const normalized = tokenParts[1].replace(/-/g, '+').replace(/_/g, '/');
      const pad = '='.repeat((4 - (normalized.length % 4)) % 4);
      const decodedPayload = JSON.parse(
        Buffer.from(normalized + pad, 'base64').toString('utf8')
      );
      if (decodedPayload?.aud !== expectedProjectId) {
        return res.status(401).json({
          ok: false,
          error: 'Invalid Firebase project token audience',
        });
      }
    } catch {
      return res
        .status(401)
        .json({ ok: false, error: 'Malformed Firebase token' });
    }

    const apiKey = String(
      process.env.FIREBASE_WEB_API_KEY ||
        process.env.EXPO_PUBLIC_FIREBASE_API_KEY ||
        readEnvFileVar('FIREBASE_WEB_API_KEY') ||
        readEnvFileVar('EXPO_PUBLIC_FIREBASE_API_KEY') ||
        ''
    ).trim();

    if (!apiKey) {
      return res.status(500).json({
        ok: false,
        error: 'Firebase authentication is not configured on the server',
      });
    }

    try {
      const lookupResp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
          apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: cleanIdToken }),
        }
      );

      if (!lookupResp.ok) {
        return res.status(401).json({
          ok: false,
          error: 'Invalid or expired Firebase phone verification. Please try again.',
        });
      }

      const lookupJson = (await lookupResp.json()) as {
        users?: Array<{ phoneNumber?: string }>;
      };
      const verifiedUser = lookupJson?.users?.[0];
      const verifiedPhone = String(verifiedUser?.phoneNumber || '')
        .replace(/\D/g, '')
        .slice(-10);

      if (verifiedPhone.length !== 10) {
        return res.status(401).json({
          ok: false,
          error: 'Verified phone number missing from Firebase session',
        });
      }

      const existing = await dbGetUser(verifiedPhone);
      const resolvedName = String(
        name || existing?.name || 'Express Shopper'
      ).trim();

      const profile: BackendUserProfile = {
        name: resolvedName,
        phone: verifiedPhone,
        role: 'SHOPPER',
        isVerified: true,
        aadhaarLast4: existing?.aadhaarLast4,
        trustScore: existing?.trustScore ?? 95,
        walletBalance: existing?.walletBalance ?? 0,
        verifiedAt: new Date().toISOString(),
        legalAcceptedAt:
          legalAcceptedAt || existing?.legalAcceptedAt || new Date().toISOString(),
        legalPolicyVersion:
          legalPolicyVersion || existing?.legalPolicyVersion || CURRENT_POLICY_VERSION,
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
    } catch {
      return res.status(502).json({
        ok: false,
        error: 'Unable to verify Firebase phone token right now.',
      });
    }
  }

  if (action === 'send-otp') {
    if (cleanPhone.length !== 10) {
      return res
        .status(400)
        .json({ ok: false, error: 'Valid 10-digit Indian mobile number required' });
    }
    const blocked = await enforceRateLimits(
      res,
      [rule('otpSendPerPhone', cleanPhone), rule('otpSendPerIp', ip)],
      'Too many OTP requests.'
    );
    if (blocked) return;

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
    const blocked = await enforceRateLimits(
      res,
      [rule('otpVerifyPerPhone', cleanPhone), rule('otpVerifyPerIp', ip)],
      'Too many OTP attempts.'
    );
    if (blocked) return;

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
      legalAcceptedAt:
        legalAcceptedAt || existing?.legalAcceptedAt || new Date().toISOString(),
      legalPolicyVersion:
        legalPolicyVersion || existing?.legalPolicyVersion || CURRENT_POLICY_VERSION,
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
    const blocked = await enforceRateLimits(
      res,
      [rule('staffPinPerEmployee', cleanEmpId), rule('staffPinPerIp', ip)],
      'Too many sign-in attempts for this Employee ID.'
    );
    if (blocked) return;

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

    // Staff are not shoppers: no users row is written, so a staff sign-in can
    // never overwrite the shopper profile of someone with the same phone.
    const role: StaffRole = staff.role ?? (staff.isManager ? 'BRANCH_MANAGER' : 'GUARD');
    const sessionPayload: Omit<SessionPayload, 'iat' | 'exp'> = {
      role: 'STORE_STAFF',
      phone: staff.phone,
      name: staff.name,
      employeeId: staff.employeeId,
      assignedStore: staff.assignedStore,
      isManager: isManagerRole(role),
      staffId: staff.id,
      staffRole: role,
      orgId: staff.orgId,
      branchId: staff.branchId ?? null,
    };
    const sessionToken = signSessionToken(sessionPayload);
    const profile = staffProfileFromSession(sessionPayload, {
      legalAcceptedAt: legalAcceptedAt || new Date().toISOString(),
      legalPolicyVersion: legalPolicyVersion || CURRENT_POLICY_VERSION,
    });

    await dbRecordStaffLogin(staff.id);
    await dbWriteAudit({
      orgId: staff.orgId,
      branchId: staff.branchId,
      actorType: 'STAFF',
      actorId: staff.employeeId,
      action: 'STAFF_LOGIN',
      entity: 'staff',
      entityId: staff.employeeId,
      ip,
    });

    return res.status(200).json({
      ok: true,
      userProfile: profile,
      sessionToken,
      isManager: isManagerRole(role),
      staff: {
        employeeId: staff.employeeId,
        name: staff.name,
        role,
        branchId: staff.branchId ?? null,
        branchName: staff.assignedStore,
      },
    });
  }

  if (action === 'create-staff') {
    const staffSession = requireRole(
      req,
      res,
      MANAGER_ROLES,
      'Store manager privileges required to add staff accounts.'
    );
    if (!staffSession) return;
    const actorRole = staffRoleOf(staffSession);

    const cleanEmpId = String(employeeId || '').trim().toUpperCase();
    const cleanPin = String(staffPin || '').trim();
    const cleanName = String(name || '').trim();
    if (!cleanEmpId || !cleanName || cleanPhone.length !== 10 || !/^\d{4,6}$/.test(cleanPin)) {
      return res.status(400).json({
        ok: false,
        error: 'Employee ID, name, 10-digit phone, and 4-6 digit PIN are required.',
      });
    }

    // Role: explicit staffRole, or the older isManager flag. Branch managers add
    // floor roles; only an org admin can add another branch manager.
    const requestedRole: StaffRole = staffRole
      ? (String(staffRole).trim().toUpperCase() as StaffRole)
      : isManager
        ? 'BRANCH_MANAGER'
        : 'GUARD';
    const allowedRoles: StaffRole[] =
      actorRole === 'ORG_ADMIN'
        ? ['BRANCH_MANAGER', 'GUARD', 'FLOOR_STAFF', 'CASHIER']
        : ['GUARD', 'FLOOR_STAFF', 'CASHIER'];
    if (!allowedRoles.includes(requestedRole)) {
      return res.status(403).json({
        ok: false,
        code: 'ROLE_NOT_ALLOWED',
        error: `You can add these roles: ${allowedRoles.join(', ')}.`,
      });
    }

    // Staff are always added to the manager's own branch.
    const managerStore = String(staffSession.assignedStore || '').trim();
    const managerBranchId = staffSession.branchId || null;
    if (!managerStore && !managerBranchId) {
      return res.status(403).json({ ok: false, error: 'Your account has no store assigned.' });
    }
    if (assignedStore && String(assignedStore).trim() !== managerStore) {
      return res.status(403).json({ ok: false, error: 'You can only add staff to your own store.' });
    }
    const existingStaff = await dbGetStaffByEmployeeId(cleanEmpId);
    const sameBranch = (s: BackendStaffAccount) =>
      managerBranchId && s.branchId ? s.branchId === managerBranchId : s.assignedStore === managerStore;
    if (
      existingStaff &&
      (!sameBranch(existingStaff) ||
        existingStaff.employeeId === staffSession.employeeId ||
        (existingStaff.isManager && actorRole !== 'ORG_ADMIN'))
    ) {
      return res.status(409).json({
        ok: false,
        error: `Employee ID ${cleanEmpId} already exists. Choose a different ID.`,
      });
    }

    const { hash, salt } = hashSecret(cleanPin);
    let created: BackendStaffAccount;
    try {
      created = await dbUpsertStaffAccount({
        employeeId: cleanEmpId,
        phone: cleanPhone,
        name: cleanName,
        assignedStore: managerStore,
        branchId: managerBranchId,
        pinHash: hash,
        pinSalt: salt,
        isActive: true,
        isManager: isManagerRole(requestedRole),
        role: requestedRole,
      });
    } catch (err) {
      if (err instanceof StaffWriteError) {
        return res.status(err.code === 'PHONE_TAKEN' ? 409 : 400).json({ ok: false, code: err.code, error: err.message });
      }
      throw err;
    }

    await dbWriteAudit({
      orgId: staffSession.orgId,
      branchId: created.branchId ?? managerBranchId,
      actorType: 'STAFF',
      actorId: staffSession.employeeId,
      action: existingStaff ? 'STAFF_UPDATE' : 'STAFF_CREATE',
      entity: 'staff',
      entityId: created.employeeId,
      before: existingStaff
        ? { role: existingStaff.role, branch: existingStaff.assignedStore, isActive: existingStaff.isActive }
        : undefined,
      after: { role: created.role, branch: created.assignedStore, isActive: created.isActive, pinReset: true },
      ip,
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
        role: created.role,
      },
    });
  }

  if (action === 'adjust-trust') {
    // Floor staff help shoppers; they do not change trust scores.
    const staffSession = requireRole(
      req,
      res,
      ['BRANCH_MANAGER', 'GUARD', 'CASHIER'],
      'Your role cannot change trust scores.'
    );
    if (!staffSession) return;

    // Guards may apply a penalty (down to -30) or the +1 for a clean exit;
    // anything larger, including resets, needs a manager.
    const delta = Math.trunc(Number(trustDelta) || 0);
    if (delta < -100 || delta > 100) {
      return res.status(400).json({ ok: false, error: 'Trust change must be between -100 and +100.' });
    }
    if ((delta > 1 || delta < -30) && !MANAGER_ROLES.includes(staffRoleOf(staffSession))) {
      return res.status(403).json({
        ok: false,
        code: 'MANAGER_REQUIRED',
        error: 'Only a store manager can make this trust change.',
      });
    }
    const user = await dbGetUser(cleanPhone);
    if (!user || user.role === 'STORE_STAFF') {
      return res.status(404).json({ ok: false, error: 'User not found' });
    }
    const before = user.trustScore;
    user.trustScore = Math.max(0, Math.min(100, user.trustScore + delta));
    const saved = await dbUpsertUser(user);
    await dbRecordTrustEvent({
      phone: cleanPhone,
      delta: saved.trustScore - before,
      scoreAfter: saved.trustScore,
      reason: delta === 1 ? 'CLEAN_EXIT' : 'STAFF_ADJUST',
      orderId: typeof body.orderId === 'string' ? body.orderId.trim().slice(0, 40) || null : null,
      orgId: staffSession.orgId,
      branchId: staffSession.branchId,
      staffId: staffSession.staffId,
    });
    await dbWriteAudit({
      orgId: staffSession.orgId,
      branchId: staffSession.branchId,
      actorType: 'STAFF',
      actorId: staffSession.employeeId,
      action: 'TRUST_ADJUST',
      entity: 'shopper',
      // Last 4 digits only: the audit log is readable by managers.
      entityId: `******${cleanPhone.slice(-4)}`,
      before: { trustScore: before },
      after: { trustScore: saved.trustScore, delta },
      ip,
    });
    return res.status(200).json({ ok: true, userProfile: saved });
  }

  if (action === 'record-consent') {
    const session = getSessionFromRequest(req);
    if (!session) {
      return res.status(401).json({
        ok: false,
        error: 'Authentication required to record consent.',
      });
    }
    const existing = await dbGetUser(session.phone);
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'Profile not found' });
    }
    existing.legalAcceptedAt = new Date().toISOString();
    existing.legalPolicyVersion = String(
      legalPolicyVersion || CURRENT_POLICY_VERSION
    );
    const saved = await dbUpsertUser(existing);
    return res.status(200).json({ ok: true, userProfile: saved });
  }

  if (action === 'delete-account') {
    const session = getSessionFromRequest(req);
    if (!session) {
      return res.status(401).json({
        ok: false,
        error: 'Authentication required to delete your account.',
      });
    }
    if (session.role === 'STORE_STAFF') {
      return res.status(403).json({
        ok: false,
        error: 'Store staff accounts must be deactivated by your store manager.',
      });
    }
    await dbDeleteShopperAccount(session.phone);
    return res.status(200).json({
      ok: true,
      deleted: true,
      message: 'Your account and personal data have been permanently deleted.',
    });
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

/** The profile the app shows for a signed-in staff member (never stored in users). */
function staffProfileFromSession(
  session: Omit<SessionPayload, 'iat' | 'exp'>,
  legal: { legalAcceptedAt?: string; legalPolicyVersion?: string } = {}
): BackendUserProfile {
  return {
    name: session.name,
    phone: session.phone,
    role: 'STORE_STAFF',
    employeeId: session.employeeId,
    assignedStore: session.assignedStore,
    isVerified: true,
    trustScore: 100,
    walletBalance: 0,
    verifiedAt: new Date().toISOString(),
    legalAcceptedAt: legal.legalAcceptedAt,
    legalPolicyVersion: legal.legalPolicyVersion,
  };
}
