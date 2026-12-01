import { auth, db, callFn } from '../config/firebase.js';
import { collection, getDocs, query, where, orderBy, doc, updateDoc, getDoc } from 'firebase/firestore';
import { updatePassword, updateProfile, reload } from 'firebase/auth';
import { html, mount, H, F, uuid, toast, when, label, badge, fmt } from '../util.js';
import { sendInviteEmail } from '../files.js';
import { signOut } from 'firebase/auth';
import { submit, pendingOps, pendingUploads, syncAll, retryNow, discardOp, discardUpload } from '../offline/sync.js';

const uid = () => auth.currentUser.uid;

export async function dashboard(el) {
  mount(el, html`<div class="panel"><h2>Dashboard</h2><p class="note">Loading…</p></div>`);
  const u = auth.currentUser, email = u.email.toLowerCase();
  const [refs, invs, ops, ups] = await Promise.all([getDocs(collection(db, 'users', uid(), 'projectRefs')),
    getDocs(query(collection(db, 'invitations'), where('emailLower', '==', email), where('status', '==', 'pending'))), pendingOps(uid()), pendingUploads(uid())]);
  const projects = refs.docs.map((d) => ({ id: d.id, ...d.data() })).slice(0, 25);
  const live = invs.docs.filter((d) => d.data().expiresAt.toMillis() > Date.now());
  const get = (pid, c, ...w) => getDocs(query(collection(db, 'projects', pid, c), ...w)).then((s) => s.docs.map((d) => ({ id: d.id, pid, ...d.data() }))).catch(() => []);
  const per = await Promise.all(projects.map(async (p) => ({ p, proj: (await getDoc(doc(db, 'projects', p.id))).data(),
    agr: await get(p.id, 'agreements', where('status', '==', 'pending_acceptance')), ms: await get(p.id, 'milestones', where('status', '==', 'submitted_for_inspection')),
    prog: await get(p.id, 'progressReports', orderBy('createdAt', 'desc')), inv: await get(p.id, 'invoices'), pay: await get(p.id, 'payments', where('status', '==', 'reported')), dis: await get(p.id, 'disputes') })));
  const L = (items, f) => items.length ? items.map(f) : html`<p class="note">Nothing here.</p>`;
  const link = (pid, tab, text) => html`<a class="proj" href="#/app/p/${pid}/${tab}">${text}</a>`;
  const flat = (k) => per.flatMap((x) => x[k].map((r) => ({ ...r, proj: x.p.title, cur: x.proj?.currency })));
  const outstanding = flat('inv').filter((i) => ['submitted', 'received', 'under_review', 'accepted', 'partially_paid'].includes(i.status) && i.total - i.acknowledgedPaid > 0);
  mount(el, html`${!u.emailVerified ? html`<div class="banner">Verify your email to use projects. <button class="link" data-act="resend">Resend email</button> <button class="link" data-act="reloaduser">I verified</button></div>` : ''}
    <div class="panel"><h2>Pending invitations</h2>${L(live, (d) => html`<div class="proj"><span><b>${d.data().projectTitle || d.data().orgName}</b><br><span class="note">Invited by ${d.data().inviterName} as ${d.data().role}</span></span>
      <span><button class="btn" data-act="inv" data-id="${d.id}" data-d="accept">Accept</button> <button class="btn ghost" data-act="inv" data-id="${d.id}" data-d="decline">Decline</button></span></div>`)}</div>
    <div class="panel"><h2>Active projects</h2>${L(per.filter((x) => x.proj && ['active', 'draft', 'on_hold', 'disputed'].includes(x.proj.status)), (x) => link(x.p.id, 'overview', html`<span>${x.proj.title}</span> ${badge(x.proj.status)}`))}<a class="btn" href="#/app/new">Create project</a></div>
    <div class="panel"><h2>Agreements awaiting acceptance</h2>${L(flat('agr').filter((a) => a.draft?.requiredParties?.includes(uid()) && !(a.acceptedBy || []).includes(uid())), (a) => link(a.pid, 'agreement', html`${a.proj}: ${a.title}`))}</div>
    <div class="panel"><h2>Milestones awaiting review</h2>${L(flat('ms').filter((m) => m.responsibleUid !== uid()), (m) => link(m.pid, 'milestones', html`${m.proj}: ${m.title}`))}</div>
    <div class="panel"><h2>Recent progress reports</h2>${L(flat('prog').slice(0, 5), (r) => link(r.pid, 'progress', html`${r.proj}: ${r.createdByName} · ${when(r.createdAt)}`))}</div>
    <div class="panel"><h2>Outstanding invoices</h2>${L(outstanding, (i) => link(i.pid, 'invoices', html`${i.proj}: ${i.number} — ${fmt(i.total - i.acknowledgedPaid, i.currency)} outstanding`))}</div>
    <div class="panel"><h2>Payments awaiting acknowledgement</h2>${L(flat('pay').filter((p) => p.recipientUid === uid()), (p) => link(p.pid, 'payments', html`${p.proj}: ${fmt(p.amount, p.currency)} reported`))}</div>
    <div class="panel"><h2>Open disputes</h2>${L(flat('dis').filter((d) => ['open', 'awaiting_response', 'under_discussion'].includes(d.status)), (d) => link(d.pid, 'disputes', html`${d.proj}: ${d.reference}`))}</div>
    <div class="panel"><h2>Pending offline synchronisation</h2><p>${ops.length + ups.length} item(s) stored on this device. <a href="#/app/sync">Review</a></p></div>`);
}
H.inv = async (el) => { const r = await callFn('respondInvitation', { invitationId: el.dataset.id, decision: el.dataset.d }); toast(r.ok === false ? 'Invitation expired' : 'Done ✓'); dashboard(document.getElementById('view')); };
H.reloaduser = async () => { await reload(auth.currentUser); location.reload(); };

