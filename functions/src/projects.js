import { onCall } from 'firebase-functions/v2/https';
import { FieldValue, Timestamp, HttpsError, db, bad, denied, missing, str, day, oneOf, currency, user, mutate, writeAudit } from './lib.js';

const ROLES = ['contractor', 'client', 'engineer', 'admin', 'observer'];
const PRINCIPAL = ['contractor', 'client'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const ping = onCall(() => ({ ok: true, t: Date.now() }));

export const createProject = onCall(async (req) => {
  const u = user(req);
  const d = req.data || {};
  const opId = str(d.opId, 100, true, 'opId');
  const p = {
    title: str(d.title, 200, true, 'title'), description: str(d.description, 4000, true, 'description'), category: str(d.category, 100, true, 'category'),
    location: str(d.location, 300, true, 'location'), currency: currency(d.currency), startDate: day(d.startDate, 'startDate'), endDate: day(d.endDate, 'endDate'),
    scope: str(d.scope, 6000, true, 'scope'), status: oneOf(d.status || 'active', ['draft', 'active'], 'status'),
    clientName: str(d.clientName, 200), contractorName: str(d.contractorName, 200), engineerName: str(d.engineerName, 200)
  };
  const myRole = oneOf(d.myRole, ['contractor', 'client', 'engineer'], 'myRole');
  if (p.endDate < p.startDate) throw bad('Completion date cannot be before the start date');
  return db.runTransaction(async (tx) => {
    const opRef = db.doc(`ops/${u.uid}_${opId}`);
    const op = await tx.get(opRef);
    if (op.exists) return op.data().result;
    const pRef = db.collection('projects').doc();
    const base = { auditSeq: 0, lastAuditHash: 'GENESIS' };
    const aud = writeAudit(tx, pRef, base, u.uid, 'project.created', pRef.id, { title: p.title, currency: p.currency });
    tx.set(pRef, { ...p, controlModel: 'both_admin', createdBy: u.uid, principalUids: PRINCIPAL.includes(myRole) ? [u.uid] : [u.uid], completionAcks: {}, disputeCount: 0, createdAt: FieldValue.serverTimestamp(), ...aud });
    tx.set(pRef.collection('participants').doc(u.uid), { uid: u.uid, displayName: u.name, email: u.email, role: myRole, isOwner: true, principal: true, status: 'active', joinedAt: FieldValue.serverTimestamp() });
    tx.set(db.doc(`users/${u.uid}/projectRefs/${pRef.id}`), { title: p.title, role: myRole, createdAt: FieldValue.serverTimestamp() });
    const result = { ok: true, id: pRef.id };
    tx.set(opRef, { result, createdAt: FieldValue.serverTimestamp() });
    return result;
  });
});

export const inviteParticipant = onCall(async (req) => {
  const d = req.data || {};
  return mutate(req, { pid: d.projectId, admin: true }, async (c) => {
    const email = str(d.email, 200, true, 'email').toLowerCase();
    if (!EMAIL.test(email)) throw bad('Enter a valid email address');
    const role = oneOf(d.role, ROLES, 'role');
    const dup = await c.tx.get(db.collection('invitations').where('projectId', '==', c.pid).where('emailLower', '==', email).where('status', '==', 'pending'));
    if (!dup.empty) throw bad('A pending invitation already exists for this email');
    const ref = db.collection('invitations').doc();
    return {
      apply: () => c.tx.set(ref, { projectId: c.pid, projectTitle: c.proj.title, invitedBy: c.u.uid, inviterName: c.me.displayName, emailLower: email, role, status: 'pending',
        createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 14 * 864e5) }),
      audit: { type: 'invitation.created', recordId: ref.id, data: { role } }, result: { ok: true, id: ref.id }
    };
  });
});

