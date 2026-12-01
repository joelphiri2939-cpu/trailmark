import { onCall } from 'firebase-functions/v2/https';
import { FieldValue, db, str, sha256, canon, plain, mutate, requireMember, verifyChain } from './lib.js';

const COLS = ['participants', 'agreements', 'agreementVersions', 'acceptances', 'amendments', 'milestones', 'progressReports', 'expenses', 'invoices', 'payments', 'disputes', 'files', 'auditEvents'];
const SUB = ['amendments', 'milestones', 'progressReports', 'expenses', 'invoices', 'payments', 'disputes'];

export const verifyAudit = onCall(async (req) => {
  await requireMember(req, req.data?.projectId);
  return verifyChain(req.data.projectId);
});

export const createExport = onCall(async (req) => {
  const pid = str(req.data?.projectId, 100, true, 'projectId');
  const { u } = await requireMember(req, pid);
  const pRef = db.doc(`projects/${pid}`);
  const out = { project: plain((await pRef.get()).data()) };
  for (const c of COLS) {
    const s = await pRef.collection(c).get();
    out[c] = await Promise.all(s.docs.map(async (d) => {
      const o = { id: d.id, ...plain(d.data()) };
      if (SUB.includes(c)) o.responses = (await d.ref.collection('responses').orderBy('at').get()).docs.map((r) => ({ id: r.id, ...plain(r.data()) }));
      return o;
    }));
  }
  const chain = await verifyChain(pid);
  out.attachmentManifest = out.files.map((f) => ({ fileId: f.fileId, name: f.originalName, mime: f.mime, size: f.size, sha256: f.sha256, uploadedBy: f.uploadedBy, createdAt: f.createdAt, archivePath: `files/${f.fileId}_${f.originalName}` }));
  out.statusNote = 'Statuses distinguish reported, acknowledged, approved and disputed information. This export is not a court-certified document.';
  out.generatedAt = new Date().toISOString(); out.generatedBy = u.uid;
  const hash = sha256(canon(out));
  const result = await mutate({ ...req, data: { ...req.data, opId: req.data.opId } }, { pid, write: false }, async (c) => {
    const ref = c.col('exports').doc();
    return { apply: () => c.tx.set(ref, { createdBy: c.u.uid, sha256: hash, auditChainOk: chain.ok, auditEvents: chain.count, createdAt: FieldValue.serverTimestamp() }),
      audit: { type: 'export.created', recordId: ref.id, data: { sha256: hash } }, result: { ok: true, id: ref.id } };
  });
  return { ...result, payload: out, integrity: { algorithm: 'SHA-256', sha256: hash, auditChainOk: chain.ok, auditEvents: chain.count } };
});
