import { onCall } from 'firebase-functions/v2/https';
import { agreementHash } from './pure.js';
import { FieldValue, HttpsError, db, bad, denied, missing, str, int, currency, sha256, canon, mutate, requireMember } from './lib.js';

const KEYS = ['parties', 'scope', 'workDescription', 'materials', 'paymentArrangement', 'deposit', 'milestonesText', 'deadlines', 'completionRequirements',
  'inspection', 'variationProcedure', 'delayProcedure', 'disputeProcedure', 'termination', 'otherConditions'];

function cleanContent(c = {}) {
  const out = {};
  for (const k of KEYS) out[k] = str(c[k], 6000, false, k);
  out.contractPrice = int(c.contractPrice, {}, 'contractPrice');
  out.currency = currency(c.currency);
  const cl = Array.isArray(c.clauses) ? c.clauses : [];
  if (cl.length > 30) throw bad('At most 30 additional clauses');
  out.clauses = cl.map((x) => ({ title: str(x.title, 200, true, 'clause title'), text: str(x.text, 4000, true, 'clause text') }));
  return out;
}
const hashOf = agreementHash;

export const saveAgreementDraft = onCall(async (req) => {
  const d = req.data || {};
  return mutate(req, { pid: d.projectId }, async (c) => {
    const title = str(d.title, 200, true, 'title'), content = cleanContent(d.content);
    if (content.currency !== c.proj.currency) throw bad(`Agreement currency must be ${c.proj.currency}`);
    const parties = [...new Set(Array.isArray(d.requiredParties) ? d.requiredParties : [])];
    const ps = await Promise.all(parties.map((id) => c.tx.get(c.col('participants').doc(String(id)))));
    ps.forEach((p) => { if (!p.exists || p.data().status !== 'active' || p.data().role === 'observer') throw bad('Required parties must be active, non-observer participants'); });
    const ref = d.agreementId ? c.col('agreements').doc(str(d.agreementId, 100)) : c.col('agreements').doc();
    const s = await c.tx.get(ref);
    if (d.agreementId) {
      if (!s.exists) throw missing();
      if (s.data().pendingVersionId) throw new HttpsError('failed-precondition', 'A version is awaiting acceptance; resolve it before editing the draft');
      if (s.data().revision !== d.expectedRevision) throw new HttpsError('aborted', 'The draft was changed by someone else. Reload to review their changes.');
    }
    const draft = { title, content, requiredParties: parties };
    return {
      apply: () => s.exists ? c.tx.update(ref, { draft, revision: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp(), updatedBy: c.u.uid })
        : c.tx.set(ref, { title, draft, revision: 1, status: 'draft', versionCount: 0, effectiveVersionId: null, pendingVersionId: null, acceptedBy: [], createdBy: c.u.uid, createdAt: FieldValue.serverTimestamp() }),
      audit: { type: 'agreement.draft_saved', recordId: ref.id }, result: { ok: true, id: ref.id, revision: (s.data()?.revision || 0) + 1 }
    };
  });
});

export const finalizeAgreementVersion = onCall(async (req) => {
  const d = req.data || {};
  return mutate(req, { pid: d.projectId }, async (c) => {
    const aRef = c.col('agreements').doc(str(d.agreementId, 100, true, 'agreementId'));
    const as = await c.tx.get(aRef);
    if (!as.exists) throw missing();
    const a = as.data();
    if (a.pendingVersionId) throw new HttpsError('failed-precondition', 'A version is already awaiting acceptance');
    if (!a.draft.requiredParties.length) throw bad('Select at least one required party');
    const prevId = a.effectiveVersionId || a.lastVersionId || null;
    const prev = prevId ? await c.tx.get(c.col('agreementVersions').doc(prevId)) : null;
    const v = { projectId: c.pid, agreementId: aRef.id, versionNumber: (a.versionCount || 0) + 1, title: a.draft.title, content: a.draft.content,
      requiredParties: [...a.draft.requiredParties].sort(), previousVersionId: prevId, previousHash: prev?.data()?.hash || null, createdBy: c.u.uid, finalizedAt: new Date().toISOString() };
    const hash = hashOf(v);
    const vRef = c.col('agreementVersions').doc();
    return {
      apply: () => {
        c.tx.set(vRef, { ...v, hash, hashAlgorithm: 'SHA-256', createdAt: FieldValue.serverTimestamp() });
        c.tx.update(aRef, { pendingVersionId: vRef.id, lastVersionId: vRef.id, versionCount: v.versionNumber, status: 'pending_acceptance', acceptedBy: [], title: v.title });
      },
      audit: { type: 'agreement.version_finalized', recordId: vRef.id, data: { versionNumber: v.versionNumber, hash } },
      result: { ok: true, versionId: vRef.id, hash }
    };
  });
});

