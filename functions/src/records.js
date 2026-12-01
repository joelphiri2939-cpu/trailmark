import { onCall } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import crypto from 'node:crypto';
import { computeInvoice, invoiceStatusAfter, PureError } from './pure.js';
import { FieldValue, HttpsError, db, bad, denied, missing, str, int, day, oneOf, currency, mutate, checkFiles } from './lib.js';

export const UPLOAD_SECRET = defineSecret('UPLOAD_SECRET');
const inc = FieldValue.increment;
const CATS = ['raw_materials', 'transport', 'labour', 'equipment_hire', 'fuel', 'accommodation', 'other'];

const TYPES = {
  progress: { col: 'progressReports', status: 'submitted', label: 'Progress report',
    async validate(c, d) {
      const keys = ['workCompleted', 'inProgress', 'remaining', 'delays', 'problems', 'materials', 'nextSteps'];
      const doc = {}; for (const k of keys) doc[k] = str(d[k], 4000, false, k);
      if (!keys.some((k) => doc[k])) throw bad('The report is empty');
      doc.fileIds = await checkFiles(c, d.fileIds); return { doc };
    } },
  expense: { col: 'expenses', status: 'submitted', label: 'Expense',
    async validate(c, d) {
      const doc = { description: str(d.description, 500, true, 'description'), category: oneOf(d.category, CATS, 'category'),
        amount: int(d.amount, { min: 1 }), currency: currency(d.currency), purchaseDate: day(d.purchaseDate, 'purchaseDate'),
        supplier: str(d.supplier, 200), paidBy: str(d.paidBy, 200), milestoneId: str(d.milestoneId, 100), notes: str(d.notes, 2000) };
      if (doc.currency !== c.proj.currency) throw bad(`Expense currency must be ${c.proj.currency}`);
      doc.fileIds = await checkFiles(c, d.fileIds); return { doc };
    } },
  milestone: { col: 'milestones', status: 'not_started', label: 'Milestone',
    async validate(c, d) {
      const resp = str(d.responsibleUid, 100, true, 'responsibleUid');
      const rs = await c.tx.get(c.col('participants').doc(resp));
      if (!rs.exists || rs.data().status !== 'active') throw bad('Responsible party must be an active participant');
      return { doc: { title: str(d.title, 200, true, 'title'), description: str(d.description, 4000), expectedDate: day(d.expectedDate, 'expectedDate'),
        responsibleUid: resp, amount: int(d.amount, { req: false }), currency: c.proj.currency, criteria: str(d.criteria, 4000, true, 'criteria'), fileIds: await checkFiles(c, d.fileIds) } };
    } },
  amendment: { col: 'amendments', status: 'submitted', label: 'Amendment',
    async validate(c, d) {
      return { doc: { title: str(d.title, 200, true, 'title'), description: str(d.description, 4000, true, 'description'), reason: str(d.reason, 2000, true, 'reason'),
        changes: str(d.changes, 6000, true, 'changes'), financialImpact: int(d.financialImpact, { min: -1e13, req: false }, 'financialImpact'),
        scheduleImpactDays: int(d.scheduleImpactDays, { min: -3650, max: 3650, req: false }, 'scheduleImpactDays'), currency: c.proj.currency,
        acceptedBy: [], fileIds: await checkFiles(c, d.fileIds) } };
    } },
  invoice: { col: 'invoices', label: 'Invoice',
    async validate(c, d) {
      const number = str(d.number, 60, true, 'number');
      const rid = str(d.recipientUid, 100, true, 'recipientUid');
      if (rid === c.u.uid) throw bad('Recipient must be another participant');
      const [rs, ns] = await Promise.all([c.tx.get(c.col('participants').doc(rid)), c.tx.get(c.col('invoiceNumbers').doc(encodeURIComponent(number)))]);
      if (!rs.exists || rs.data().status !== 'active') throw bad('Recipient must be an active participant');
      if (ns.exists) throw bad('Invoice number already used in this project');
      let calc; const taxBps = int(d.taxBps, { max: 10000, req: false }, 'taxBps');
      try { calc = computeInvoice((d.lineItems || []).map((l) => ({ ...l, description: str(l.description, 300, true, 'line description') })), taxBps); } catch (e) { if (e instanceof PureError) throw bad(e.message); throw e; }
      const { lineItems, subtotal, tax } = calc;
      const cur = currency(d.currency); if (cur !== c.proj.currency) throw bad(`Invoice currency must be ${c.proj.currency}`);
      let corrects = null, corr = null;
      if (d.corrects) { corrects = str(d.corrects, 100); corr = await c.tx.get(c.col('invoices').doc(corrects)); if (!corr.exists) throw bad('Corrected invoice not found'); }
      const doc = { number, issuerUid: c.u.uid, recipientUid: rid, issueDate: day(d.issueDate, 'issueDate'), dueDate: day(d.dueDate, 'dueDate'),
        description: str(d.description, 2000), lineItems, subtotal, taxBps, tax, total: calc.total, currency: cur,
        paymentInstructions: str(d.paymentInstructions, 1000), corrects, reportedPaid: 0, acknowledgedPaid: 0, disputedAmount: 0, fileIds: await checkFiles(c, d.fileIds) };
      return { doc, status: d.submit ? 'submitted' : 'draft',
        apply: (ref) => { c.tx.set(c.col('invoiceNumbers').doc(encodeURIComponent(number)), { invoiceId: ref.id });
          if (corr) c.tx.update(corr.ref, { supersededBy: ref.id }); } };
    } },
  payment: { col: 'payments', status: 'reported', label: 'Payment report',
    async validate(c, d) {
      const invRef = c.col('invoices').doc(str(d.invoiceId, 100, true, 'invoiceId'));
      const ref = str(d.reference, 120);
      const [is, rs] = await Promise.all([c.tx.get(invRef), ref ? c.tx.get(c.col('paymentRefs').doc(encodeURIComponent(ref))) : null]);
      if (!is.exists) throw bad('Invoice not found');
      const inv = is.data();
      if (inv.recipientUid !== c.u.uid) throw denied('Only the invoice recipient can report a payment');
      if (!['submitted', 'received', 'under_review', 'accepted', 'partially_paid'].includes(inv.status)) throw bad(`Cannot report payment on a ${inv.status} invoice`);
      if (rs?.exists) throw bad('This transaction reference has already been recorded');
      const amount = int(d.amount, { min: 1 });
      if (currency(d.currency) !== inv.currency) throw bad('Payment currency must match the invoice');
      if (inv.reportedPaid + amount > inv.total) throw bad('Payment exceeds the outstanding invoice balance');
      return { doc: { invoiceId: invRef.id, recipientUid: inv.issuerUid, payerUid: c.u.uid, amount, currency: inv.currency, paymentDate: day(d.paymentDate, 'paymentDate'),
        method: str(d.method, 100, true, 'method'), reference: ref, notes: str(d.notes, 2000), fileIds: await checkFiles(c, d.fileIds) },
        apply: () => { c.tx.update(invRef, { reportedPaid: inc(amount) }); if (ref) c.tx.set(c.col('paymentRefs').doc(encodeURIComponent(ref)), { paymentId: 'pending' }); } };
    } },
  dispute: { col: 'disputes', status: 'awaiting_response', label: 'Dispute',
    async validate(c, d) {
      const n = (c.proj.disputeCount || 0) + 1;
      return { doc: { reference: `DSP-${String(n).padStart(4, '0')}`, relatedType: oneOf(d.relatedType, ['agreement', 'milestone', 'progress', 'expense', 'invoice', 'payment', 'event'], 'relatedType'),
        relatedId: str(d.relatedId, 100, true, 'relatedId'), description: str(d.description, 4000, true, 'description'), reason: str(d.reason, 2000, true, 'reason'),
        amount: int(d.amount, { req: false }), currency: c.proj.currency, resolvedBy: [], fileIds: await checkFiles(c, d.fileIds) },
        projUpdate: { disputeCount: n } };
    } }
};

