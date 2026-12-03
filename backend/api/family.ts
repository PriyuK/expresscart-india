import { dbGetFamilyRoom, dbUpsertFamilyRoom, BackendFamilyRoom } from '../db/database';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    const pinCode = String(req.query?.pinCode || '').replace(/\D/g, '').slice(0, 4);
    if (!/^\d{4}$/.test(pinCode)) {
      return res.status(400).json({ ok: false, error: 'Enter a valid 4-digit Family PIN.' });
    }
    const room = await dbGetFamilyRoom(pinCode);
    if (!room || !room.session?.isActive) {
      return res.status(404).json({
        ok: false,
        error: 'Invalid or expired 4-digit Family PIN.',
      });
    }
    return res.status(200).json({ ok: true, room });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const { action, pinCode, hostName, hostPhone, memberName, cart1Items, cart2Items, activeSlot } = body;

  if (action === 'create') {
    const requestedPin = String(pinCode || '').replace(/\D/g, '').slice(0, 4);
    let cleanPin = /^\d{4}$/.test(requestedPin)
      ? requestedPin
      : String(Math.floor(1000 + Math.random() * 9000));

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const existing = await dbGetFamilyRoom(cleanPin);
      if (!existing || !existing.session?.isActive) {
        break;
      }
      cleanPin = String(Math.floor(1000 + Math.random() * 9000));
    }

    const room: BackendFamilyRoom = {
      session: {
        sessionId: `FAM-${cleanPin}`,
        pinCode: cleanPin,
        hostName: hostName || 'Primary Shopper (Cart #1)',
        hostPhone: hostPhone || '9820411290',
        memberName: memberName || 'Family Member (Cart #2)',
        isActive: true,
        createdAt: new Date().toLocaleTimeString(),
      },
      cart1Items: Array.isArray(cart1Items) ? cart1Items : [],
      cart2Items: Array.isArray(cart2Items) ? cart2Items : [],
      paidOrderId: undefined,
      paidByName: undefined,
      paidAt: undefined,
      paidExitPass: undefined,
      updatedAt: new Date().toISOString(),
    };

    const saved = await dbUpsertFamilyRoom(cleanPin, room);
    return res.status(200).json({ ok: true, room: saved });
  }

  if (action === 'join') {
    const cleanPin = String(pinCode || '').replace(/\D/g, '').slice(0, 4);
    if (!/^\d{4}$/.test(cleanPin)) {
      return res.status(400).json({
        ok: false,
        error: 'Enter a valid 4-digit Family PIN.',
      });
    }
    const room = await dbGetFamilyRoom(cleanPin);
    if (!room || !room.session?.isActive) {
      return res.status(404).json({
        ok: false,
        error:
          'Invalid or expired 4-digit Family PIN. Ask the host to share their active PIN.',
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
    if (memberName) {
      room.session.memberName = String(memberName).trim();
    }
    room.updatedAt = new Date().toISOString();
    const saved = await dbUpsertFamilyRoom(cleanPin, room);
    return res.status(200).json({ ok: true, room: saved });
  }

  if (action === 'sync') {
    const cleanPin = String(pinCode || '').replace(/\D/g, '').slice(0, 4);
    if (!/^\d{4}$/.test(cleanPin)) {
      return res.status(400).json({
        ok: false,
        error: 'Enter a valid 4-digit Family PIN.',
      });
    }
    const room = await dbGetFamilyRoom(cleanPin);
    if (!room || !room.session?.isActive) {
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

    if (activeSlot === 1 && Array.isArray(cart1Items)) {
      room.cart1Items = cart1Items;
    } else if (activeSlot === 2 && Array.isArray(cart2Items)) {
      room.cart2Items = cart2Items;
    } else {
      if (Array.isArray(cart1Items)) room.cart1Items = cart1Items;
      if (Array.isArray(cart2Items)) room.cart2Items = cart2Items;
    }

    room.updatedAt = new Date().toISOString();
    const saved = await dbUpsertFamilyRoom(cleanPin, room);
    return res.status(200).json({ ok: true, room: saved });
  }

  if (action === 'close') {
    const cleanPin = String(pinCode || '').replace(/\D/g, '').slice(0, 4);
    if (/^\d{4}$/.test(cleanPin)) {
      const room = await dbGetFamilyRoom(cleanPin);
      if (room) {
        room.session.isActive = false;
        room.updatedAt = new Date().toISOString();
        await dbUpsertFamilyRoom(cleanPin, room);
      }
    }
    return res.status(200).json({ ok: true });
  }

  return res.status(400).json({ ok: false, error: 'Unsupported family action' });
}