export const revokeInvitation = onCall(async (req) => {
  const d = req.data || {};
  return mutate(req, { pid: d.projectId, admin: true }, async (c) => {
    const ref = db.collection('invitations').doc(str(d.invitationId, 100, true, 'invitationId'));
    const s = await c.tx.get(ref);
    if (!s.exists || s.data().projectId !== c.pid) throw missing();
    if (s.data().status !== 'pending') throw new HttpsError('failed-precondition', 'Invitation is no longer pending');
    return { apply: () => c.tx.update(ref, { status: 'revoked', revokedAt: FieldValue.serverTimestamp() }), audit: { type: 'invitation.revoked', recordId: ref.id } };
  });
});

export const respondInvitation = onCall(async (req) => {
  const u = user(req);
  const d = req.data || {};
  const decision = oneOf(d.decision, ['accept', 'decline'], 'decision');
  return db.runTransaction(async (tx) => {
    const iRef = db.collection('invitations').doc(str(d.invitationId, 100, true, 'invitationId'));
    const is = await tx.get(iRef);
    if (!is.exists) throw missing('Invitation not found');
    const inv = is.data();
    if (inv.emailLower !== u.email) throw denied('This invitation was sent to a different email address');
    if (inv.status !== 'pending') throw new HttpsError('failed-precondition', `Invitation is ${inv.status}`);
    if (inv.expiresAt.toMillis() < Date.now()) { tx.update(iRef, { status: 'expired' }); return { ok: false, status: 'expired' }; }
    if (inv.orgId) {
      const o = await tx.get(db.doc(`organisations/${inv.orgId}`));
      if (decision === 'accept') {
        tx.set(db.doc(`organisations/${inv.orgId}/members/${u.uid}`), { uid: u.uid, displayName: u.name, email: u.email, role: inv.role, joinedAt: FieldValue.serverTimestamp() });
        tx.set(db.doc(`users/${u.uid}/orgRefs/${inv.orgId}`), { name: o.data().name, role: inv.role });
      }
      tx.update(iRef, { status: decision === 'accept' ? 'accepted' : 'declined', respondedAt: FieldValue.serverTimestamp(), respondedBy: u.uid });
      return { ok: true };
    }
    const pRef = db.doc(`projects/${inv.projectId}`);
    const ps = await tx.get(pRef);
    if (!ps.exists) throw missing('Project no longer exists');
    const proj = ps.data();
    tx.update(iRef, { status: decision === 'accept' ? 'accepted' : 'declined', respondedAt: FieldValue.serverTimestamp(), respondedBy: u.uid });
    const principal = PRINCIPAL.includes(inv.role);
    if (decision === 'accept') {
      tx.set(pRef.collection('participants').doc(u.uid), { uid: u.uid, displayName: u.name, email: u.email, role: inv.role, isOwner: false, principal, status: 'active', invitedBy: inv.invitedBy, joinedAt: FieldValue.serverTimestamp() });
      tx.set(db.doc(`users/${u.uid}/projectRefs/${pRef.id}`), { title: proj.title, role: inv.role, createdAt: FieldValue.serverTimestamp() });
    }
    const aud = writeAudit(tx, pRef, proj, u.uid, `invitation.${decision === 'accept' ? 'accepted' : 'declined'}`, iRef.id, { role: inv.role });
    tx.update(pRef, { ...aud, ...(decision === 'accept' && principal ? { principalUids: FieldValue.arrayUnion(u.uid) } : {}) });
    return { ok: true, projectId: pRef.id };
  });
});

export const manageParticipant = onCall(async (req) => {
  const d = req.data || {};
  return mutate(req, { pid: d.projectId, admin: true }, async (c) => {
    const tRef = c.col('participants').doc(str(d.uid, 100, true, 'uid'));
    const s = await c.tx.get(tRef);
    if (!s.exists) throw missing('Participant not found');
    const t = s.data();
    if (t.isOwner) throw denied('The project owner cannot be changed');
    const action = oneOf(d.action, ['revoke', 'setRole'], 'action');
    const role = action === 'setRole' ? oneOf(d.role, ROLES, 'role') : t.role;
    const principal = PRINCIPAL.includes(role);
    return {
      apply: () => {
        c.tx.update(tRef, action === 'revoke' ? { status: 'revoked', revokedAt: FieldValue.serverTimestamp(), principal: false } : { role, principal });
        if (action === 'revoke' || !principal) c.tx.update(c.pRef, { principalUids: FieldValue.arrayRemove(t.uid) });
        else c.tx.update(c.pRef, { principalUids: FieldValue.arrayUnion(t.uid) });
        if (action === 'revoke') c.tx.delete(db.doc(`users/${t.uid}/projectRefs/${c.pid}`));
      },
      audit: { type: `participant.${action}`, recordId: t.uid, data: { role } }
    };
  });
});