export const createRecord = onCall(async (req) => {
  const { projectId, type, data } = req.data || {};
  const T = TYPES[type]; if (!T) throw bad('Unknown record type');
  return mutate(req, { pid: projectId }, async (c) => {
    const v = await T.validate(c, data || {});
    const ref = c.col(T.col).doc();
    const status = v.status || T.status;
    return {
      apply: () => {
        c.tx.set(ref, { ...v.doc, status, version: 1, createdBy: c.u.uid, createdByName: c.me.displayName || c.u.name, createdAt: FieldValue.serverTimestamp() });
        v.apply?.(ref);
      },
      audit: { type: `${type}.created`, recordId: ref.id, data: { status, amount: v.doc.amount ?? v.doc.total ?? null } },
      projUpdate: v.projUpdate, result: { ok: true, id: ref.id, status }
    };
  });
});

// who: other|creator|recipient|issuer|responsible|reviewer|party|any
const FLOW = {
  progress: { col: 'progressReports', acts: { acknowledge: { who: 'other', flag: true }, comment: { who: 'any', note: true } } },
  expense: { col: 'expenses', acts: {
    acknowledge: { from: ['submitted'], to: 'acknowledged', who: 'other' },
    approve: { from: ['submitted', 'acknowledged'], to: 'approved', who: 'other' },
    dispute: { from: ['submitted', 'acknowledged', 'approved'], to: 'disputed', who: 'other', note: true } } },
  milestone: { col: 'milestones', acts: {
    start: { from: ['not_started'], to: 'in_progress', who: 'responsible' },
    submit: { from: ['in_progress', 'rejected'], to: 'submitted_for_inspection', who: 'responsible' },
    acknowledge: { from: ['submitted_for_inspection'], who: 'reviewer', flag: true },
    approve: { from: ['submitted_for_inspection'], to: 'approved', who: 'reviewer' },
    reject: { from: ['submitted_for_inspection'], to: 'rejected', who: 'reviewer', note: true },
    request_info: { from: ['submitted_for_inspection'], who: 'reviewer', note: true, flag: true },
    dispute: { from: ['submitted_for_inspection', 'approved'], to: 'disputed', who: 'reviewer', note: true },
    complete: { from: ['approved'], to: 'completed', who: 'reviewer' } } },
  invoice: { col: 'invoices', acts: {
    submit: { from: ['draft'], to: 'submitted', who: 'issuer' },
    receive: { from: ['submitted'], to: 'received', who: 'recipient' },
    review: { from: ['submitted', 'received'], to: 'under_review', who: 'recipient' },
    accept: { from: ['submitted', 'received', 'under_review'], to: 'accepted', who: 'recipient' },
    reject: { from: ['submitted', 'received', 'under_review'], to: 'rejected', who: 'recipient', note: true },
    dispute: { from: ['submitted', 'received', 'under_review', 'accepted', 'partially_paid'], to: 'disputed', who: 'recipient', note: true } } },
  payment: { col: 'payments', acts: {
    acknowledge: { from: ['reported'], to: 'acknowledged', who: 'recipient' },
    dispute: { from: ['reported'], to: 'disputed', who: 'recipient', note: true },
    reverse: { from: ['reported', 'acknowledged', 'disputed'], to: 'reversed', who: 'party', note: true } } },
  dispute: { col: 'disputes', acts: {
    respond: { from: ['open', 'awaiting_response', 'under_discussion'], to: 'under_discussion', who: 'any', note: true },
    resolve: { from: ['open', 'awaiting_response', 'under_discussion'], who: 'any', note: true },
    unresolved: { from: ['open', 'awaiting_response', 'under_discussion'], to: 'unresolved', who: 'any', note: true },
    withdraw: { from: ['open', 'awaiting_response', 'under_discussion'], to: 'withdrawn', who: 'creator' } } },
  amendment: { col: 'amendments', acts: {
    review: { from: ['submitted'], to: 'under_review', who: 'other' },
    accept: { from: ['submitted', 'under_review'], who: 'other' },
    reject: { from: ['submitted', 'under_review'], to: 'rejected', who: 'other', note: true },
    withdraw: { from: ['submitted', 'under_review'], to: 'withdrawn', who: 'creator' } } }
};
function allowed(who, r, uid) {
  return { any: true, other: r.createdBy !== uid, creator: r.createdBy === uid, issuer: r.issuerUid === uid, recipient: r.recipientUid === uid,
    responsible: r.responsibleUid === uid, reviewer: r.responsibleUid !== uid, party: r.createdBy === uid || r.recipientUid === uid }[who];
}
const invoiceStatus = invoiceStatusAfter;

