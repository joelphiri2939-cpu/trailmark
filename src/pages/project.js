import { db, auth, callFn } from '../config/firebase.js';
import { collection, doc, onSnapshot, query, orderBy, where, getDocs, limit } from 'firebase/firestore';
import { html, raw, mount, $, H, F, uuid, toMinor, fmt, dec, when, label, badge, toast, esc } from '../util.js';
import { REC, can, AGR_FIELDS } from '../config/records.js';
import { submit, queueUpload, pendingOps, retryNow, discardOp } from '../offline/sync.js';
import { uploadFile, viewFile, openFile, checkFile, sendInviteEmail } from '../files.js';
import { buildReport } from './report.js';
import { reportPdf, invoicePdf } from '../pdf.js';

const S = { pid: null, tab: null, project: null, parts: [], files: [], invoices: [], milestones: [], docs: [], agr: [], vers: [], accs: [], invs: [], pend: [], unsubs: [], tabUnsub: [] };
const uid = () => auth.currentUser.uid;
const pc = (...p) => collection(db, 'projects', S.pid, ...p);
const myPart = () => S.parts.find((p) => p.uid === uid());
const nameOf = (u) => S.parts.find((p) => p.uid === u)?.displayName || 'Unknown';
const cur = () => S.project?.currency || 'ZMW';
const TABS = [['overview', 'Overview'], ['participants', 'People'], ['agreement', 'Agreement'], ['amendments', 'Amendments'], ['milestones', 'Milestones'], ['progress', 'Progress'], ['expenses', 'Expenses'],
  ['invoices', 'Invoices'], ['payments', 'Payments'], ['disputes', 'Disputes'], ['files', 'Files'], ['activity', 'Activity'], ['export', 'Export']];
const fromMinor = (n) => { const d = dec(cur()); return d ? (n / 10 ** d).toFixed(d) : String(n); };
const canWrite = () => myPart() && myPart().role !== 'observer';
const isAdm = () => { const m = myPart(); return m && (m.isOwner || m.role === 'admin' || m.principal); };

