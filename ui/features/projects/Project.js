import { html, useState, useEffect, RecordTab, fmt } from '../../components/kit.js';
import { AgreementTab, AmendmentTab } from '../agreements/Agreements.js';
import { ExpensesTab, InvoicesTab, PaymentsTab } from '../payments/Payments.js';
import { DisputesTab } from '../disputes/Disputes.js';
import { ProgressTab, AuditTab, ExportTab } from '../reports/Reports.js';
const mgr = c => ['owner', 'admin'].includes(c.role);
const INVITES = { coll: 'invitations', title: 'Invite a participant', list: 'Invitations', op: 'invite', files: false, can: mgr, listIf: mgr, status: r => r.status,
  fields: [['email', 'Invitee email'], ['role', 'Role', ['contractor', 'client', 'engineer', 'admin', 'observer']]], view: r => html`<b>${r.email}</b> · ${r.role}` };
const MS = { coll: 'milestones', title: 'Add milestone', list: 'Milestones', op: 'milestone', ops: ['milestone', 'msUpdate'], can: mgr,
  fields: [['title', 'Title'], ['description', 'Description', 'area'], ['criteria', 'Completion criteria', 'area'], ['dueDate', 'Expected completion', 'date'], ['amount', 'Amount (optional)', 'money']],
  view: (r, c) => html`<b>${r.title}</b><div>${r.description || ''}</div><div class="note">Due ${r.dueDate || '—'} · ${fmt(r.amountMinor, c.project.currency)} · Criteria: ${r.criteria || '—'}</div>`,
  acts: (r, c) => { if (!c.canWrite) return []; const a = (l, action, ask) => ({ l, type: 'msUpdate', payload: { id: r.id, action }, ask });
    if (['not_started', 'rejected'].includes(r.status)) return [a('Start', 'start')];
    if (r.status === 'in_progress') return [a('Submit for inspection', 'submit', 'Note for the reviewer (optional)')];
    if (r.status === 'submitted' && r.submittedBy !== c.uid) return [a('Acknowledge', 'acknowledge'), a('Approve', 'approve'), a('Reject', 'reject', 'Reason'), a('Request info', 'more_info', 'What is needed?'), a('Dispute', 'dispute', 'Reason')];
    if (r.status === 'approved' && mgr(c)) return [a('Mark completed', 'complete')]; return []; } };
const FILES = { coll: 'files', title: 'Upload evidence', list: 'Project files', op: 'noop', ops: ['noop'], fields: [], submit: 'Upload', status: r => r.uploadStatus,
  view: (r, c) => html`<b>${r.name}</b><div class="note">${(r.byteSize / 1024).toFixed(0)} KB · ${r.contentType}</div><small>SHA-256 ${r.sha256}</small><div><button class="btn ghost" onClick=${() => c.svc.download(c.pid, r.id).catch(e => alert(e.message))}>Download</button></div>` };
function Overview({ ctx }) {
  const { project: p, parts, svc, role } = ctx, op = (type, payload, q) => { if (!q || confirm(q)) svc.enqueue({ type, pid: ctx.pid, payload }); };
  const L = { on_hold: 'Put on hold', active: 'Resume', cancelled: 'Cancel project', archived: 'Archive' };
  const moves = { active: ['on_hold', 'cancelled'], on_hold: ['active', 'cancelled'], draft: ['cancelled'], completed: ['archived'], cancelled: ['archived'] }[p.status] || [];
  return html`<div><div class="panel"><h2>${p.title}</h2><p class="note">${p.description || ''}</p><p><span class="tag">${p.status}</span> · ${p.currency}${p.category ? ' · ' + p.category : ''}${p.location ? ' · ' + p.location : ''}</p>
   <h3>Participants</h3>${parts.map(x => html`<div key=${x.uid}>${x.name || x.uid} — <b>${x.role}</b> (${x.status})</div>`)}
   ${['active', 'disputed'].includes(p.status) && ['owner', 'contractor', 'client', 'engineer'].includes(role) && html`<p>Completion confirmed by ${(p.completionAcks || []).length} party(ies). <button class="btn" onClick=${() => op('completion', {}, 'Confirm that the work is complete?')}>Confirm completion</button></p>`}
   ${role === 'owner' && moves.map(s => html`<button class="btn ghost" key=${s} onClick=${() => op('setStatus', { status: s }, L[s] + '?')}>${L[s]}</button> `)}</div>
   <${RecordTab} cfg=${INVITES} ctx=${ctx} /></div>`;
}
const T = { overview: ['Overview', Overview], agreement: ['Agreement', AgreementTab], amendments: ['Amendments', AmendmentTab], milestones: ['Milestones', ({ ctx }) => html`<${RecordTab} cfg=${MS} ctx=${ctx} />`],
  progress: ['Progress', ProgressTab], expenses: ['Expenses', ExpensesTab], invoices: ['Invoices', InvoicesTab], payments: ['Payments', PaymentsTab], disputes: ['Disputes', DisputesTab],
  files: ['Files', ({ ctx }) => html`<${RecordTab} cfg=${FILES} ctx=${ctx} />`], audit: ['Audit', AuditTab], export: ['Export', ExportTab] };
export function Project({ svc, user, pid, back }) {
  const [p, setP] = useState(null), [parts, setParts] = useState([]), [tab, setTab] = useState('overview'), [err, setErr] = useState('');
  useEffect(() => { const { doc, collection, onSnapshot } = svc.fs;
    const a = onSnapshot(doc(svc.db, 'projects', pid), s => setP(s.exists() ? { id: s.id, ...s.data() } : false), e => setErr(e.message));
    const b = onSnapshot(collection(svc.db, 'projects', pid, 'participants'), s => setParts(s.docs.map(d => ({ uid: d.id, ...d.data() }))));
    return () => { a(); b(); }; }, [pid]);
  if (err || p === false) return html`<div class="panel"><button class="btn ghost" onClick=${back}>← Projects</button><p class="err">${err || 'Project not found, or you are not a participant.'}</p></div>`;
  if (!p) return html`<div class="panel"><p class="note">Loading…</p></div>`;
  const role = parts.find(x => x.uid === user.uid)?.role, ctx = { svc, pid, uid: user.uid, role, project: p, parts, canWrite: ['owner', 'contractor', 'client', 'engineer', 'admin'].includes(role) }, Cur = T[tab][1];
  return html`<div><div class="panel"><button class="btn ghost" onClick=${back}>← Projects</button><div class="tabs">${Object.entries(T).map(([k, [l]]) => html`<button key=${k} class=${'tab' + (k === tab ? ' on' : '')} onClick=${() => setTab(k)}>${l}</button>`)}</div></div><${Cur} key=${tab} ctx=${ctx} /></div>`;
}