export const respondAgreement = onCall(async (req) => {
  const d = req.data || {};
  return mutate(req, { pid: d.projectId }, async (c) => {
    const decision = String(d.decision);
    if (!['accept', 'reject', 'cancel'].includes(decision)) throw bad('decision must be accept, reject or cancel');
    const aRef = c.col('agreements').doc(str(d.agreementId, 100, true, 'agreementId'));
    const vRef = c.col('agreementVersions').doc(str(d.versionId, 100, true, 'versionId'));
    const [as, vs] = await Promise.all([c.tx.get(aRef), c.tx.get(vRef)]);
    if (!as.exists || !vs.exists) throw missing();
    const a = as.data(), v = vs.data();
    if (a.pendingVersionId !== vRef.id) throw new HttpsError('failed-precondition', 'This version is not awaiting acceptance');
    if (hashOf(v) !== v.hash) throw new HttpsError('data-loss', 'Integrity check failed: stored version does not match its hash');
    if (decision === 'cancel') {
      if (v.createdBy !== c.u.uid) throw denied('Only the author can cancel a pending version');
      return { apply: () => c.tx.update(aRef, { pendingVersionId: null, acceptedBy: [], status: a.effectiveVersionId ? 'effective' : 'cancelled' }), audit: { type: 'agreement.version_cancelled', recordId: vRef.id } };
    }
    if (!v.requiredParties.includes(c.u.uid)) throw denied('You are not a required party to this agreement');
    if (decision === 'accept' && d.expectedHash !== v.hash) throw bad('The version you reviewed does not match the stored version');
    const accRef = c.col('acceptances').doc(`${vRef.id}_${c.u.uid}`);
    const others = v.requiredParties.filter((x) => x !== c.u.uid);
    const accs = await Promise.all([accRef, ...others.map((x) => c.col('acceptances').doc(`${vRef.id}_${x}`))].map((r) => c.tx.get(r)));
    if (accs[0].exists) throw new HttpsError('already-exists', 'You have already responded to this version');
    const allOthers = accs.slice(1).every((s) => s.exists && s.data().decision === 'accept');
    const raw = req.rawRequest;
    const acc = { agreementId: aRef.id, versionId: vRef.id, versionNumber: v.versionNumber, uid: c.u.uid, name: c.me.displayName || c.u.name, decision: decision === 'accept' ? 'accept' : 'reject',
      versionHash: v.hash, method: 'authenticated_account_action', emailVerified: true, ip: raw?.ip || null, userAgent: String(raw?.headers?.['user-agent'] || '').slice(0, 300), at: FieldValue.serverTimestamp() };
    const effective = decision === 'accept' && allOthers;
    return {
      apply: () => {
        c.tx.set(accRef, acc);
        if (decision === 'reject') c.tx.update(aRef, { status: a.effectiveVersionId ? 'effective' : 'rejected', pendingVersionId: null, acceptedBy: [], rejectedVersionIds: FieldValue.arrayUnion(vRef.id) });
        else if (effective) c.tx.update(aRef, { status: 'effective', effectiveVersionId: vRef.id, pendingVersionId: null, acceptedBy: FieldValue.arrayUnion(c.u.uid), supersededVersionIds: a.effectiveVersionId ? FieldValue.arrayUnion(a.effectiveVersionId) : a.supersededVersionIds || [] });
        else c.tx.update(aRef, { acceptedBy: FieldValue.arrayUnion(c.u.uid) });
      },
      audit: { type: `agreement.${decision === 'accept' ? 'accepted' : 'rejected'}`, recordId: vRef.id, data: { hash: v.hash, effective } },
      result: { ok: true, effective }
    };
  });
});

export const verifyAgreement = onCall(async (req) => {
  const d = req.data || {};
  await requireMember(req, d.projectId);
  const s = await db.doc(`projects/${d.projectId}/agreementVersions/${str(d.versionId, 100, true, 'versionId')}`).get();
  if (!s.exists) throw missing();
  const computed = hashOf(s.data());
  return { ok: computed === s.data().hash, storedHash: s.data().hash, computedHash: computed };
});