export function showProject(pid, tab = 'overview', el) {
  if (S.pid !== pid) {
    S.unsubs.forEach((u) => u()); S.unsubs = []; Object.assign(S, { pid, project: null, parts: [], files: [], invoices: [], milestones: [] });
    const on = (ref, fn) => S.unsubs.push(onSnapshot(ref, fn, (e) => toast(e.message, true)));
    on(doc(db, 'projects', pid), (s) => { S.project = s.exists() ? { id: s.id, ...s.data() } : null; refresh(); });
    on(pc('participants'), (s) => { S.parts = s.docs.map((d) => d.data()); refresh(); });
    on(pc('files'), (s) => { S.files = s.docs.map((d) => d.data()); refresh(); });
    on(pc('invoices'), (s) => { S.invoices = s.docs.map((d) => ({ id: d.id, ...d.data() })); refresh(); });
    on(pc('milestones'), (s) => { S.milestones = s.docs.map((d) => ({ id: d.id, ...d.data() })); refresh(); });
  }
  S.tab = tab; S.el = el;
  mount(el, html`<div id="hdr"></div><div class="tabs">${TABS.map(([k, l]) => html`<a href="#/app/p/${pid}/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`)}</div><div id="formArea"></div><div id="listArea"></div>`);
  S.tabUnsub.forEach((u) => u()); S.tabUnsub = []; S.docs = [];
  const T = tabDef(tab);
  const feed = (key, q) => S.tabUnsub.push(onSnapshot(q, (s) => { S[key] = s.docs.map((d) => ({ id: d.id, ...d.data() })); drawList(); }, (e) => toast(e.message, true)));
  if (T.col) feed('docs', query(pc(T.col), orderBy('createdAt', 'desc'), ...(T.col === 'auditEvents' ? [limit(300)] : [])));
  if (tab === 'agreement') { feed('agr', query(pc('agreements'))); feed('vers', query(pc('agreementVersions'), orderBy('versionNumber', 'desc'))); feed('accs', query(pc('acceptances'))); }
  if (tab === 'participants') feed('invs', query(collection(db, 'invitations'), where('projectId', '==', pid)));
  refreshPending(); drawForm(); refresh();
}
export const leaveProject = () => { S.unsubs.forEach((u) => u()); S.tabUnsub.forEach((u) => u()); S.unsubs = []; S.tabUnsub = []; S.pid = null; };
async function refreshPending() { S.pend = (await pendingOps(uid())).filter((o) => o.projectId === S.pid); drawList(); }
addEventListener('tm-sync', () => S.pid && refreshPending());

function refresh() { drawHdr(); drawList(); }
function drawHdr() {
  const el = $('#hdr'); if (!el) return;
  if (!S.project) return mount(el, html`<p class="note">Loading project…</p>`);
  const p = S.project, m = myPart();
  mount(el, html`<div class="panel"><h2>${p.title}</h2><p class="note">${badge(p.status)} ${p.category} · ${p.location} · ${p.currency}${m ? html` · you: ${m.role}${m.isOwner ? ' (owner)' : ''}` : ''}</p></div>`);
}
function drawForm() { const el = $('#formArea'); if (el) mount(el, tabDef(S.tab).form?.() || ''); }
function drawList() { const el = $('#listArea'); if (el && S.project) mount(el, tabDef(S.tab).list()); }

function tabDef(tab) {
  if (REC[tab]) return recTab(tab);
  return { overview: { list: overview }, participants: { list: people, form: inviteForm }, agreement: { list: agreementList, form: agreementForm },
    files: { list: filesList, form: () => html`${canWrite() ? html`<form class="panel" data-form="upload"><h3>Upload evidence</h3><input type="file" name="files" multiple accept="image/jpeg,image/png,image/webp,application/pdf" required><button class="btn">Upload</button><p class="note upst"></p></form>` : ''}` },
    activity: { col: 'auditEvents', list: activity }, export: { col: 'exports', list: exportsList, form: exportForm } }[tab] || { list: () => html`<p>Not found</p>` };
}

/* ---------- generic records ---------- */
function field([name, lab, kind, req, opts]) {
  const r = req ? 'required' : '';
  const sel = (items) => html`<select name="${name}" ${r}><option value="">—</option>${items}</select>`;
  const k = {
    text: () => html`<input name="${name}" ${r}>`, textarea: () => html`<textarea name="${name}" rows="3" ${r}></textarea>`, date: () => html`<input type="date" name="${name}" ${r}>`,
    select: () => sel((opts || []).map((o) => html`<option value="${o}">${label(o)}</option>`)), money: () => html`<input name="${name}" inputmode="decimal" placeholder="0.00" ${r}>`,
    signedmoney: () => html`<input name="${name}" inputmode="decimal" placeholder="e.g. -500.00">`, number: () => html`<input name="${name}" type="number" step="1">`,
    checkbox: () => html`<input type="checkbox" name="${name}" style="width:auto">`, files: () => html`<input type="file" name="${name}" multiple accept="image/jpeg,image/png,image/webp,application/pdf">`,
    participant: () => sel(S.parts.filter((p) => p.status === 'active').map((p) => html`<option value="${p.uid}">${p.displayName} (${p.role})</option>`)),
    milestone: () => sel(S.milestones.map((m) => html`<option value="${m.id}">${m.title}</option>`)),
    invoiceSel: () => sel(S.invoices.map((i) => html`<option value="${i.id}">${i.number} — outstanding ${fmt(i.total - i.reportedPaid, i.currency)}</option>`))
  }[kind];
  return html`<label>${lab}${k()}</label>`;
}
function recTab(type) {
  const R = REC[type];
  return {
    col: R.col,
    form: () => !canWrite() ? '' : html`<details class="panel" id="newrec"><summary>＋ New ${R.label.toLowerCase().replace(/s$/, '')}</summary>
      <form data-form="rec" data-type="${type}">${R.fields.map(field)}<button class="btn">Submit</button><p class="err"></p></form></details>`,
    list: () => html`${S.pend.filter((o) => o.recordType === type).map(pendCard)}${S.docs.map((d) => card(type, d))}${!S.docs.length && !S.pend.length ? html`<p class="note panel">Nothing recorded yet.</p>` : ''}`
  };
}
const pendCard = (o) => html`<div class="panel pend"><span class="badge warn">${o.status === 'pending' ? 'Pending sync — stored on this device' : o.status}</span>
  <p class="note">${o.name === 'createRecord' ? 'New record' : o.name} · queued ${when(o.createdAt)} · attempts ${o.retryCount}</p>${o.error ? html`<p class="err">${o.error}</p>` : ''}
  <button class="btn ghost" data-act="retry" data-id="${o.opId}">Retry now</button> <button class="btn ghost" data-act="editpend" data-id="${o.opId}">Edit</button> <button class="btn ghost" data-act="discard" data-id="${o.opId}">Discard</button></div>`;
const today = () => new Date().toISOString().slice(0, 10);
function card(type, d) {
  const R = REC[type], r = d, c = r.currency || cur(), who = (u) => nameOf(u);
  const title = r.title || r.description?.slice(0, 80) || (r.number && `Invoice ${r.number}`) || r.reference || (type === 'progress' ? 'Progress report' : type === 'payment' ? `Payment ${fmt(r.amount, c)}` : R.label);
  const out = r.total != null ? r.total - r.acknowledgedPaid : 0;
  const overdue = type === 'invoice' && out > 0 && r.dueDate < today() && ['submitted', 'received', 'under_review', 'accepted', 'partially_paid'].includes(r.status);
  const acts = R.actions.filter(([a, , from, who2]) => (!from || from.includes(r.status)) && can(who2, r, uid()) && canWrite());
  return html`<div class="panel rec" data-id="${r.id}"><div class="rh"><b>${title}</b> ${badge(r.status)} ${overdue ? html`<span class="badge bad">overdue</span>` : ''}${r.supersededBy ? html`<span class="badge">superseded</span>` : ''}</div>
    <p class="note">Submitted by ${r.createdByName} · ${when(r.createdAt)} · <span class="ok">Synced ✓</span></p>
    ${R.fields.filter(([n, , k]) => !['files', 'checkbox', 'lineItems'].includes(k) && n !== 'lineItems' && r[n] !== undefined && r[n] !== '' && r[n] !== null && n !== 'taxPct').map(([n, l, k]) =>
      html`<div class="kv"><b>${l.replace(/\(.*\)/, '')}</b> ${k === 'money' || k === 'signedmoney' ? fmt(r[n], c) : k === 'participant' ? who(r[n]) : k === 'milestone' ? S.milestones.find((m) => m.id === r[n])?.title : k === 'invoiceSel' ? S.invoices.find((i) => i.id === r[n])?.number || r[n] : label(r[n])}</div>`)}
    ${type === 'invoice' ? html`<table class="tbl"><tr><th>Item</th><th>Qty</th><th>Unit</th><th>Total</th></tr>${r.lineItems.map((l) => html`<tr><td>${l.description}</td><td>${l.quantity}</td><td>${fmt(l.unitPrice, c)}</td><td>${fmt(l.lineTotal, c)}</td></tr>`)}</table>
      <div class="kv"><b>Subtotal</b> ${fmt(r.subtotal, c)} · <b>Tax</b> ${fmt(r.tax, c)} · <b>Total</b> ${fmt(r.total, c)}</div>
      <div class="kv"><b>Reported paid</b> ${fmt(r.reportedPaid, c)} · <b>Acknowledged</b> ${fmt(r.acknowledgedPaid, c)} · <b>Disputed</b> ${fmt(r.disputedAmount, c)} · <b>Outstanding</b> ${fmt(out, c)}</div>
      <p class="note">From ${who(r.issuerUid)} to ${who(r.recipientUid)} · due ${r.dueDate}${r.corrects ? ' · corrects an earlier invoice' : ''}</p>` : ''}
    ${type === 'payment' ? html`<p class="note">${who(r.payerUid)} → ${who(r.recipientUid)} · invoice ${S.invoices.find((i) => i.id === r.invoiceId)?.number || ''} · reported, not confirmed until acknowledged</p>` : ''}
    ${type === 'dispute' ? html`<p class="note">${r.reference}${r.resolution ? html` · proposed resolution: ${r.resolution.description}` : ''}</p>` : ''}
    ${(r.fileIds || []).map((f) => html`<button class="link" data-act="openfile" data-id="${f}">📎 ${S.files.find((x) => x.fileId === f)?.originalName || 'file'}</button> `)}
    <div class="acts">${acts.map(([a, l, , , note, files]) => html`<button class="btn ghost" data-act="respond" data-type="${type}" data-id="${r.id}" data-action="${a}" data-note="${note ? 1 : ''}" data-files="${files ? 1 : ''}">${l}</button>`)}
      <button class="link" data-act="hist" data-type="${type}" data-id="${r.id}">History</button>${type === 'invoice' ? html` <button class="link" data-act="invpdf" data-id="${r.id}">Download PDF</button>` : ''}</div><div class="hist"></div></div>`;
}
const pickFiles = () => new Promise((res) => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.accept = 'image/jpeg,image/png,image/webp,application/pdf'; i.onchange = () => res([...i.files]); i.click(); });
async function uploadAll(files, type, queueOK, say) {
  const ids = [];
  for (const f of files) {
    checkFile(f);
    if (navigator.onLine === false) { if (!queueOK) throw new Error('You are offline; files cannot be uploaded now.'); ids.push(await queueUpload(S.pid, f)); continue; }
    try { say?.(`Uploading ${f.name}…`); ids.push(await uploadFile(S.pid, f, { recordType: type, onProgress: (p) => say?.(`Uploading ${f.name}… ${p}%`) })); }
    catch (e) { if (queueOK && !e.permanent) ids.push(await queueUpload(S.pid, f)); else throw e; }
  }
  return ids;
}
F.rec = async (form) => {
  const type = form.dataset.type, R = REC[type], err = $('.err', form), c = cur(), data = {};
  err.textContent = '';
  for (const [n, , k] of R.fields) {
    const el = form.elements[n]; const v = el?.value?.trim?.();
    if (k === 'files') continue;
    if (k === 'checkbox') { data[n] = el.checked; continue; }
    if (!v) continue;
    if (k === 'money') data[n] = toMinor(v, c);
    else if (k === 'signedmoney') data[n] = (v.startsWith('-') ? -1 : 1) * toMinor(v.replace(/^[-+]/, ''), c);
    else if (k === 'number') data[n] = parseInt(v, 10);
    else data[n] = v;
  }
  if (['expense', 'invoice', 'payment'].includes(type)) data.currency = c;
  if (type === 'invoice') {
    data.lineItems = data.lineItems.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [description, q, u] = l.split('|').map((x) => x.trim()); if (!description || !/^\d+$/.test(q || '') || !u) throw new Error(`Line item format: description | quantity | unit price ("${l}")`); return { description, quantity: Number(q), unitPrice: toMinor(u, c) }; });
    if (data.taxPct) data.taxBps = Math.round(parseFloat(data.taxPct) * 100); delete data.taxPct;
  }
  const say = (m) => { err.className = 'note'; err.textContent = m; };
  data.fileIds = await uploadAll([...(form.elements.files?.files || [])], type, R.queue, say);
  const r = await submit('createRecord', { projectId: S.pid, type, data }, { queueable: R.queue, recordType: type });
  form.reset(); err.className = 'ok'; err.textContent = r.synced ? 'Synced ✓ saved to the server.' : 'Pending sync — stored on this device. It will upload when you are back online.';
  refreshPending();
};
H.respond = async (el) => {
  const { type, id, action } = el.dataset; let note = '', fileIds = [];
  if (el.dataset.note) { note = prompt('Reason / note (required)'); if (!note) return; }
  else if (action === 'comment') { note = prompt('Comment'); if (!note) return; }
  if (el.dataset.files && confirm('Attach evidence files to this submission?')) fileIds = await uploadAll(await pickFiles(), type, false);
  const r = await submit('respondRecord', { projectId: S.pid, type, recordId: id, action, note, fileIds }, { queueable: type === 'milestone' && action === 'submit', recordType: type });
  toast(r.synced ? 'Recorded ✓' : 'Pending sync — stored on this device');
};
H.hist = async (el) => {
  const box = el.closest('.rec').querySelector('.hist');
  const s = await getDocs(query(pc(REC[el.dataset.type].col, el.dataset.id, 'responses'), orderBy('at')));
  mount(box, html`${s.empty ? html`<p class="note">No responses yet.</p>` : s.docs.map((d) => d.data()).map((x) => html`<div class="ev"><b>${label(x.action)}</b> by ${x.byName} · ${when(x.at)}<small>${label(x.fromStatus)} → ${label(x.toStatus)}${x.note ? ` — ${x.note}` : ''}</small></div>`)}`);
};
H.openfile = async (el) => { try { await viewFile(S.pid, el.dataset.id); } catch (e) { toast(e.message, true); } };
H.retry = (el) => retryNow('op', el.dataset.id).then(refreshPending);
H.discard = async (el) => { if (confirm('Discard this record stored on your device? It has not been saved to the server.')) { await discardOp(el.dataset.id); refreshPending(); } };
H.editpend = async (el) => {
  const o = S.pend.find((x) => x.opId === el.dataset.id), form = $('#formArea form[data-type]');
  if (!o || !form || o.payload.data == null) return toast('This item cannot be edited', true);
  $('#newrec').open = true;
  for (const [k, v] of Object.entries(o.payload.data)) { const e = form.elements[k]; if (!e || e.type === 'file') continue; e.type === 'checkbox' ? (e.checked = !!v) : (e.value = typeof v === 'number' && ['amount', 'financialImpact'].includes(k) ? fromMinor(v) : Array.isArray(v) ? v.map((l) => `${l.description} | ${l.quantity} | ${fromMinor(l.unitPrice)}`).join('\n') : v); }
  await discardOp(o.opId); refreshPending(); toast('Loaded into the form. Review and submit again.');
};
H.invpdf = (el) => { const r = S.docs.find((x) => x.id === el.dataset.id); const a = document.createElement('a'); a.href = URL.createObjectURL(invoicePdf(r, S.project, nameOf)); a.download = `invoice-${r.number}.pdf`; a.click(); };

