// Pure, dependency-free logic (unit-testable without Firebase).
import crypto from 'node:crypto';
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
export class PureError extends Error {}
const isInt = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;

export function computeInvoice(lines, taxBps = 0) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 100) throw new PureError('Add 1-100 line items');
  if (!isInt(taxBps, 0, 10000)) throw new PureError('Tax must be 0-100%');
  const lineItems = lines.map((l) => {
    if (!isInt(l.quantity, 1, 1e7)) throw new PureError('Quantity must be a whole number');
    if (!isInt(l.unitPrice, 0, 1e12)) throw new PureError('Unit price must be whole minor units');
    const lineTotal = l.quantity * l.unitPrice;
    if (!Number.isSafeInteger(lineTotal)) throw new PureError('Line total too large');
    return { description: String(l.description || '').trim(), quantity: l.quantity, unitPrice: l.unitPrice, lineTotal };
  });
  const subtotal = lineItems.reduce((s, l) => s + l.lineTotal, 0);
  const tax = Math.round((subtotal * taxBps) / 10000);
  return { lineItems, subtotal, tax, total: subtotal + tax };
}
export const invoiceStatusAfter = (inv, ack) => (ack >= inv.total ? 'paid' : ack > 0 ? 'partially_paid' : ['paid', 'partially_paid'].includes(inv.status) ? 'accepted' : inv.status);
export const outstanding = (inv) => inv.total - inv.acknowledgedPaid;

export const eventHash = (prev, e) => sha256(prev + canon({ seq: e.seq, projectId: e.projectId, actorUid: e.actorUid, type: e.type, recordId: e.recordId, data: e.data, atIso: e.atIso }));
export function verifyEvents(events) {
  let prev = 'GENESIS', n = 0;
  for (const e of events) {
    n++;
    if (e.prevHash !== prev || e.seq !== n || e.hash !== eventHash(prev, e)) return { ok: false, count: events.length, brokenAt: e.seq };
    prev = e.hash;
  }
  return { ok: true, count: n, headHash: prev };
}
export const agreementPayload = (v) => ({ projectId: v.projectId, agreementId: v.agreementId, versionNumber: v.versionNumber, title: v.title, content: v.content,
  requiredParties: v.requiredParties, previousVersionId: v.previousVersionId, previousHash: v.previousHash, createdBy: v.createdBy, finalizedAt: v.finalizedAt });
export const agreementHash = (v) => sha256(canon(agreementPayload(v)));
