import { esc, fmt, label } from '../util.js';
const GROUP = { reported: 'REPORTED (unconfirmed)', submitted: 'SUBMITTED (unconfirmed)', acknowledged: 'ACKNOWLEDGED', received: 'ACKNOWLEDGED', approved: 'APPROVED', accepted: 'APPROVED', paid: 'ACKNOWLEDGED PAID', disputed: 'DISPUTED', rejected: 'REJECTED' };
const tag = (s) => `<b>${esc(GROUP[s] || label(s).toUpperCase())}</b>`;
export function buildReport(x, integ) {
  const p = x.project, c = p.currency, nm = (u) => esc(x.participants.find((q) => q.uid === u)?.displayName || u);
  const sec = (t, rows) => `<h2>${t}</h2>${rows.length ? rows.join('') : '<p><i>None recorded.</i></p>'}`;
  const resp = (r) => (r.responses || []).map((q) => `<li>${esc(label(q.action))} by ${esc(q.byName)} (${esc(q.at)}): ${esc(q.note)}</li>`).join('');
  const item = (r, title, extra = '') => `<div class="i"><p>${tag(r.status)} ${esc(title)}<br><small>Submitted by ${esc(r.createdByName || '')} · ${esc(r.createdAt || '')}</small></p>${extra}<ul>${resp(r)}</ul></div>`;
  return `<!doctype html><meta charset="utf-8"><title>Trailmark export – ${esc(p.title)}</title><style>body{font:14px/1.5 system-ui;max-width:800px;margin:24px auto;padding:0 14px}.i{border-top:1px solid #ddd;padding:6px 0}h2{color:#ff4f1f;margin-top:28px}small{color:#666}</style>
<h1>${esc(p.title)}</h1><p>${esc(p.description)}<br>Status: ${esc(label(p.status))} · Currency ${esc(c)} · Generated ${esc(x.generatedAt)}</p>
<p><small>${esc(x.statusNote)} Integrity: ${esc(integ.algorithm)} ${esc(integ.sha256)} · audit chain ${integ.auditChainOk ? 'intact' : 'BROKEN'} (${integ.auditEvents} events).</small></p>
${sec('Participants', x.participants.map((q) => `<p>${esc(q.displayName)} · ${esc(q.role)} · ${esc(q.status)}</p>`))}
${sec('Agreement versions', x.agreementVersions.sort((a, b) => a.versionNumber - b.versionNumber).map((v) => `<div class="i"><p><b>v${v.versionNumber}</b> ${esc(v.title)}<br><small>hash ${esc(v.hash)} · finalised ${esc(v.finalizedAt)}</small></p><p>Price ${esc(fmt(v.content.contractPrice, v.content.currency))}</p>
 <ul>${x.acceptances.filter((a) => a.versionId === v.id).map((a) => `<li>${esc(a.name)}: ${esc(a.decision)} at ${esc(a.at)}</li>`).join('')}</ul></div>`))}
${sec('Amendments', x.amendments.map((r) => item(r, r.title, `<p>${esc(r.changes)}</p>`)))}
${sec('Milestones', x.milestones.map((r) => item(r, r.title, `<p>${esc(r.criteria)}</p>`)))}
${sec('Progress reports', x.progressReports.map((r) => item(r, 'Progress report', `<p>${esc(r.workCompleted)}</p>`)))}
${sec('Expenses', x.expenses.map((r) => item(r, `${r.description} – ${fmt(r.amount, c)}`)))}
${sec('Invoices', x.invoices.map((r) => item(r, `${r.number} – total ${fmt(r.total, c)}`, `<p>Reported paid ${esc(fmt(r.reportedPaid, c))} · Acknowledged ${esc(fmt(r.acknowledgedPaid, c))} · Disputed ${esc(fmt(r.disputedAmount, c))} · Outstanding ${esc(fmt(r.total - r.acknowledgedPaid, c))}</p><p><small>${nm(r.issuerUid)} → ${nm(r.recipientUid)}</small></p>`)))}
${sec('Payments', x.payments.map((r) => item(r, `${fmt(r.amount, c)} (${r.method}) ref ${r.reference || '-'}`)))}
${sec('Disputes', x.disputes.map((r) => item(r, `${r.reference}: ${r.description}`, r.resolution ? `<p>Resolution: ${esc(r.resolution.description)}</p>` : '')))}
${sec('Attachments', x.attachmentManifest.map((f) => `<p>${esc(f.name)} · ${esc(f.mime)} · ${f.size} bytes · sha256 ${esc(f.sha256)}</p>`))}
${sec('Audit history', x.auditEvents.sort((a, b) => a.seq - b.seq).map((e) => `<p><small>#${e.seq} ${esc(e.atIso)} ${esc(e.type)} by ${nm(e.actorUid)} · ${esc(e.hash)}</small></p>`))}
<script>setTimeout(()=>print(),300)<\/script>`;
}