/* ---------- overview, people, files, activity, export ---------- */
function overview() {
  const p = S.project, acks = p.completionAcks || {};
  return html`<div class="panel"><div class="kv"><b>Description</b> ${p.description}</div><div class="kv"><b>Scope</b> ${p.scope}</div><div class="kv"><b>Dates</b> ${p.startDate} → ${p.endDate}</div>
    <div class="kv"><b>Control model</b> ${p.controlModel}</div></div>
    <div class="panel"><h3>Lifecycle</h3><p class="note">Completion needs acknowledgement from every principal party; records are never deleted.</p>
    <p>${(p.principalUids || []).map((u) => html`<span class="badge ${acks[u] ? 'ok' : 'warn'}">${nameOf(u)}: ${acks[u] ? 'acknowledged' : 'not yet'}</span> `)}</p>
    ${myPart()?.principal ? html`<button class="btn" data-act="pstatus" data-ack="1">Acknowledge completion</button> ${['active', 'on_hold', 'disputed', 'cancelled', 'archived'].filter((s) => s !== p.status).map((s) => html`<button class="btn ghost" data-act="pstatus" data-s="${s}">Set ${label(s)}</button> `)}` : html`<p class="note">Only principal parties can change lifecycle status.</p>`}</div>`;
}
H.pstatus = async (el) => { const d = el.dataset.ack ? { action: 'ackCompletion' } : { action: 'status', status: el.dataset.s }; if (!el.dataset.ack && !confirm(`Set project to ${label(d.status)}?`)) return; await submit('projectAction', { projectId: S.pid, ...d }); toast('Updated ✓'); };
function people() {
  return html`<div class="panel"><h3>Participants</h3>${S.parts.map((p) => html`<div class="proj"><span><b>${p.displayName}</b> · ${p.email}<br><span class="note">${p.role}${p.isOwner ? ' (owner)' : ''} · ${badge(p.status)}</span></span>
    ${isAdm() && !p.isOwner && p.status === 'active' ? html`<span><button class="link" data-act="setrole" data-u="${p.uid}">Change role</button> <button class="link" data-act="revoke" data-u="${p.uid}">Revoke</button></span>` : ''}</div>`)}</div>
    <div class="panel"><h3>Invitations</h3>${S.invs.length ? S.invs.map((i) => html`<div class="proj"><span>${i.emailLower} · ${i.role} ${badge(i.status)}</span>${i.status === 'pending' && isAdm() ? html`<span><button class="link" data-act="invmail" data-id="${i.id}">Resend email</button> <button class="link" data-act="revinv" data-id="${i.id}">Revoke</button></span>` : ''}</div>`) : html`<p class="note">No invitations.</p>`}
    <p class="note">The invited person sees the invitation in their dashboard after logging in with that verified email. Email delivery is not automatic yet; tell them to log in.</p></div>`;
}
const inviteForm = () => !isAdm() ? '' : html`<form class="panel" data-form="invite"><h3>Invite someone</h3><label>Email<input name="email" type="email" required></label>
  <label>Role<select name="role"><option value="client">Client</option><option value="contractor">Contractor / service provider</option><option value="engineer">Engineer / supervisor</option><option value="admin">Project administrator</option><option value="observer">Observer</option></select></label><button class="btn">Send invitation</button></form>`;
