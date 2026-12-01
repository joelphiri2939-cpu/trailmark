// Run with the Firestore emulator:  npm run test:rules   (from functions/)
import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';

let env;
const tok = { email_verified: true, email: 'x@example.com' };
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-trailmark', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } });
  await env.withSecurityRulesDisabled(async (c) => {
    const d = c.firestore();
    await setDoc(doc(d, 'projects/p1'), { title: 'P', status: 'active' });
    await setDoc(doc(d, 'projects/p1/participants/alice'), { uid: 'alice', status: 'active', role: 'contractor' });
    await setDoc(doc(d, 'projects/p1/participants/obs'), { uid: 'obs', status: 'revoked', role: 'client' });
    await setDoc(doc(d, 'projects/p1/invoices/i1'), { total: 100 });
    await setDoc(doc(d, 'projects/p1/auditEvents/00000001'), { seq: 1 });
    await setDoc(doc(d, 'projects/p1/agreementVersions/v1'), { hash: 'h' });
  });
});
after(() => env.cleanup());
const db = (uid, t = tok) => env.authenticatedContext(uid, t).firestore();

test('member can read project records', async () => { await assertSucceeds(getDoc(doc(db('alice'), 'projects/p1/invoices/i1'))); });
test('non-member cannot read project or files', async () => {
  await assertFails(getDoc(doc(db('mallory'), 'projects/p1')));
  await assertFails(getDoc(doc(db('mallory'), 'projects/p1/invoices/i1')));
});
test('revoked participant cannot read', async () => { await assertFails(getDoc(doc(db('obs'), 'projects/p1'))); });
test('unverified email cannot read', async () => { await assertFails(getDoc(doc(db('alice', { email_verified: false }), 'projects/p1'))); });
test('anonymous cannot read', async () => { await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'projects/p1'))); });
test('members cannot write business records directly', async () => {
  const d = db('alice');
  await assertFails(setDoc(doc(d, 'projects/p1/invoices/i2'), { total: 1 }));
  await assertFails(updateDoc(doc(d, 'projects/p1/invoices/i1'), { total: 1 }));
  await assertFails(deleteDoc(doc(d, 'projects/p1/invoices/i1')));
});
test('audit events and agreement versions are immutable to clients', async () => {
  const d = db('alice');
  await assertFails(updateDoc(doc(d, 'projects/p1/auditEvents/00000001'), { seq: 2 }));
  await assertFails(deleteDoc(doc(d, 'projects/p1/auditEvents/00000001')));
  await assertFails(updateDoc(doc(d, 'projects/p1/agreementVersions/v1'), { hash: 'x' }));
  await assertFails(setDoc(doc(d, 'projects/p1/acceptances/v1_alice'), { decision: 'accept' }));
});
test('user cannot add themselves as participant', async () => { await assertFails(setDoc(doc(db('mallory'), 'projects/p1/participants/mallory'), { status: 'active' })); });
test('users can only touch their own profile, limited fields', async () => {
  await assertSucceeds(setDoc(doc(db('alice'), 'users/alice'), { displayName: 'A', email: 'a@x.com', country: 'ZM', createdAt: new Date() }));
  await assertFails(setDoc(doc(db('alice'), 'users/bob'), { displayName: 'B', email: 'b@x.com', country: 'ZM', createdAt: new Date() }));
  await assertFails(updateDoc(doc(db('alice'), 'users/alice'), { email: 'evil@x.com' }));
  await assertSucceeds(updateDoc(doc(db('alice'), 'users/alice'), { country: 'ZA' }));
});
