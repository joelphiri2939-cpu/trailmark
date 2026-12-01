import { onCall } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, HttpsError, db, bad, user, writeAudit } from './lib.js';

const DONE = ['completed', 'cancelled', 'archived'];

/** Controlled account closure: shared project records are preserved; the user leaves projects and the login is disabled. */
export const closeAccount = onCall(async (req) => {
  const u = user(req);
  if (req.data?.confirm !== 'CLOSE') throw bad('Type CLOSE to confirm');
  const refs = await db.collection(`users/${u.uid}/projectRefs`).get();
  const projects = await Promise.all(refs.docs.map((r) => db.doc(`projects/${r.id}`).get()));
  for (const p of projects) {
    if (p.exists && p.data().createdBy === u.uid && !DONE.includes(p.data().status)) {
      throw new HttpsError('failed-precondition', `You own "${p.data().title}", which is still ${p.data().status}. Complete, cancel or archive it first.`);
    }
  }
  for (const p of projects) {
    if (!p.exists) continue;
    await db.runTransaction(async (tx) => {
      const pRef = p.ref, [ps, ms] = await Promise.all([tx.get(pRef), tx.get(pRef.collection('participants').doc(u.uid))]);
      if (!ms.exists || ms.data().status !== 'active') return;
      const aud = writeAudit(tx, pRef, ps.data(), u.uid, 'participant.left', u.uid, { reason: 'account_closed' });
      tx.update(ms.ref, { status: 'left', principal: false, leftAt: FieldValue.serverTimestamp() });
      tx.update(pRef, { ...aud, principalUids: FieldValue.arrayRemove(u.uid) });
    });
  }
  const batch = db.batch();
  refs.docs.forEach((r) => batch.delete(r.ref));
  (await db.collection(`users/${u.uid}/orgRefs`).get()).docs.forEach((r) => { batch.delete(r.ref); batch.delete(db.doc(`organisations/${r.id}/members/${u.uid}`)); });
  batch.update(db.doc(`users/${u.uid}`), { closedAt: FieldValue.serverTimestamp(), phone: FieldValue.delete() });
  await batch.commit();
  await getAuth().updateUser(u.uid, { disabled: true });
  return { ok: true };
});