F.invite = async (f) => {
  const r = await submit('inviteParticipant', { projectId: S.pid, email: f.email.value, role: f.role.value }); f.reset();
  try { await sendInviteEmail(r.id); toast('Invitation created and emailed ✓'); } catch (e) { toast(`Invitation created, but the email was not sent: ${e.message}`, true); }
};
H.invmail = async (el) => { await sendInviteEmail(el.dataset.id); toast('Email sent ✓'); };
H.revinv = (el) => submit('revokeInvitation', { projectId: S.pid, invitationId: el.dataset.id }).then(() => toast('Revoked'));
H.revoke = (el) => confirm('Revoke access? Their past records are preserved.') && submit('manageParticipant', { projectId: S.pid, uid: el.dataset.u, action: 'revoke' }).then(() => toast('Access revoked'));
H.setrole = (el) => { const role = prompt('New role: contractor, client, engineer, admin or observer'); if (role) submit('manageParticipant', { projectId: S.pid, uid: el.dataset.u, action: 'setRole', role: role.trim() }).then(() => toast('Role updated')); };
const filesList = () => html`<div class="panel"><h3>Project files</h3>${S.files.length ? S.files.map((f) => html`<div class="proj"><span>📎 ${f.originalName}<br><span class="note">${f.mime} · ${(f.size / 1024).toFixed(0)} KB · by ${nameOf(f.uploadedBy)} · ${when(f.createdAt)}<br>sha256 ${f.sha256.slice(0, 16)}…</span></span><button class="link" data-act="openfile" data-id="${f.fileId}">Open</button></div>`) : html`<p class="note">No files yet.</p>`}</div>`;
F.upload = async (f) => { const st = $('.upst', f); const ids = await uploadAll([...f.files.files], 'file', true, (m) => (st.textContent = m)); f.reset(); st.textContent = ids.some((i) => String(i).startsWith('local:')) ? 'Some files are pending sync on this device.' : 'Uploaded and verified ✓'; };
const activity = () => html`<div class="panel"><h3>Audit history</h3><button class="btn ghost" data-act="verifychain">Verify audit chain</button> <span id="chainres" class="note"></span>
  ${S.docs.map((e) => html`<div class="ev"><b>${e.type}</b> · ${nameOf(e.actorUid)} · ${when(e.at)}<small>#${e.seq} · hash ${e.hash.slice(0, 20)}…</small></div>`)}</div>`;
