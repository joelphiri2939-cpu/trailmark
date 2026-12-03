// Africa's Talking: outbound notifications (outbox pattern), phone verification, delivery reports, inbound replies.
import AfricasTalking from 'africastalking';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { db } from './core.js';
import { HttpError } from './errors.js';
const sms = AfricasTalking({ apiKey: process.env.AT_API_KEY, username: process.env.AT_USERNAME }).SMS;
const send = (to, message) => sms.send({ to: [to], message, ...(process.env.AT_SENDER_ID ? { from: process.env.AT_SENDER_ID } : {}) });

export function normalise(raw, cc = process.env.DEFAULT_CC || '260') {
  let n = String(raw || '').replace(/[\s()-]/g, '');
  n = n.startsWith('00') ? '+' + n.slice(2) : n.startsWith('0') ? '+' + cc + n.slice(1) : n.startsWith('+') ? n : '+' + n;
  if (!/^\+\d{8,15}$/.test(n)) throw new HttpError('invalid-argument', 'Invalid phone number'); return n;
}
const hmac = (uid, c) => createHmac('sha256', process.env.PHONE_SECRET).update(`${uid}:${c}`).digest('hex');

export async function phoneStart(uid, raw) {
  const phone = normalise(raw), ref = db.doc(`phoneCodes/${uid}`), s = await ref.get();
  if (s.exists && Date.now() - s.data().sentAt < 60000) throw new HttpError('resource-exhausted', 'Wait a minute before requesting another code');
  const code = String(randomInt(100000, 1000000));
  await ref.set({ phone, hash: hmac(uid, code), exp: Date.now() + 6e5, attempts: 0, sentAt: Date.now() });
  try { await send(phone, `Trailmark verification code: ${code}. Expires in 10 minutes.`); } catch { throw new HttpError('unavailable', 'Could not send the SMS right now'); }
}
export async function phoneVerify(uid, code) {
  const ref = db.doc(`phoneCodes/${uid}`), s = await ref.get(), d = s.data();
  if (!d || d.exp < Date.now() || d.attempts >= 5) throw new HttpError('failed-precondition', 'Code expired. Request a new one.');
  await ref.update({ attempts: d.attempts + 1 });
  const a = Buffer.from(hmac(uid, String(code).trim())), b = Buffer.from(d.hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError('permission-denied', 'Incorrect code');
  await db.doc(`users/${uid}`).set({ phone: d.phone, phoneVerified: true, smsOptIn: true, phoneVerifiedAt: Date.now() }, { merge: true }); await ref.delete();
}
export const setOptIn = (uid, on) => db.doc(`users/${uid}`).set({ smsOptIn: !!on }, { merge: true });

// Sends queued outbox rows. Called every 15s and by /internal/sms/flush (for an external cron if the instance sleeps).
export async function flush() {
  const s = await db.collection('smsOutbox').where('status', '==', 'queued').limit(50).get(); let n = 0;
  for (const d of s.docs) {
    if (d.data().nextAttemptAt > Date.now()) continue;
    const ok = await db.runTransaction(async tx => { const f = await tx.get(d.ref); if (f.data().status !== 'queued') return false; tx.update(d.ref, { status: 'sending' }); return true; });
    if (!ok) continue;
    const m = d.data(), u = (await db.doc(`users/${m.uid}`).get()).data() || {};
    if (!u.phoneVerified || !u.smsOptIn || !u.phone) { await d.ref.update({ status: 'skipped' }); continue; }
    try {
      const r = (await send(u.phone, `Trailmark: ${m.text}. Open the app to respond.`)).SMSMessageData?.Recipients?.[0];
      if (r && [100, 101, 102].includes(r.statusCode)) await d.ref.update({ status: 'sent', messageId: r.messageId, sentAt: Date.now(), cost: r.cost ?? null });
      else throw new Error(r?.status || 'rejected');
    } catch (e) {
      const a = m.attempts + 1, err = String(e.message).slice(0, 200);
      await d.ref.update(a >= 5 ? { status: 'failed', error: err } : { status: 'queued', attempts: a, nextAttemptAt: Date.now() + Math.min(36e5, 2 ** a * 3e4), error: err });
    }
    n++;
  }
  return n;
}
// AT delivery report callback (form-encoded: id, status, failureReason, ...)
export async function deliveryReport(b) {
  if (!b.id) return;
  const s = await db.collection('smsOutbox').where('messageId', '==', b.id).limit(1).get(); if (s.empty) return;
  const st = String(b.status || ''), up = { delivery: { status: st.slice(0, 30), failureReason: b.failureReason ? String(b.failureReason).slice(0, 100) : null, at: Date.now() } };
  if (st === 'Success') up.status = 'delivered'; else if (/failed|rejected/i.test(st)) up.status = 'undelivered';
  await s.docs[0].ref.update(up);
}
// AT inbound SMS callback (from, text, id, ...). Sender numbers can be spoofed, so SMS can only change SMS preferences, never project records.
export async function inbound(b) {
  const from = String(b.from || ''), text = String(b.text || '').trim(), cmd = text.split(/\s+/)[0].toUpperCase();
  const u = await db.collection('users').where('phone', '==', from).limit(1).get();
  await db.collection('smsInbound').add({ from, text: text.slice(0, 300), cmd, matchedUser: u.empty ? null : u.docs[0].id, at: Date.now() });
  if (u.empty) return; let reply;
  if (cmd === 'STOP') { await u.docs[0].ref.update({ smsOptIn: false }); reply = 'You will no longer receive Trailmark SMS. Reply START to resume.'; }
  else if (cmd === 'START') { await u.docs[0].ref.update({ smsOptIn: true }); reply = 'Trailmark SMS notifications resumed.'; }
  else if (cmd === 'HELP') reply = 'Trailmark: reply STOP to unsubscribe. Use the app to view and respond to project records.';
  else reply = 'Trailmark cannot act on SMS replies. Please open the app to respond. Reply HELP for options.';
  await send(from, reply);
}
