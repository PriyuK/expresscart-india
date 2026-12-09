import * as crypto from 'crypto';
import { dbGetFamilyRoom, dbUpsertFamilyRoom, BackendFamilyRoom } from '../db/database';
import { getSessionFromRequest, SessionPayload } from '../lib/auth';
import { clientIp, enforceRateLimits, rule } from '../lib/rateLimit';

/**
 * Family mode: two signed-in shoppers share one bill using a 4-digit PIN.
 * Only the host (cart #1) and the shopper who joined (cart #2) can read or
 * change the room; joining by PIN is rate-limited so PINs cannot be guessed.
 */

function cleanPinOf(value: unknown): string {
  return String(value || '').replace(/\D/g, '').slice(0, 4);
}

function isParticipant(room: BackendFamilyRoom, session: SessionPayload): boolean {
  return room.session.hostPhone === session.phone || room.session.memberPhone === session.phone;
}

function randomPin(): string {
  return String(crypto.randomInt(1000, 10000));
}

const MAX_ITEMS_PER_CART = 200;

function sanitizeItems(items: unknown): any[] {
  return Array.isArray(items) ? items.slice(0, MAX_ITEMS_PER_CART) : [];
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const session = getSessionFromRequest(req);
  if (!session || session.role !== 'SHOPPER') {
    return res.status(401).json({
      ok: false,
      code: 'SIGN_IN_REQUIRED',
      error: 'Please sign in with your mobile number to use Family Mode.',
    });
  }

  if (req.method === 'GET') {
    const pinCode = cleanPinOf(req.query?.pinCode);
    if (!/^\d{4}$/.test(pinCode)) {
      return res.status(400).json({ ok: false, error: 'Enter a valid 4-digit Family PIN.' });
    }
    const room = await dbGetFamilyRoom(pinCode);
    if (!room || !room.session?.isActive || !isParticipant(room, session)) {
      return res.status(404).json({
        ok: false,
        error: 'Invalid or expired 4-digit Family PIN.',
      });
    }
    return res.status(200).json({ ok: true, room });
  }

  let body: Record<string, any> = {};
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  } catch {
    return res.status(400).json({ ok: false, error: 'Invalid request body' });
  }
  const { action, pinCode, memberName, cart1Items, cart2Items, activeSlot } = body;

  if (action === 'create') {
    // The server picks the PIN; a requested PIN is not honoured (it could take over a live room)
    let cleanPin = randomPin();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const existing = await dbGetFamilyRoom(cleanPin);
      if (!existing || !existing.session?.isActive) break;
      cleanPin = randomPin();
    }

    const room: BackendFamilyRoom = {
      session: {
        sessionId: `FAM-${cleanPin}`,
        pinCode: cleanPin,
        hostName: session.name || 'Primary Shopper (Cart #1)',
        hostPhone: session.phone,
        memberName: String(memberName || '').trim().slice(0, 60) || 'Family Member (Cart #2)',
        memberPhone: undefined,
        isActive: true,
        createdAt: new Date().toLocaleTimeString(),
      },
      cart1Items: sanitizeItems(cart1Items),
      cart2Items: sanitizeItems(cart2Items),
      paidOrderId: undefined,
      paidByName: undefined,
      paidAt: undefined,
      paidExitPass: undefined,
      updatedAt: new Date().toISOString(),
    };

    const saved = await dbUpsertFamilyRoom(cleanPin, room);
    return res.status(200).json({ ok: true, room: saved });
  }

  const cleanPin = cleanPinOf(pinCode);
  if (!/^\d{4}$/.test(cleanPin)) {
    return res.status(400).json({
      ok: false,
      error: 'Enter a valid 4-digit Family PIN.',
    });
  }

  if (action === 'join') {
    const blocked = await enforceRateLimits(
      res,
      [rule('familyJoinPerPhone', session.phone), rule('familyJoinPerIp', clientIp(req))],
      'Too many Family PIN attempts.'
    );
    if (blocked) return;

    const room = await dbGetFamilyRoom(cleanPin);
    if (!room || !room.session?.isActive) {
      return res.status(404).json({
        ok: false,
        error:
          'Invalid or expired 4-digit Family PIN. Ask the host to share their active PIN.',
      });
    }
    if (room.session.hostPhone === session.phone) {
      return res.status(400).json({
        ok: false,
        error: 'You created this family cart. Share the PIN with the second phone.',
      });
    }
    if (room.session.memberPhone && room.session.memberPhone !== session.phone) {
      return res.status(409).json({
        ok: false,
        code: 'FAMILY_FULL',
        error: 'Another phone has already joined this family cart.',
      });
    }
    if (room.paidExitPass || room.paidOrderId) {
      return res.status(409).json({
        ok: false,
        code: 'FAMILY_ALREADY_PAID',
        error:
          'This family cart has already been paid. Start a new family session for a new trip.',
      });
    }
    room.session.memberPhone = session.phone;
    room.session.memberName = String(memberName || session.name || '').trim().slice(0, 60) || room.session.memberName;
    room.updatedAt = new Date().toISOString();
    const saved = await dbUpsertFamilyRoom(cleanPin, room);
    return res.status(200).json({ ok: true, room: saved });
  }

  const room = await dbGetFamilyRoom(cleanPin);
  if (!room || !isParticipant(room, session)) {
    return res.status(404).json({
      ok: false,
      error: 'Family session is no longer active.',
    });
  }

  if (action === 'sync') {
    if (!room.session?.isActive) {
      return res.status(404).json({
        ok: false,
        error: 'Family session is no longer active.',
      });
    }

    if (room.paidExitPass || room.paidOrderId) {
      return res.status(200).json({
        ok: true,
        alreadyPaid: true,
        room,
      });
    }

    // The host owns cart #1 (and cart #2 while nobody has joined, for one phone
    // running both carts); the phone that joined owns cart #2 only.
    const isHost = room.session.hostPhone === session.phone;
    const mayWriteCart1 = isHost;
    const mayWriteCart2 = !isHost || !room.session.memberPhone;
    if (activeSlot === 1) {
      if (mayWriteCart1 && Array.isArray(cart1Items)) room.cart1Items = sanitizeItems(cart1Items);
    } else if (activeSlot === 2) {
      if (mayWriteCart2 && Array.isArray(cart2Items)) room.cart2Items = sanitizeItems(cart2Items);
    } else {
      if (mayWriteCart1 && Array.isArray(cart1Items)) room.cart1Items = sanitizeItems(cart1Items);
      if (mayWriteCart2 && Array.isArray(cart2Items)) room.cart2Items = sanitizeItems(cart2Items);
    }

    room.updatedAt = new Date().toISOString();
    const saved = await dbUpsertFamilyRoom(cleanPin, room);
    return res.status(200).json({ ok: true, room: saved });
  }

  if (action === 'close') {
    room.session.isActive = false;
    room.updatedAt = new Date().toISOString();
    await dbUpsertFamilyRoom(cleanPin, room);
    return res.status(200).json({ ok: true });
  }

  return res.status(400).json({ ok: false, error: 'Unsupported family action' });
}