export const respondRecord = onCall(async (req) => {
  const { projectId, type, recordId, action, note, fileIds } = req.data || {};
  const F = FLOW[type], A = F?.acts[action]; if (!A) throw bad('Unknown action');
  return mutate(req, { pid: projectId }, async (c) => {
    const ref = c.col(F.col).doc(str(recordId, 100, true, 'recordId'));
    const s = await c.tx.get(ref); if (!s.exists) throw missing();
    const r = s.data();
    if (A.from && !A.from.includes(r.status)) throw new HttpsError('failed-precondition', `Cannot ${action}: record is ${r.status}`);
    if (!allowed(A.who, r, c.u.uid)) throw denied('You cannot perform this action on your own or another party\'s record');
    const text = str(note, 4000, !!A.note, 'note'), files = await checkFiles(c, fileIds);
    let to = A.to, upd = {}, extra;
    if (type === 'payment') {
      const is = await c.tx.get(c.col('invoices').doc(r.invoiceId)); const inv = is.data();
      extra = () => {
        if (action === 'acknowledge') { const ack = inv.acknowledgedPaid + r.amount; c.tx.update(is.ref, { acknowledgedPaid: inc(r.amount), status: ['disputed', 'rejected'].includes(inv.status) ? inv.status : invoiceStatus(inv, ack) }); }
        if (action === 'dispute') c.tx.update(is.ref, { disputedAmount: inc(r.amount) });
        if (action === 'reverse') {
          const ack = r.status === 'acknowledged' ? inv.acknowledgedPaid - r.amount : inv.acknowledgedPaid;
          c.tx.update(is.ref, { reportedPaid: inc(-r.amount), ...(r.status === 'acknowledged' ? { acknowledgedPaid: inc(-r.amount), status: invoiceStatus(inv, ack) } : {}), ...(r.status === 'disputed' ? { disputedAmount: inc(-r.amount) } : {}) });
        } };
    }
    if (type === 'dispute' && action === 'resolve') {
      const by = [...new Set([...(r.resolvedBy || []), c.u.uid])];
      upd = { resolvedBy: by, resolution: { description: text, proposedBy: c.u.uid } };
      if (by.includes(r.createdBy) && by.length > 1) { to = 'resolved'; upd.resolvedAtIso = new Date().toISOString(); }
    }
    if (type === 'amendment' && action === 'accept') {
      const need = (c.proj.principalUids || []).filter((u) => u !== r.createdBy);
      const by = [...new Set([...(r.acceptedBy || []), c.u.uid])];
      upd = { acceptedBy: by }; to = need.every((u) => by.includes(u)) ? 'accepted' : 'under_review';
    }
    if (A.flag) upd[type === 'progress' ? 'acknowledgedBy' : 'flags'] = FieldValue.arrayUnion(`${action}:${c.u.uid}`);
    const resp = ref.collection('responses').doc();
    return {
      apply: () => {
        c.tx.set(resp, { action, note: text, fileIds: files, by: c.u.uid, byName: c.me.displayName || c.u.name, fromStatus: r.status, toStatus: to || r.status, at: FieldValue.serverTimestamp() });
        c.tx.update(ref, { ...upd, ...(to ? { status: to } : {}), lastAction: action, updatedAt: FieldValue.serverTimestamp() });
        extra?.();
      },
      audit: { type: `${type}.${action}`, recordId: ref.id, data: { from: r.status, to: to || r.status } },
      result: { ok: true, status: to || r.status }
    };
  });
});