export function newProject(el) {
  mount(el, html`<form class="panel" data-form="proj"><h2>Create project</h2>
    <label>Title<input name="title" required maxlength="200"></label><label>Description<textarea name="description" required></textarea></label>
    <label>Category<input name="category" required placeholder="e.g. Steel fabrication"></label><label>Location<input name="location" required></label>
    <label>Your role in this project<select name="myRole"><option value="contractor">Contractor / service provider</option><option value="client">Client</option><option value="engineer">Engineer / supervisor</option></select></label>
    <label>Currency<select name="currency"><option>ZMW</option><option>USD</option><option>EUR</option><option>GBP</option><option>ZAR</option></select></label>
    <label>Start date<input type="date" name="startDate" required></label><label>Expected completion<input type="date" name="endDate" required></label>
    <label>Scope<textarea name="scope" required></textarea></label><label>Initial status<select name="status"><option value="active">Active</option><option value="draft">Draft</option></select></label>
    <button class="btn">Create project</button></form>`);
}
F.proj = async (f) => { const d = Object.fromEntries(new FormData(f)); const r = await submit('createProject', d); location.hash = `#/app/p/${r.id}/overview`; };

export async function notifications(el) {
  mount(el, html`<div class="panel"><h2>Notifications</h2><p class="note">Loading…</p></div>`);
  const email = auth.currentUser.email.toLowerCase();
  const refs = await getDocs(collection(db, 'users', uid(), 'projectRefs'));
  const invs = await getDocs(query(collection(db, 'invitations'), where('emailLower', '==', email), where('status', '==', 'pending')));
  const items = invs.docs.filter((d) => d.data().expiresAt.toMillis() > Date.now()).map((d) => ({ t: `Invitation to ${d.data().projectTitle || d.data().orgName} from ${d.data().inviterName}`, href: '#/app' }));
  await Promise.all(refs.docs.map(async (r) => {
    const g = (c, ...w) => getDocs(query(collection(db, 'projects', r.id, c), ...w)).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => []);
    const [agr, ms, inv, pay, dis, ex] = await Promise.all([g('agreements', where('status', '==', 'pending_acceptance')), g('milestones', where('status', '==', 'submitted_for_inspection')), g('invoices'), g('payments', where('status', '==', 'reported')), g('disputes'), g('expenses', where('status', '==', 'submitted'))]);
    const at = (tab, t) => items.push({ t: `${r.data().title}: ${t}`, href: `#/app/p/${r.id}/${tab}` });
    agr.filter((a) => a.draft?.requiredParties?.includes(uid()) && !(a.acceptedBy || []).includes(uid())).forEach(() => at('agreement', 'agreement awaiting your acceptance'));
    ms.filter((m) => m.responsibleUid !== uid()).forEach((m) => at('milestones', `milestone "${m.title}" awaiting your review`));
    inv.filter((i) => i.recipientUid === uid() && ['submitted', 'received'].includes(i.status)).forEach((i) => at('invoices', `invoice ${i.number} awaiting your response`));
    inv.filter((i) => i.recipientUid === uid() && i.total - i.acknowledgedPaid > 0 && i.dueDate < new Date().toISOString().slice(0, 10) && ['accepted', 'partially_paid', 'submitted', 'received', 'under_review'].includes(i.status)).forEach((i) => at('invoices', `invoice ${i.number} is overdue`));
    pay.filter((p) => p.recipientUid === uid()).forEach(() => at('payments', 'payment reported, awaiting your acknowledgement'));
    dis.filter((d) => ['open', 'awaiting_response'].includes(d.status) && d.createdBy !== uid()).forEach((d) => at('disputes', `dispute ${d.reference} awaiting your response`));
    ex.filter((e) => e.createdBy !== uid()).forEach((e) => at('expenses', `expense "${e.description}" awaiting acknowledgement`));
  }));
  mount(el, html`<div class="panel"><h2>Notifications</h2><p class="note">Live list of items waiting on you, computed from current project records.</p>${items.length ? items.map((n) => html`<a class="proj" href="${n.href}"><span>● ${n.t}</span></a>`) : html`<p class="note">Nothing needs your attention.</p>`}</div>`);
}
export async function orgs(el) {
  const s = await getDocs(collection(db, 'users', uid(), 'orgRefs'));
  mount(el, html`<div class="panel"><h2>Organisations</h2>${s.empty ? html`<p class="note">You are not in an organisation.</p>` : s.docs.map((d) => html`<div class="proj"><span><b>${d.data().name}</b> <span class="note">${d.data().role}</span></span>
    ${d.data().role === 'owner' ? html`<button class="link" data-act="orginv" data-id="${d.id}">Invite member</button>` : ''}</div>`)}</div>
    <form class="panel" data-form="org"><h3>Create organisation</h3><label>Name<input name="name" required></label><label>Registration number (optional)<input name="registrationNumber"></label>
    <label>Country<input name="country" required></label><label>Contact<input name="contact"></label><button class="btn">Create</button>
    <p class="note">Email address alone does not prove ownership of a registered business.</p></form>`);
}
F.org = async (f) => { await submit('createOrganisation', Object.fromEntries(new FormData(f))); toast('Organisation created ✓'); orgs(document.getElementById('view')); };
H.orginv = async (el) => { const email = prompt('Email of the person to invite'); if (!email) return; const r = await callFn('inviteOrgMember', { orgId: el.dataset.id, email, role: 'member' }); try { await sendInviteEmail(r.id); toast('Invitation created and emailed ✓'); } catch (e) { toast(`Invitation created, email not sent: ${e.message}`, true); } };