H.verifychain = async () => { const r = await callFn('verifyAudit', { projectId: S.pid }); $('#chainres').textContent = r.ok ? `✓ Chain intact (${r.count} events)` : `✗ Chain broken at event #${r.brokenAt}`; };
const exportForm = () => html`<div class="panel"><h3>Project export</h3><p class="note">Creates a ZIP with structured JSON, a PDF report, an HTML report and all attachments, with integrity hashes. Not a court-certified document.</p><button class="btn" data-act="export">Generate export</button> <button class="btn ghost" data-act="exportreport">Download PDF report only</button><p class="note" id="exst"></p></div>`;
const exportsList = () => html`<div class="panel"><h3>Previous exports</h3>${S.docs.map((x) => html`<div class="ev"><b>${when(x.createdAt)}</b> by ${nameOf(x.createdBy)}<small>sha256 ${x.sha256} · audit chain ${x.auditChainOk ? 'intact' : 'BROKEN'}</small></div>`)}</div>`;
async function makeExport(say) {
  say('Collecting records…');
  const r = await callFn('createExport', { projectId: S.pid, opId: uuid() });
  return r;
}
H.exportreport = async () => { const r = await makeExport((m) => ($('#exst').textContent = m)); const a = document.createElement('a'); a.href = URL.createObjectURL(reportPdf(r.payload, r.integrity)); a.download = `trailmark-report-${S.pid}.pdf`; a.click(); $('#exst').textContent = 'PDF report downloaded ✓'; };
H.export = async () => {
  const say = (m) => ($('#exst').textContent = m), r = await makeExport(say);
  const { default: JSZip } = await import('jszip'); const z = new JSZip(), miss = [];
  z.file('trailmark-export.json', JSON.stringify({ ...r.payload, integrity: r.integrity }, null, 2)); z.file('report.html', buildReport(r.payload, r.integrity).replace(/<script>.*<\/script>/s, '')); z.file('report.pdf', reportPdf(r.payload, r.integrity));
  for (const f of r.payload.attachmentManifest) { try { say(`Adding ${f.name}…`); z.file(f.archivePath, await openFile(S.pid, f.fileId)); } catch (e) { miss.push(`${f.name}: ${e.message}`); } }
  if (miss.length) z.file('attachments-errors.txt', miss.join('\n'));
  const a = document.createElement('a'); a.href = URL.createObjectURL(await z.generateAsync({ type: 'blob' })); a.download = `trailmark-${S.pid}.zip`; a.click();
  say(`Export ready ✓ ${miss.length ? miss.length + ' attachment(s) could not be included' : ''}`); };

