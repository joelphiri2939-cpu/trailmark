import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canon, sha256, computeInvoice, invoiceStatusAfter, outstanding, eventHash, verifyEvents, agreementHash, PureError } from '../src/pure.js';

test('canon is order-independent and stable', () => {
  assert.equal(canon({ b: 1, a: [2, { d: 1, c: 2 }] }), canon({ a: [2, { c: 2, d: 1 }], b: 1 }));
  assert.notEqual(canon({ a: 1 }), canon({ a: 2 }));
});
test('invoice totals use integer minor units', () => {
  const r = computeInvoice([{ description: 'x', quantity: 3, unitPrice: 12550 }, { description: 'y', quantity: 1, unitPrice: 1 }], 1600);
  assert.equal(r.subtotal, 37651); assert.equal(r.tax, 6024); assert.equal(r.total, 43675);
  assert.ok(Number.isInteger(r.total));
});
test('invoice rejects floats, zero qty, empty, bad tax', () => {
  assert.throws(() => computeInvoice([{ description: 'x', quantity: 1, unitPrice: 10.5 }]), PureError);
  assert.throws(() => computeInvoice([{ description: 'x', quantity: 0, unitPrice: 10 }]), PureError);
  assert.throws(() => computeInvoice([]), PureError);
  assert.throws(() => computeInvoice([{ description: 'x', quantity: 1, unitPrice: 1 }], 10001), PureError);
});
test('partial and full payment status', () => {
  const inv = { total: 1000, status: 'accepted' };
  assert.equal(invoiceStatusAfter(inv, 400), 'partially_paid');
  assert.equal(invoiceStatusAfter(inv, 1000), 'paid');
  assert.equal(invoiceStatusAfter({ total: 1000, status: 'paid' }, 0), 'accepted');
  assert.equal(outstanding({ total: 1000, acknowledgedPaid: 250 }), 750);
});
function chain(n) {
  const out = []; let prev = 'GENESIS';
  for (let i = 1; i <= n; i++) { const e = { seq: i, projectId: 'p', actorUid: 'u', type: 't', recordId: null, data: { i }, atIso: '2026-01-01T00:00:00Z', prevHash: prev }; e.hash = eventHash(prev, e); out.push(e); prev = e.hash; }
  return out;
}
test('audit chain verifies and detects tampering, deletion and reordering', () => {
  const c = chain(5);
  assert.equal(verifyEvents(c).ok, true);
  const t = structuredClone(c); t[2].data.i = 99; assert.deepEqual(verifyEvents(t), { ok: false, count: 5, brokenAt: 3 });
  assert.equal(verifyEvents([c[0], c[1], c[3], c[4]]).ok, false);
  assert.equal(verifyEvents([c[1], c[0], c[2]]).ok, false);
});
test('agreement hash changes when any content changes', () => {
  const v = { projectId: 'p', agreementId: 'a', versionNumber: 1, title: 'T', content: { price: 100, clauses: [] }, requiredParties: ['a', 'b'], previousVersionId: null, previousHash: null, createdBy: 'a', finalizedAt: '2026-01-01T00:00:00Z' };
  const h = agreementHash(v);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, agreementHash({ ...v, content: { price: 101, clauses: [] } }));
  assert.notEqual(h, agreementHash({ ...v, requiredParties: ['a'] }));
  assert.equal(h, agreementHash({ ...v }));
});
test('sha256 known vector', () => assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));