export async function profile(el) {
  const u = auth.currentUser, p = (await getDoc(doc(db, 'users', uid()))).data() || {};
  mount(el, html`<form class="panel" data-form="prof"><h2>Profile</h2><label>Name<input name="displayName" value="${p.displayName || u.displayName || ''}" required></label>
    <label>Country<input name="country" value="${p.country || ''}"></label><label>Phone (optional)<input name="phone" value="${p.phone || ''}"></label><p class="note">${u.email} ${u.emailVerified ? '✓ verified' : '(not verified)'}</p><button class="btn">Save</button></form>
    <form class="panel" data-form="pw"><h3>Change password</h3><input type="password" name="pw" minlength="8" placeholder="New password" required autocomplete="new-password"><button class="btn">Change</button></form>
    <div class="panel"><h3>Close account</h3><p class="note">Closing your account removes you from all projects and disables login. Records you submitted stay in those projects as shared evidence. You must first complete, cancel or archive projects you own.</p><button class="btn ghost" data-act="closeacct">Close my account</button></div>`);
}
F.prof = async (f) => { const d = Object.fromEntries(new FormData(f)); await updateDoc(doc(db, 'users', uid()), { displayName: d.displayName, country: d.country, phone: d.phone }); await updateProfile(auth.currentUser, { displayName: d.displayName }); toast('Saved ✓'); };
F.pw = async (f) => { try { await updatePassword(auth.currentUser, f.pw.value); f.reset(); toast('Password changed ✓'); } catch (e) { toast(e.code === 'auth/requires-recent-login' ? 'Please log out and log in again, then retry.' : 'Could not change password', true); } };