/* ---------- agreements ---------- */
const A = () => S.agr[0];
function agreementForm() {
  if (!canWrite()) return '';
  const a = A(), d = a?.draft, c = d?.content || {};
  return html`<details class="panel" id="newrec" ${a ? '' : 'open'}><summary>${a ? 'Edit draft for the next version' : 'Create agreement'}</summary>
    <form data-form="agr" data-id="${a?.id || ''}" data-rev="${a?.revision || ''}">
    ${a?.pendingVersionId ? html`<p class="err">A version is awaiting acceptance. Wait for responses or cancel it before editing.</p>` : ''}
    <label>Agreement title<input name="title" required value="${d?.title || S.project.title + ' agreement'}"></label>
    ${AGR_FIELDS.map(([k, l]) => html`<label>${l}<textarea name="${k}" rows="2">${c[k] || ''}</textarea></label>`)}
    <label>Contract price (${cur()})<input name="contractPrice" inputmode="decimal" required value="${c.contractPrice != null ? fromMinor(c.contractPrice) : ''}"></label>
    <label>Additional clauses (one per line: title | text)<textarea name="clauses" rows="3">${(c.clauses || []).map((x) => `${x.title} | ${x.text}`).join('\n')}</textarea></label>
    <p><b>Parties who must accept</b></p>${S.parts.filter((p) => p.status === 'active' && p.role !== 'observer').map((p) => html`<label class="chk"><input type="checkbox" name="rp" value="${p.uid}" ${(d?.requiredParties || []).includes(p.uid) ? 'checked' : ''}> ${p.displayName} (${p.role})</label>`)}
    <button class="btn" name="intent" value="save">Save draft</button> <button class="btn ghost" name="intent" value="final">Finalise version for acceptance</button><p class="err"></p></form></details>`;
}
F.agr = async (form, e) => {
  const intent = e.submitter?.value, c = cur(), content = {};
  AGR_FIELDS.forEach(([k]) => (content[k] = form.elements[k].value)); content.currency = c; content.contractPrice = toMinor(form.contractPrice.value, c);
  content.clauses = form.clauses.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [t, ...x] = l.split('|'); if (!x.length) throw new Error(`Clause needs "title | text": ${l}`); return { title: t.trim(), text: x.join('|').trim() }; });
  const rp = [...form.querySelectorAll('[name=rp]:checked')].map((x) => x.value);
  const r = await submit('saveAgreementDraft', { projectId: S.pid, agreementId: form.dataset.id || undefined, expectedRevision: form.dataset.rev ? Number(form.dataset.rev) : undefined, title: form.title.value, content, requiredParties: rp });
  if (intent === 'final') { if (!confirm('Finalise this version? It becomes immutable and each required party must accept it.')) return; await submit('finalizeAgreementVersion', { projectId: S.pid, agreementId: r.id }); toast('Version finalised ✓'); }
  else toast('Draft saved ✓');
  setTimeout(drawForm, 600);
};
function vstatus(a, v) { return a.effectiveVersionId === v.id ? 'effective' : a.pendingVersionId === v.id ? 'pending_acceptance' : (a.supersededVersionIds || []).includes(v.id) ? 'superseded' : (a.rejectedVersionIds || []).includes(v.id) ? 'rejected' : 'cancelled'; }
const preview = (v) => html`<div class="prev"><h4>${v.title}</h4>${AGR_FIELDS.filter(([k]) => v.content[k]).map(([k, l]) => html`<p><b>${l}</b><br>${v.content[k]}</p>`)}<p><b>Contract price</b><br>${fmt(v.content.contractPrice, v.content.currency)}</p>${v.content.clauses.map((c) => html`<p><b>${c.title}</b><br>${c.text}</p>`)}</div>`;
function diff(v, prev) {
  if (!prev) return '';
  const ch = [...AGR_FIELDS.map(([k, l]) => [l, prev.content[k], v.content[k]]), ['Contract price', fmt(prev.content.contractPrice, prev.content.currency), fmt(v.content.contractPrice, v.content.currency)],
    ['Additional clauses', JSON.stringify(prev.content.clauses), JSON.stringify(v.content.clauses)]].filter(([, a, b]) => a !== b);
  return html`<p class="note"><b>Changes from v${prev.versionNumber}:</b> ${ch.length ? '' : 'none'}</p>${ch.map(([l, a, b]) => html`<div class="kv"><b>${l}</b> <del>${a || '(empty)'}</del> → <ins>${b || '(empty)'}</ins></div>`)}`;
}
function agreementList() {
  const a = A(); if (!a) return html`<p class="note panel">No agreement yet. Draft one above.</p>`;
  return html`<div class="panel"><h3>${a.title}</h3><p>${badge(a.status)} ${a.effectiveVersionId ? 'Effective version is shown below.' : ''}</p></div>${S.vers.map((v, i) => {
    const st = vstatus(a, v), accs = S.accs.filter((x) => x.versionId === v.id), mine = accs.find((x) => x.uid === uid());
    const need = st === 'pending_acceptance' && v.requiredParties.includes(uid()) && !mine;
    return html`<div class="panel rec"><div class="rh"><b>Version ${v.versionNumber}</b> ${badge(st)} ${need ? html`<span class="badge warn">awaiting your acceptance</span>` : st === 'pending_acceptance' ? html`<span class="badge">awaiting the other party</span>` : ''}</div>
      <p class="note">Finalised ${v.finalizedAt} by ${nameOf(v.createdBy)} · SHA-256 <span title="${v.hash}">${v.hash.slice(0, 20)}…</span></p>
      <p class="note">Required: ${v.requiredParties.map((u) => { const x = accs.find((y) => y.uid === u); return `${nameOf(u)} (${x ? x.decision === 'accept' ? 'accepted ' + when(x.at) : 'rejected' : 'pending'})`; }).join(', ')}</p>
      <details><summary>Read agreement</summary>${preview(v)}</details>${diff(v, S.vers[i + 1])}
      <div class="acts">${need ? html`<button class="btn" data-act="agrresp" data-d="accept" data-v="${v.id}" data-h="${v.hash}" data-n="${v.versionNumber}">Accept this version</button> <button class="btn ghost" data-act="agrresp" data-d="reject" data-v="${v.id}" data-n="${v.versionNumber}">Reject</button>` : ''}
      ${st === 'pending_acceptance' && v.createdBy === uid() ? html`<button class="btn ghost" data-act="agrresp" data-d="cancel" data-v="${v.id}">Cancel version</button>` : ''}
      <button class="link" data-act="agrverify" data-v="${v.id}">Verify hash</button></div><p class="note vres"></p>
      <p class="note">Acceptance here is an authenticated account action with a timestamp. It is not a guarantee of legal enforceability.</p></div>`;
  })}`;
}
H.agrresp = async (el) => { const d = el.dataset; if (d.d === 'accept' && !confirm(`I have read and accept version ${d.n} (hash ${d.h.slice(0, 12)}…) of this agreement.`)) return;
  await submit('respondAgreement', { projectId: S.pid, agreementId: A().id, versionId: d.v, decision: d.d, expectedHash: d.h }); toast('Recorded ✓'); };
H.agrverify = async (el) => { const r = await callFn('verifyAgreement', { projectId: S.pid, versionId: el.dataset.v }); el.closest('.rec').querySelector('.vres').textContent = r.ok ? '✓ Content matches the stored hash.' : '✗ MISMATCH: content does not match the stored hash.'; };
