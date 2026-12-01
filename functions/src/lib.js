import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { sha256, canon, eventHash, verifyEvents } from './pure.js';

if (!getApps().length) initializeApp();
export const db = getFirestore();
export { FieldValue, Timestamp, HttpsError };

export { sha256, canon };
export const bad = (m) => new HttpsError('invalid-argument', m);
export const denied = (m = 'Not allowed') => new HttpsError('permission-denied', m);
export const missing = (m = 'Record not found') => new HttpsError('not-found', m);

export function str(v, max = 2000, req = false, name = 'field') {
  if (v == null || v === '') { if (req) throw bad(`${name} is required`); return ''; }
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  const t = v.trim();
  if (req && !t) throw bad(`${name} is required`);
  if (t.length > max) throw bad(`${name} is too long`);
  return t;
}
export function int(v, { min = 0, max = 1e13, req = true } = {}, name = 'amount') {
  if (v == null) { if (req) throw bad(`${name} is required`); return 0; }
  if (!Number.isSafeInteger(v) || v < min || v > max) throw bad(`${name} must be a whole number of minor units`);
  return v;
}
export function day(v, name = 'date', req = true) {
  if (!v && !req) return '';
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) throw bad(`${name} must be YYYY-MM-DD`);
  return v;
}
export function oneOf(v, list, name) { if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}`); return v; }
export function currency(v) { if (!/^[A-Z]{3}$/.test(v || '')) throw bad('currency must be a 3-letter code'); return v; }

export function user(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Sign in required');
  if (req.auth.token.email_verified !== true) throw new HttpsError('failed-precondition', 'Verify your email first');
  return { uid: req.auth.uid, email: (req.auth.token.email || '').toLowerCase(), name: req.auth.token.name || req.auth.token.email || '' };
}
export const isAdmin = (me) => !!(me.isOwner || me.role === 'admin' || me.principal);

/** Appends one hash-chained audit event inside a transaction. proj = current project data. */
export function writeAudit(tx, pRef, proj, actorUid, type, recordId, data) {
  const seq = (proj.auditSeq || 0) + 1;
  const prevHash = proj.lastAuditHash || 'GENESIS';
  const ev = { seq, projectId: pRef.id, actorUid, type, recordId: recordId || null, data: JSON.parse(JSON.stringify(data || {})), atIso: new Date().toISOString() };
  const hash = eventHash(prevHash, ev);
  tx.set(pRef.collection('auditEvents').doc(String(seq).padStart(8, '0')), { ...ev, prevHash, hash, at: FieldValue.serverTimestamp() });
  return { auditSeq: seq, lastAuditHash: hash };
}

/**
 * Runs a project mutation: auth + membership + role check, idempotency (opId),
 * one atomic transaction and a hash-chained audit event.
 * fn(ctx) must perform all reads first and return { apply, result, audit, projUpdate }.
 */
export async function mutate(req, { pid, write = true, admin = false }, fn) {
  const u = user(req);
  const opId = str(req.data?.opId, 100, true, 'opId');
  pid = str(pid, 100, true, 'projectId');
  return db.runTransaction(async (tx) => {
    const opRef = db.doc(`ops/${u.uid}_${opId}`);
    const pRef = db.doc(`projects/${pid}`);
    const [op, pSnap, mSnap] = await Promise.all([tx.get(opRef), tx.get(pRef), tx.get(pRef.collection('participants').doc(u.uid))]);
    if (op.exists) return op.data().result;
    if (!pSnap.exists || !mSnap.exists || mSnap.data().status !== 'active') throw denied('You are not a participant of this project');
    const me = mSnap.data(), proj = pSnap.data();
    if (write && me.role === 'observer') throw denied('Observers have read-only access');
    if (admin && !isAdmin(me)) throw denied('Project administrator permission required');
    if (write && ['archived', 'cancelled'].includes(proj.status) && !req.data?.allowClosed) throw new HttpsError('failed-precondition', `Project is ${proj.status}`);
    const ctx = { tx, u, pid, proj, me, pRef, col: (n) => pRef.collection(n), req };
    const out = await fn(ctx);
    out.apply?.();
    const aud = writeAudit(tx, pRef, proj, u.uid, out.audit.type, out.audit.recordId, out.audit.data);
    tx.update(pRef, { ...aud, ...(out.projUpdate || {}) });
    const result = out.result || { ok: true };
    tx.set(opRef, { result, createdAt: FieldValue.serverTimestamp() });
    return result;
  });
}

export async function checkFiles(ctx, ids) {
  if (ids == null) return [];
  if (!Array.isArray(ids) || ids.length > 10) throw bad('fileIds must be a list of up to 10 files');
  const snaps = await Promise.all(ids.map((id) => ctx.tx.get(ctx.col('files').doc(str(id, 100, true, 'fileId')))));
  snaps.forEach((s) => { if (!s.exists || s.data().status !== 'uploaded') throw bad('An attached file is not uploaded or does not belong to this project'); });
  return ids;
}
export function plain(v) {
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}
export async function verifyChain(pid) {
  const s = await db.collection(`projects/${pid}/auditEvents`).orderBy('seq').get();
  return verifyEvents(s.docs.map((d) => d.data()));
}
export async function requireMember(req, pid) {
  const u = user(req);
  const m = await db.doc(`projects/${str(pid, 100, true, 'projectId')}/participants/${u.uid}`).get();
  if (!m.exists || m.data().status !== 'active') throw denied('You are not a participant of this project');
  return { u, me: m.data() };
}