export const projectAction = onCall(async (req) => {
  const d = req.data || {};
  return mutate({ ...req, data: { ...d, allowClosed: true } }, { pid: d.projectId }, async (c) => {
    const action = oneOf(d.action, ['status', 'ackCompletion'], 'action');
    let upd = {}, type;
    if (action === 'status') {
      if (!c.me.principal && !c.me.isOwner) throw denied('Only principal parties can change project status');
      const to = oneOf(d.status, ['draft', 'active', 'on_hold', 'disputed', 'cancelled', 'archived'], 'status');
      if (to === 'archived' && !['completed', 'cancelled'].includes(c.proj.status)) throw new HttpsError('failed-precondition', 'Only completed or cancelled projects can be archived');
      if (c.proj.status === 'archived') throw new HttpsError('failed-precondition', 'Archived projects are read-only');
      upd = { status: to }; type = 'project.status';
    } else {
      if (!c.me.principal) throw denied('Only principal parties acknowledge completion');
      const acks = { ...(c.proj.completionAcks || {}), [c.u.uid]: new Date().toISOString() };
      const done = (c.proj.principalUids || []).every((x) => acks[x]);
      upd = { [`completionAcks.${c.u.uid}`]: acks[c.u.uid], ...(done ? { status: 'completed' } : {}) }; type = 'project.completion_ack';
    }
    return { projUpdate: upd, audit: { type, data: upd }, result: { ok: true } };
  });
});

export const createOrganisation = onCall(async (req) => {
  const u = user(req), d = req.data || {};
  const opId = str(d.opId, 100, true, 'opId');
  const org = { name: str(d.name, 200, true, 'name'), registrationNumber: str(d.registrationNumber, 100), country: str(d.country, 100, true, 'country'), contact: str(d.contact, 300) };
  return db.runTransaction(async (tx) => {
    const opRef = db.doc(`ops/${u.uid}_${opId}`);
    const op = await tx.get(opRef);
    if (op.exists) return op.data().result;
    const ref = db.collection('organisations').doc();
    tx.set(ref, { ...org, ownerUid: u.uid, createdAt: FieldValue.serverTimestamp() });
    tx.set(ref.collection('members').doc(u.uid), { uid: u.uid, displayName: u.name, email: u.email, role: 'owner', joinedAt: FieldValue.serverTimestamp() });
    tx.set(db.doc(`users/${u.uid}/orgRefs/${ref.id}`), { name: org.name, role: 'owner' });
    const result = { ok: true, id: ref.id };
    tx.set(opRef, { result, createdAt: FieldValue.serverTimestamp() });
    return result;
  });
});

export const inviteOrgMember = onCall(async (req) => {
  const u = user(req), d = req.data || {};
  const email = str(d.email, 200, true, 'email').toLowerCase();
  if (!EMAIL.test(email)) throw bad('Enter a valid email address');
  const role = oneOf(d.role, ['admin', 'member'], 'role');
  const oRef = db.doc(`organisations/${str(d.orgId, 100, true, 'orgId')}`);
  const [o, m] = await Promise.all([oRef.get(), oRef.collection('members').doc(u.uid).get()]);
  if (!o.exists || !m.exists || m.data().role !== 'owner') throw denied('Only the organisation owner can invite members');
  const ref = await db.collection('invitations').add({ orgId: oRef.id, projectId: null, orgName: o.data().name, invitedBy: u.uid, inviterName: u.name, emailLower: email, role, status: 'pending',
    createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 14 * 864e5) });
  return { ok: true, id: ref.id };
});