export async function syncPage(el) {
  const [ops, ups] = await Promise.all([pendingOps(uid()), pendingUploads(uid())]);
  mount(el, html`<div class="panel"><h2>Synchronisation</h2><p>${navigator.onLine ? 'Online' : 'Offline'} · ${ops.length + ups.length} pending</p><button class="btn" data-act="syncnow">Sync now</button>
    <p class="note">Items below exist only on this device until the server confirms them. Clearing browser data or losing this device will lose them.</p></div>
    ${[...ops.map((o) => ({ k: 'op', id: o.opId, t: `${o.name} ${o.recordType || ''}`, o })), ...ups.map((o) => ({ k: 'up', id: o.id, t: `File ${o.name}`, o }))].map((x) => html`<div class="panel"><span class="badge ${x.o.status === 'failed' || x.o.status === 'conflict' ? 'bad' : 'warn'}">${x.o.status}</span> <b>${x.t}</b>
      <p class="note">Queued ${when(x.o.createdAt)} · attempts ${x.o.retryCount}</p>${x.o.error ? html`<p class="err">${x.o.error}${x.o.status === 'conflict' ? ' — review this change against the current server record before retrying or discarding.' : ''}</p>` : ''}
      <button class="btn ghost" data-act="retryq" data-k="${x.k}" data-id="${x.id}">Retry</button> <button class="btn ghost" data-act="discardq" data-k="${x.k}" data-id="${x.id}">Discard</button></div>`)}`);
}
H.syncnow = async () => { const r = await syncAll({ force: true }); toast(r.offline ? 'Server not reachable' : `Synced ${r.synced || 0}, failed ${r.failed || 0}`); syncPage(document.getElementById('view')); };
H.retryq = async (el) => { await retryNow(el.dataset.k, el.dataset.id); syncPage(document.getElementById('view')); };
H.discardq = async (el) => { if (!confirm('Discard? This data has not reached the server.')) return; el.dataset.k === 'op' ? await discardOp(el.dataset.id) : await discardUpload(el.dataset.id); syncPage(document.getElementById('view')); };

export const settings = (el) => mount(el, html`<div class="panel"><h2>Settings</h2><label>Theme<select id="theme"><option value="">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
  <p class="note"><a href="#/app/profile">Profile</a> · <a href="#/app/orgs">Organisations</a> · <a href="#/app/sync">Sync status</a></p></div>`);

H.closeacct = async () => {
  const n = (await pendingOps(uid())).length + (await pendingUploads(uid())).length;
  if (n && !confirm(`${n} item(s) on this device have not synced and will be lost. Continue?`)) return;
  if (prompt('Type CLOSE to permanently close your account') !== 'CLOSE') return;
  await callFn('closeAccount', { confirm: 'CLOSE' }); await signOut(auth); toast('Account closed');
};