export const registerFile = onCall({ secrets: [UPLOAD_SECRET] }, async (req) => {
  const { payload, sig, recordType, recordId } = req.data || {};
  if (typeof payload !== 'string' || typeof sig !== 'string') throw bad('Missing upload receipt');
  const want = crypto.createHmac('sha256', UPLOAD_SECRET.value()).update(payload).digest('hex');
  const a = Buffer.from(sig), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw denied('Invalid upload receipt');
  const p = JSON.parse(payload);
  if (Math.abs(Date.now() - p.ts) > 3600e3) throw bad('Upload receipt expired');
  return mutate({ ...req, data: { ...req.data, opId: req.data.opId || `file_${p.fileId}` } }, { pid: p.projectId }, async (c) => {
    if (p.uid !== c.u.uid) throw denied('Receipt belongs to another user');
    const ref = c.col('files').doc(p.fileId);
    const s = await c.tx.get(ref);
    return {
      apply: () => { if (!s.exists) c.tx.set(ref, { fileId: p.fileId, objectKey: p.key, originalName: p.name, mime: p.mime, size: p.size, sha256: p.sha256, status: 'uploaded',
        uploadedBy: c.u.uid, recordType: str(recordType, 40), recordId: str(recordId, 100), createdAt: FieldValue.serverTimestamp() }); },
      audit: { type: 'file.uploaded', recordId: p.fileId, data: { name: p.name, size: p.size, sha256: p.sha256 } },
      result: { ok: true, fileId: p.fileId }
    };
  });
});
