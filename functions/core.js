// Trusted backend (runs on Render). Every state-changing operation enters through `execute`: auth + project membership + role checks,
// server-side validation, idempotency (opId), and a hash-chained audit event written in the SAME transaction.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from './errors.js';
import * as r2 from './r2.js';

initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
export const db = getFirestore(); db.settings({ ignoreUndefinedProperties: true });

const sha = s => createHash('sha256').update(s).digest('hex');
const canon = v => Array.isArray(v) ? `[${v.map(canon)}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k]))}}` : JSON.stringify(v ?? null);
const bad = (m, c = 'invalid-argument') => { throw new HttpError(c, m); };
const S = (v, max, min = 1) => { if (typeof v !== 'string' || v.trim().length < min || v.length > max) bad('Invalid text field'); return v.trim(); };
const OS = (v, max) => (v == null || v === '') ? undefined : S(v, max);
const I = (v, min, max) => { if (!Number.isInteger(v) || v < min || v > max) bad('Invalid number'); return v; };
const D = v => { if (!/^\d{4}-\d\d-\d\d$/.test(v || '') || isNaN(Date.parse(v))) bad('Invalid date'); return v; };
const OD = v => v ? D(v) : undefined;
const pick = (o, ks) => Object.fromEntries(ks.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
const PRINCIPAL = ['owner', 'contractor', 'client', 'engineer'], WRITERS = [...PRINCIPAL, 'admin'], ROLES = [...WRITERS, 'observer'];
const need = (c, r) => { if (!c.me || !r.includes(c.me.role)) bad('Your role cannot do this', 'permission-denied'); };
const col = (x, n) => x.c.pr.collection(n);
const FID = /^[A-Za-z0-9_-]{8,64}$/;
const files = async (x, ids) => {
  ids = Array.isArray(ids) ? ids.slice(0, 10).map(String) : [];
  for (const i of ids) if (!FID.test(i) || !(await x.tx.get(col(x, 'files').doc(i))).exists) bad('Unknown attachment');
  return ids;
};

// ---- audit: hash chain, written in the caller's transaction ----
function audit(c, uid, type, target, data, now) {
  const id = db.collection('_').doc().id;
  const e = { id, actorUid: uid, type, targetId: target ?? null, data: JSON.parse(JSON.stringify(data ?? {})), previousHash: c.head ?? null, occurredAtMs: now.toMillis() };
  e.hash = sha(canon(e)); e.occurredAt = now; c.head = e.hash; c.events.push(e);
}
async function load(tx, pid, uid, open) {
  if (!pid || !FID.test(pid)) bad('Missing project');
  const pr = db.doc(`projects/${pid}`);
  const [ps, pp] = await Promise.all([tx.get(pr), tx.get(pr.collection('participants'))]);
  if (!ps.exists) bad('Project not found', 'not-found');
  const parts = pp.docs.map(d => ({ uid: d.id, ...d.data() }));
  const me = parts.find(q => q.uid === uid && q.status === 'active');
  if (!me && !open) bad('Not a project participant', 'permission-denied');
  return { pr, proj: ps.data(), parts, me, patch: {}, events: [], head: ps.data().auditHead ?? null };
}

// ---- agreement helpers ----
const AF = ['title', 'scope', 'work', 'materials', 'paymentTerms', 'deposit', 'deadlines', 'completion', 'inspection', 'variation', 'delay', 'disputeProcedure', 'termination', 'other'];
const cleanContent = (c = {}, cur, parts) => ({
  ...Object.fromEntries(AF.map(k => [k, k === 'title' ? S(c[k], 200) : (OS(c[k], 5000) ?? '')])),
  priceMinor: I(c.priceMinor, 0, 1e13), currency: cur,
  clauses: (Array.isArray(c.clauses) ? c.clauses : []).slice(0, 30).map(s => S(s, 2000)),
  parties: parts.filter(q => q.status === 'active').map(q => ({ uid: q.uid, name: q.name ?? '', role: q.role })),
  amendments: []
});
const vmeta = d => ({ projectId: d.projectId, agreementId: d.agreementId, versionNumber: d.versionNumber, parentVersionId: d.parentVersionId ?? null,
  createdBy: d.createdBy, requiredUids: d.requiredUids, ...(d.amendmentId ? { amendmentId: d.amendmentId } : {}) });
const vhash = d => sha(canon({ meta: vmeta(d), content: d.content }));

// ---- money helpers (integers only) ----
const milli = q => { if (!/^\d{1,7}(\.\d{1,3})?$/.test(String(q))) bad('Invalid quantity'); const [a, b = ''] = String(q).split('.'); const m = Number(a) * 1000 + Number(b.padEnd(3, '0')); if (m <= 0) bad('Invalid quantity'); return m; };
const sum = (l, s) => l.filter(q => s.includes(q.status)).reduce((a, q) => a + q.amountMinor, 0);
const totals = (l, total) => { const ack = sum(l, ['acknowledged']); return { reportedMinor: sum(l, ['reported', 'acknowledged', 'disputed']), acknowledgedMinor: ack, disputedMinor: sum(l, ['disputed']), outstandingMinor: Math.max(0, total - ack) }; };
const PAYABLE = ['submitted', 'received', 'under_review', 'accepted', 'part_paid', 'paid'];
const invStatus = (st, total, ack) => !PAYABLE.includes(st) ? st : ack >= total ? 'paid' : ack > 0 ? 'part_paid' : st === 'paid' || st === 'part_paid' ? 'accepted' : st;

const RESP = { progress: ['progressReports', 'reviewStatus', { acknowledge: 'acknowledged', reject: 'rejected', dispute: 'disputed' }],
  expense: ['expenses', 'reviewStatus', { acknowledge: 'acknowledged', approve: 'approved', dispute: 'disputed' }],
  invoice: ['invoices', 'status', { receive: 'received', review: 'under_review', accept: 'accepted', reject: 'rejected', dispute: 'disputed' }],
  payment: ['payments', 'status', { acknowledge: 'acknowledged', dispute: 'disputed' }] };
const PF = ['completed', 'inProgress', 'remaining', 'delays', 'problems', 'materialsUsed', 'nextSteps'];
const FT = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

const H = {
  noop: { async run() { return {}; } },

  createProject: { noProject: true, async run(x) {
    const cur = S(x.p.currency, 3, 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(cur)) bad('Invalid currency');
    const u = await x.tx.get(db.doc(`users/${x.uid}`));
    x.tx.set(x.c.pr, { title: S(x.p.title, 150), description: OS(x.p.description, 5000), category: OS(x.p.category, 60), location: OS(x.p.location, 200), currency: cur,
      startDate: OD(x.p.startDate), targetEndDate: OD(x.p.targetEndDate), status: 'draft', ownerUid: x.uid, createdAt: x.now });
    x.tx.set(x.c.pr.collection('participants').doc(x.uid), { uid: x.uid, name: u.data()?.displayName || x.email, role: 'owner', status: 'active', joinedAt: x.now });
    x.log('project.created', x.c.pr.id, {}); return { id: x.c.pr.id };
  } },

  // ---------- invitations ----------
  invite: { async run(x) {
    need(x.c, ['owner', 'admin']);
    const email = S(x.p.email, 200).toLowerCase(); if (!/^\S+@\S+\.\S+$/.test(email)) bad('Invalid email');
    if (!ROLES.includes(x.p.role) || x.p.role === 'owner') bad('Invalid role');
    const id = randomUUID();
    x.tx.set(col(x, 'invitations').doc(id), { email, role: x.p.role, status: 'pending', invitedBy: x.uid, createdAt: x.now, expiresAt: Timestamp.fromMillis(x.now.toMillis() + 12096e5) });
    x.log('invitation.created', id, { email, role: x.p.role }); return { id };
  } },
  respondInvite: { open: true, async run(x) {
    const r = col(x, 'invitations').doc(S(x.p.invId, 64));
    const [i, u] = await Promise.all([x.tx.get(r), x.tx.get(db.doc(`users/${x.uid}`))]);
    if (!i.exists || i.data().status !== 'pending' || i.data().email !== String(x.email).toLowerCase()) bad('Invitation not available', 'failed-precondition');
    if (i.data().expiresAt.toMillis() < Date.now()) { x.tx.update(r, { status: 'expired' }); return { expired: true }; }
    if (x.c.parts.some(q => q.uid === x.uid)) bad('Already a participant', 'already-exists');
    if (!x.p.accept) { x.tx.update(r, { status: 'declined', respondedAt: x.now }); x.log('invitation.declined', r.id, {}); return {}; }
    x.tx.set(col(x, 'participants').doc(x.uid), { uid: x.uid, name: u.data()?.displayName || x.email, role: i.data().role, status: 'active', invitedBy: i.data().invitedBy, joinedAt: x.now });
    x.tx.update(r, { status: 'accepted', respondedAt: x.now, acceptedBy: x.uid });
    x.log('invitation.accepted', r.id, { role: i.data().role }); x.tell('An invitation was accepted'); return {};
  } },

  // ---------- agreements ----------
  version: { async run(x) {
    need(x.c, ['owner', 'admin']);
    const ar = col(x, 'agreements').doc('main');
    const [a, pend] = await Promise.all([x.tx.get(ar), x.tx.get(col(x, 'agreementVersions').where('status', '==', 'pending_acceptance'))]);
    const required = x.c.parts.filter(q => q.status === 'active' && PRINCIPAL.includes(q.role)).map(q => q.uid).sort();
    if (required.length < 2) bad('Two principal participants must join before an agreement can be sent for acceptance', 'failed-precondition');
    const n = (a.data()?.latestVersion ?? 0) + 1, id = 'v' + n, content = cleanContent(x.p.content, x.c.proj.currency, x.c.parts);
    const meta = { projectId: x.pid, agreementId: 'main', versionNumber: n, parentVersionId: a.data()?.effectiveVersionId ?? null, createdBy: x.uid, requiredUids: required };
    pend.docs.forEach(d => x.tx.update(d.ref, { status: 'superseded' }));
    x.tx.set(col(x, 'agreementVersions').doc(id), { ...meta, content, hash: sha(canon({ meta, content })), status: 'pending_acceptance', createdAt: x.now });
    x.tx.set(ar, { title: content.title, latestVersion: n }, { merge: true });
    x.log('agreement.version_created', id, { versionNumber: n, hash: sha(canon({ meta, content })) }); x.tell(`Agreement v${n} awaits your acceptance`); return { id };
  } },
  acceptVersion: { async run(x) {
    const vr = col(x, 'agreementVersions').doc(S(x.p.versionId, 20)), ar = col(x, 'agreements').doc('main');
    const [v, acc, a] = await Promise.all([x.tx.get(vr), x.tx.get(col(x, 'acceptances').where('versionId', '==', vr.id)), x.tx.get(ar)]);
    const d = v.data();
    if (!v.exists || d.status !== 'pending_acceptance') bad('Version is not awaiting acceptance', 'failed-precondition');
    if (!d.requiredUids.includes(x.uid)) bad('You are not a required signatory', 'permission-denied');
    if (vhash(d) !== d.hash) bad('Integrity check failed: stored agreement does not match its hash', 'data-loss');
    if (acc.docs.some(q => q.data().uid === x.uid)) bad('You already accepted this version', 'already-exists');
    const prevId = a.data()?.effectiveVersionId;
    const prev = prevId && prevId !== vr.id ? await x.tx.get(col(x, 'agreementVersions').doc(prevId)) : null;
    if (!x.p.accept) { x.tx.update(vr, { status: 'rejected', rejectedBy: x.uid }); x.log('agreement.rejected', vr.id, {}); x.tell('An agreement version was rejected'); return {}; }
    x.tx.set(col(x, 'acceptances').doc(`${vr.id}_${x.uid}`), { versionId: vr.id, uid: x.uid, role: x.c.me.role, hash: d.hash, method: 'authenticated_acceptance', ip: x.ip ?? null, acceptedAt: x.now });
    x.log('agreement.accepted', vr.id, { hash: d.hash });
    if (acc.size + 1 >= d.requiredUids.length) {
      x.tx.update(vr, { status: 'effective', effectiveAt: x.now });
      if (prev) x.tx.update(prev.ref, { status: 'superseded' });
      x.tx.set(ar, { effectiveVersionId: vr.id }, { merge: true });
      if (x.c.proj.status === 'draft') x.c.patch.status = 'active';
      x.log('agreement.effective', vr.id, {}); x.tell('The agreement is now effective');
    } else x.tell('A party accepted the agreement');
    return {};
  } },
  amend: { async run(x) {
    need(x.c, PRINCIPAL);
    const a = await x.tx.get(col(x, 'agreements').doc('main')), base = a.data()?.effectiveVersionId;
    if (!base) bad('There is no effective agreement to amend', 'failed-precondition');
    const [bv, f] = [await x.tx.get(col(x, 'agreementVersions').doc(base)), await files(x, x.p.fileIds)];
    x.tx.set(col(x, 'amendments').doc(x.opId), { title: S(x.p.title, 200), description: S(x.p.description, 5000), reason: S(x.p.reason, 3000),
      priceDeltaMinor: I(x.p.priceDeltaMinor ?? 0, -1e13, 1e13), daysDelta: I(x.p.daysDelta ?? 0, -3650, 3650), fileIds: f,
      status: 'submitted', baseVersionId: base, requiredUids: bv.data().requiredUids, acceptedBy: [x.uid], proposedBy: x.uid, createdAt: x.now });
    x.log('amendment.proposed', x.opId, {}); x.tell('A new amendment was proposed'); return { id: x.opId };
  } },
  amendRespond: { async run(x) {
    const ar = col(x, 'amendments').doc(S(x.p.id, 64)), ag = col(x, 'agreements').doc('main');
    const [m, a, pend] = await Promise.all([x.tx.get(ar), x.tx.get(ag), x.tx.get(col(x, 'agreementVersions').where('status', '==', 'pending_acceptance'))]);
    const d = m.data(); if (!m.exists || d.status !== 'submitted') bad('Amendment is not open', 'failed-precondition');
    const act = x.p.action;
    if (act === 'withdraw') { if (d.proposedBy !== x.uid) bad('Only the proposer can withdraw', 'permission-denied'); x.tx.update(ar, { status: 'withdrawn' }); x.log('amendment.withdrawn', ar.id, {}); return {}; }
    if (!d.requiredUids.includes(x.uid) || d.acceptedBy.includes(x.uid)) bad('Not allowed', 'permission-denied');
    if (act === 'reject') { x.tx.update(ar, { status: 'rejected', rejectedBy: x.uid, rejectionNote: OS(x.p.note, 2000) }); x.log('amendment.rejected', ar.id, {}); x.tell('An amendment was rejected'); return {}; }
    const by = [...d.acceptedBy, x.uid];
    if (by.length < d.requiredUids.length) { x.tx.update(ar, { acceptedBy: by }); x.log('amendment.accepted_by_party', ar.id, {}); x.tell('A party accepted an amendment'); return {}; }
    if (a.data().effectiveVersionId !== d.baseVersionId) bad('The agreement changed after this amendment was proposed', 'failed-precondition');
    const bv = await x.tx.get(col(x, 'agreementVersions').doc(d.baseVersionId)), base = bv.data().content;
    const price = base.priceMinor + d.priceDeltaMinor; if (price < 0) bad('Resulting price would be negative');
    const n = a.data().latestVersion + 1, id = 'v' + n;
    const content = { ...base, priceMinor: price, amendments: [...base.amendments, { id: ar.id, ...pick(d, ['title', 'description', 'reason', 'priceDeltaMinor', 'daysDelta']) }] };
    const meta = { projectId: x.pid, agreementId: 'main', versionNumber: n, parentVersionId: d.baseVersionId, createdBy: x.uid, requiredUids: d.requiredUids, amendmentId: ar.id };
    const hash = sha(canon({ meta, content }));
    pend.docs.forEach(q => x.tx.update(q.ref, { status: 'superseded' }));
    x.tx.update(bv.ref, { status: 'superseded' });
    x.tx.set(col(x, 'agreementVersions').doc(id), { ...meta, content, hash, status: 'effective', effectiveAt: x.now, createdAt: x.now });
    d.requiredUids.forEach(u => x.tx.set(col(x, 'acceptances').doc(`${id}_${u}`), { versionId: id, uid: u, hash, method: 'amendment_acceptance', amendmentId: ar.id, acceptedAt: x.now }));
    x.tx.set(ag, { latestVersion: n, effectiveVersionId: id }, { merge: true });
    x.tx.update(ar, { status: 'accepted', acceptedBy: by, resultingVersionId: id });
    x.log('amendment.accepted', ar.id, { versionId: id, hash }); x.tell('Amendment accepted: new agreement version is effective'); return { versionId: id };
  } },

  // ---------- milestones ----------
  milestone: { async run(x) {
    need(x.c, ['owner', 'admin']);
    x.tx.set(col(x, 'milestones').doc(x.opId), { title: S(x.p.title, 200), description: OS(x.p.description, 3000), criteria: OS(x.p.criteria, 3000), dueDate: OD(x.p.dueDate),
      amountMinor: x.p.amountMinor == null ? 0 : I(x.p.amountMinor, 0, 1e13), status: 'not_started', history: [], createdBy: x.uid, createdAt: x.now });
    x.log('milestone.created', x.opId, {}); return { id: x.opId };
  } },
  msUpdate: { async run(x) {
    need(x.c, WRITERS);
    const r = col(x, 'milestones').doc(S(x.p.id, 64)), d = await x.tx.get(r), m = d.data(), a = x.p.action, f = await files(x, x.p.fileIds);
    if (!d.exists) bad('Not found', 'not-found');
    const resp = { acknowledge: null, more_info: null, approve: 'approved', reject: 'rejected', dispute: 'disputed' };
    let st = null;
    if (a === 'start' && ['not_started', 'rejected'].includes(m.status)) st = 'in_progress';
    else if (a === 'submit' && ['in_progress', 'not_started', 'rejected'].includes(m.status)) st = 'submitted';
    else if (a === 'complete' && m.status === 'approved') { need(x.c, ['owner', 'admin']); st = 'completed'; }
    else if (a in resp && m.status === 'submitted') { if (m.submittedBy === x.uid) bad('You cannot review your own submission', 'permission-denied'); st = resp[a] ?? m.status; }
    else bad('Action not allowed in the current status', 'failed-precondition');
    x.tx.update(r, { status: st, ...(a === 'submit' ? { submittedBy: x.uid, submittedAt: x.now, evidenceFileIds: f } : {}),
      history: FieldValue.arrayUnion({ action: a, by: x.uid, note: OS(x.p.note, 3000) ?? null, at: x.now.toMillis() }) });
    x.log('milestone.' + a, r.id, { status: st }); x.tell('Milestone update: ' + a); return {};
  } },

  // ---------- project activity ----------
  progress: { async run(x) {
    need(x.c, WRITERS); const f = await files(x, x.p.fileIds);
    const body = Object.fromEntries(PF.map(k => [k, OS(x.p[k], 3000)]).filter(([, v]) => v));
    if (!Object.keys(body).length) bad('Report is empty');
    x.tx.set(col(x, 'progressReports').doc(x.opId), { ...body, milestoneId: OS(x.p.milestoneId, 64), fileIds: f, authorUid: x.uid, reviewStatus: 'submitted', createdAt: x.now });
    x.log('progress.submitted', x.opId, {}); x.tell('New progress report'); return { id: x.opId };
  } },
  expense: { async run(x) {
    need(x.c, WRITERS); const f = await files(x, x.p.fileIds);
    x.tx.set(col(x, 'expenses').doc(x.opId), { description: S(x.p.description, 500), category: S(x.p.category, 60), amountMinor: I(x.p.amountMinor, 0, 1e13), currency: x.c.proj.currency,
      purchaseDate: D(x.p.purchaseDate), supplier: OS(x.p.supplier, 200), notes: OS(x.p.notes, 2000), milestoneId: OS(x.p.milestoneId, 64), fileIds: f, authorUid: x.uid, reviewStatus: 'submitted', createdAt: x.now });
    x.log('expense.submitted', x.opId, { amountMinor: x.p.amountMinor }); x.tell('New expense submitted'); return { id: x.opId };
  } },
  invoice: { async run(x) {
    need(x.c, ['owner', 'contractor', 'admin']);
    const num = S(x.p.number, 40); if (!/^[\w.-]+$/.test(num)) bad('Invoice number may use letters, digits, . _ -');
    const r = col(x, 'invoices').doc('inv-' + num), cr = x.p.corrects ? col(x, 'invoices').doc(S(x.p.corrects, 64)) : null;
    const [ex, orig, f] = [await x.tx.get(r), cr ? await x.tx.get(cr) : null, await files(x, x.p.fileIds)];
    if (ex.exists) bad('Invoice number already used', 'already-exists');
    if (cr && !orig.exists) bad('Original invoice not found', 'not-found');
    if (x.p.recipientUid && !x.c.parts.some(q => q.uid === x.p.recipientUid && q.status === 'active' && q.uid !== x.uid)) bad('Recipient must be another active participant');
    const raw = Array.isArray(x.p.items) ? x.p.items : []; if (!raw.length || raw.length > 100) bad('1–100 line items required');
    const items = raw.map(i => { const qtyMilli = milli(i.qty), unitMinor = I(i.unitMinor, 0, 1e11);
      return { description: S(i.description, 300), qtyMilli, unitMinor, lineMinor: Number((BigInt(qtyMilli) * BigInt(unitMinor) + 500n) / 1000n) }; });
    const subtotalMinor = items.reduce((a, i) => a + i.lineMinor, 0), taxMinor = x.p.taxMinor == null ? 0 : I(x.p.taxMinor, 0, 1e13), totalMinor = subtotalMinor + taxMinor;
    if (!Number.isSafeInteger(totalMinor)) bad('Total too large');
    const issue = D(x.p.issueDate), due = OD(x.p.dueDate); if (due && due < issue) bad('Due date is before issue date');
    x.tx.set(r, { number: num, issuerUid: x.uid, recipientUid: x.p.recipientUid ?? null, issueDate: issue, dueDate: due, description: OS(x.p.description, 2000), paymentInstructions: OS(x.p.paymentInstructions, 1000),
      items, subtotalMinor, taxMinor, totalMinor, currency: x.c.proj.currency, fileIds: f, corrects: cr?.id ?? null, status: 'submitted', reportedMinor: 0, acknowledgedMinor: 0, disputedMinor: 0, outstandingMinor: totalMinor, createdAt: x.now });
    if (cr) x.tx.update(cr, { status: 'superseded', supersededBy: r.id });
    x.log('invoice.issued', r.id, { totalMinor, corrects: cr?.id ?? null }); x.tell(`Invoice ${num} submitted`); return { id: r.id, totalMinor };
  } },
  payment: { async run(x) {
    need(x.c, WRITERS);
    const amt = I(x.p.amountMinor, 1, 1e13); if (x.p.currency && x.p.currency !== x.c.proj.currency) bad('Currency must match the project');
    const ref = OS(x.p.reference, 100), f = await files(x, x.p.fileIds);
    if (ref && !(await x.tx.get(col(x, 'payments').where('reference', '==', ref))).empty) bad('Duplicate transaction reference', 'already-exists');
    let inv = null, pays = null;
    if (x.p.invoiceId) { inv = await x.tx.get(col(x, 'invoices').doc(S(x.p.invoiceId, 64))); if (!inv.exists) bad('Invoice not found', 'not-found');
      if (!PAYABLE.includes(inv.data().status)) bad('Invoice cannot receive payments in its current status', 'failed-precondition');
      pays = (await x.tx.get(col(x, 'payments').where('invoiceId', '==', inv.id))).docs.map(q => q.data());
      if (totals(pays, 0).reportedMinor + amt > inv.data().totalMinor) bad('Payment exceeds the invoice balance'); }
    const rec = { reportedBy: x.uid, recipientUid: inv?.data().issuerUid ?? null, amountMinor: amt, currency: x.c.proj.currency, paymentDate: D(x.p.paymentDate), method: OS(x.p.method, 60),
      reference: ref, invoiceId: inv?.id ?? null, notes: OS(x.p.notes, 2000), fileIds: f, status: 'reported', createdAt: x.now };
    x.tx.set(col(x, 'payments').doc(x.opId), rec);
    if (inv) x.tx.update(inv.ref, totals([...pays, rec], inv.data().totalMinor));
    x.log('payment.reported', x.opId, { amountMinor: amt, invoiceId: rec.invoiceId }); x.tell('A payment was reported'); return { id: x.opId };
  } },
  respond: { async run(x) {
    need(x.c, WRITERS);
    const m = RESP[x.p.kind]; if (!m) bad('Unknown record type'); const st = m[2][x.p.action]; if (!st) bad('Unknown action');
    const r = col(x, m[0]).doc(S(x.p.id, 64)), d = await x.tx.get(r); if (!d.exists) bad('Not found', 'not-found');
    const o = d.data(); if ((o.authorUid ?? o.issuerUid ?? o.reportedBy) === x.uid) bad('You cannot respond to your own submission', 'permission-denied');
    let inv = null, pays = null;
    if (x.p.kind === 'payment' && o.invoiceId) { inv = await x.tx.get(col(x, 'invoices').doc(o.invoiceId));
      pays = (await x.tx.get(col(x, 'payments').where('invoiceId', '==', o.invoiceId))).docs.map(q => q.id === r.id ? { ...q.data(), status: st } : q.data()); }
    x.tx.set(col(x, 'responses').doc(x.opId), { kind: x.p.kind, targetId: r.id, action: x.p.action, note: OS(x.p.note, 3000), by: x.uid, createdAt: x.now });
    x.tx.update(r, { [m[1]]: st });
    if (inv) { const t = totals(pays, inv.data().totalMinor); x.tx.update(inv.ref, { ...t, status: invStatus(inv.data().status, inv.data().totalMinor, t.acknowledgedMinor) }); }
    x.log(`${x.p.kind}.${x.p.action}`, r.id, { status: st }); x.tell(`${x.p.kind} ${st}`); return {};
  } },
  dispute: { async run(x) {
    need(x.c, WRITERS); const f = await files(x, x.p.fileIds);
    x.tx.set(col(x, 'disputes').doc(x.opId), { ref: 'D-' + x.opId.slice(0, 8).toUpperCase(), openedBy: x.uid, subject: S(x.p.subject, 200), description: S(x.p.description, 5000), reason: OS(x.p.reason, 2000),
      amountMinor: x.p.amountMinor == null ? undefined : I(x.p.amountMinor, 0, 1e13), targetType: OS(x.p.targetType, 30) ?? 'event', targetId: OS(x.p.targetId, 64), fileIds: f, status: 'open', createdAt: x.now });
    x.log('dispute.opened', x.opId, {}); x.tell('A dispute was raised'); return { id: x.opId };
  } },
  disputeRespond: { async run(x) {
    need(x.c, WRITERS);
    const r = col(x, 'disputes').doc(S(x.p.id, 64)), d = await x.tx.get(r), f = await files(x, x.p.fileIds); if (!d.exists) bad('Not found', 'not-found');
    const a = x.p.action, st = { respond: 'under_discussion', resolve: 'resolved', unresolved: 'unresolved', withdraw: 'withdrawn' }[a]; if (!st) bad('Unknown action');
    if (['resolved', 'withdrawn'].includes(d.data().status)) bad('Dispute is closed', 'failed-precondition');
    if (a === 'withdraw' && d.data().openedBy !== x.uid) bad('Only the opener can withdraw', 'permission-denied');
    const note = a === 'respond' || a === 'resolve' ? S(x.p.note, 5000) : OS(x.p.note, 5000);
    x.tx.set(col(x, 'responses').doc(x.opId), { kind: 'dispute', targetId: r.id, action: a, note, fileIds: f, by: x.uid, createdAt: x.now });
    x.tx.update(r, { status: st, ...(a === 'resolve' ? { resolution: { description: note, outcome: OS(x.p.outcome, 2000), resolvedBy: x.uid, resolvedAt: x.now.toMillis() } } : {}) });
    x.log('dispute.' + a, r.id, { status: st }); x.tell('Dispute update: ' + st); return {};
  } },

  // ---------- lifecycle ----------
  completion: { async run(x) {
    need(x.c, PRINCIPAL);
    if (!['active', 'disputed'].includes(x.c.proj.status)) bad('Project is not active', 'failed-precondition');
    const acks = [...new Set([...(x.c.proj.completionAcks || []), x.uid])], req = x.c.parts.filter(q => q.status === 'active' && PRINCIPAL.includes(q.role)).map(q => q.uid);
    x.c.patch.completionAcks = acks; const done = req.every(u => acks.includes(u)); if (done) x.c.patch.status = 'completed';
    x.log('project.completion_ack', null, { complete: done }); x.tell(done ? 'Project completed' : 'A party confirmed completion'); return { complete: done };
  } },
  setStatus: { async run(x) {
    need(x.c, ['owner']); const to = x.p.status, from = x.c.proj.status;
    const ok = { on_hold: ['active'], active: ['on_hold'], cancelled: ['draft', 'active', 'on_hold'], archived: ['completed', 'cancelled'] };
    if (!ok[to]?.includes(from)) bad(`Cannot move from ${from} to ${to}`, 'failed-precondition');
    x.c.patch.status = to; if (to === 'archived') x.c.patch.archivedAt = x.now;
    x.log('project.status', null, { from, to }); x.tell('Project status: ' + to); return {};
  } },

  // ---------- files: bytes live in Cloudflare R2; Render signs URLs with keys the browser never sees ----------
  uploadTicket: { cache: false, async run(x) {
    need(x.c, WRITERS);
    if (!FT.includes(x.p.type)) bad('Allowed types: JPEG, PNG, WebP, PDF'); const size = I(x.p.size, 1, 15e6); if (!/^[a-f0-9]{64}$/.test(x.p.sha256 || '')) bad('Bad checksum');
    const fileId = randomUUID().replace(/-/g, ''), key = `projects/${x.pid}/${fileId}`;
    x.tx.set(col(x, 'pendingUploads').doc(fileId), { uid: x.uid, key, size, type: x.p.type, sha256: x.p.sha256, createdAt: x.now });
    return { fileId, url: await r2.putUrl(key, x.p.type, size), headers: { 'Content-Type': x.p.type } };
  } },
  fileRecord: {
    // Runs before the transaction: confirms the object really exists in R2 and matches size, type and SHA-256.
    async pre({ uid, pid, p }) {
      const id = String(p.fileId); if (!FID.test(id) || !FID.test(pid || '')) bad('Bad file id');
      const d = await db.doc(`projects/${pid}/pendingUploads/${id}`).get(); if (!d.exists || d.data().uid !== uid) return null;
      await r2.verify(d.data().key, d.data()); return { id, ...d.data() };
    },
    async run(x) {
      need(x.c, WRITERS); if (!x.pre) bad('Unknown or already recorded upload', 'failed-precondition');
      x.tx.set(col(x, 'files').doc(x.pre.id), { name: S(x.p.name, 200), objectKey: x.pre.key, contentType: x.pre.type, byteSize: x.pre.size, sha256: x.pre.sha256, uploadedBy: x.uid, uploadStatus: 'verified', createdAt: x.now });
      x.tx.delete(col(x, 'pendingUploads').doc(x.pre.id));
      x.log('file.uploaded', x.pre.id, { sha256: x.pre.sha256, byteSize: x.pre.size }); return { fileId: x.pre.id };
    } },
  downloadTicket: { cache: false, async run(x) {
    const f = await x.tx.get(col(x, 'files').doc(S(x.p.fileId, 64))); if (!f.exists || f.data().deletedAt) bad('File not found', 'not-found');
    return { url: await r2.getUrl(f.data().objectKey, f.data().name.replace(/[^\w. -]/g, '_')) };
  } },

  // ---------- export ----------
  exportProject: { cache: false, async run(x) {
    const get = async c => (await x.tx.get(col(x, c))).docs.map(d => ({ id: d.id, ...d.data() })), names = ['agreements', 'agreementVersions', 'acceptances', 'amendments', 'milestones', 'progressReports', 'expenses', 'invoices', 'payments', 'disputes', 'responses', 'files', 'auditEvents'];
    const out = {}; for (const n of names) out[n] = await get(n);
    out.agreementVersions.forEach(v => { v.hashVerified = vhash(v) === v.hash; });
    const ev = out.auditEvents.sort((a, b) => a.occurredAtMs - b.occurredAtMs); let prev = null, chainOk = true;
    for (const e of ev) { const { hash, occurredAt, ...core } = e; if (e.previousHash !== prev || sha(canon(core)) !== hash) chainOk = false; prev = hash; }
    x.log('export.created', null, {});
    const bundle = { generatedAt: new Date().toISOString(), project: { id: x.pid, ...x.c.proj }, participants: x.c.parts, ...out, auditChainVerified: chainOk,
      manifest: out.files.map(f => ({ id: f.id, name: f.name, sha256: f.sha256, byteSize: f.byteSize })),
      legend: 'Records carry their own review status: submitted = claimed by author only; acknowledged = receipt confirmed; approved = accepted by another party; disputed = contested. Not a court-certified document.' };
    return JSON.parse(JSON.stringify(bundle, function (k, v) { const o = this[k]; return o && typeof o.toDate === 'function' ? o.toDate().toISOString() : v; }));
  } }
};

const STATUS = { 'invalid-argument': 400, unauthenticated: 401, 'permission-denied': 403, 'not-found': 404, 'already-exists': 409, 'failed-precondition': 412, 'resource-exhausted': 429, unavailable: 503 };
export const statusOf = c => STATUS[c] ?? 500;

export async function execute({ uid, email, ip, body }) {
  const { opId, type, pid, payload } = body || {}; if (!/^[A-Za-z0-9]{16,64}$/.test(opId || '')) bad('Bad operation id');
  const h = H[type]; if (!h) bad('Unknown operation'); const p = payload && typeof payload === 'object' ? payload : {};
  const pre = h.pre ? await h.pre({ uid, pid, p }) : undefined, opRef = db.doc(`users/${uid}/ops/${opId}`);
  return db.runTransaction(async tx => {
    const prev = await tx.get(opRef); if (prev.exists) return prev.data().result ?? {};            // idempotent replay
    const c = h.noProject ? { pr: db.doc(`projects/${opId}`), proj: {}, parts: [], me: null, patch: {}, events: [], head: null } : await load(tx, pid, uid, h.open), now = Timestamp.now();
    const x = { tx, uid, pid: c.pr.id, p, c, now, opId, email, ip, pre, log: (t, id, d) => audit(c, uid, t, id, d, now),
      tell: t => c.parts.filter(q => q.status === 'active' && q.uid !== uid).forEach(q => {      // in-app notification + SMS outbox row, same transaction
        tx.set(db.collection(`users/${q.uid}/notifications`).doc(), { text: t, projectId: c.pr.id, read: false, createdAt: now });
        tx.set(db.collection('smsOutbox').doc(), { uid: q.uid, text: String(t).slice(0, 120), projectId: c.pr.id, status: 'queued', attempts: 0, nextAttemptAt: now.toMillis(), createdAt: now }); }) };
    const result = (await h.run(x)) ?? {};
    if (c.events.length) { c.events.forEach(e => tx.set(c.pr.collection('auditEvents').doc(e.id), e)); tx.set(c.pr, { ...c.patch, auditHead: c.head, updatedAt: now }, { merge: true }); }
    else if (Object.keys(c.patch).length) tx.set(c.pr, { ...c.patch, updatedAt: now }, { merge: true });
    tx.set(opRef, { type, pid: c.pr.id, at: now, ...(h.cache === false ? {} : { result }) });
    return result;
  });
}

export async function listInvites(email) {
  const s = await db.collectionGroup('invitations').where('email', '==', String(email).toLowerCase()).get(), out = [];
  for (const d of s.docs) { const i = d.data(); if (i.status !== 'pending' || i.expiresAt.toMillis() < Date.now()) continue;
    const pr = d.ref.parent.parent, p = await pr.get(); out.push({ pid: pr.id, id: d.id, role: i.role, title: p.data()?.title ?? '' }); }
  return out;
}
