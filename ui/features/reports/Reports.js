import { html, useState, RecordTab, respActs, when } from '../../components/kit.js';
const PROG = { coll: 'progressReports', title: 'Submit progress report', list: 'Progress reports', op: 'progress', ops: ['progress', 'respond'],
  fields: [['completed', 'Work completed', 'area'], ['inProgress', 'Work in progress', 'area'], ['remaining', 'Work remaining', 'area'], ['delays', 'Delays', 'area'], ['problems', 'Problems encountered', 'area'], ['materialsUsed', 'Materials used', 'area'], ['nextSteps', 'Next steps', 'area']],
  view: r => html`<div>${[['completed', 'Completed'], ['inProgress', 'In progress'], ['remaining', 'Remaining'], ['delays', 'Delays'], ['problems', 'Problems'], ['materialsUsed', 'Materials'], ['nextSteps', 'Next steps']].filter(([k]) => r[k]).map(([k, l]) => html`<div key=${k}><b>${l}:</b> ${r[k]}</div>`)}</div>`,
  acts: respActs('progress', [['Acknowledge', 'acknowledge'], ['Reject', 'reject', 'Reason'], ['Dispute', 'dispute', 'Reason']], 'authorUid') };
const AUDIT = { coll: 'auditEvents', order: ['occurredAtMs', 'desc'], title: 'Activity and audit history', status: r => r.type,
  view: r => html`<div class="note">by ${r.actorUid}${r.targetId ? ' · ' + r.targetId : ''}</div><small>hash ${r.hash}<br />prev ${r.previousHash || '—'}</small>` };
export const ProgressTab = ({ ctx }) => html`<${RecordTab} cfg=${PROG} ctx=${ctx} />`;
export const AuditTab = ({ ctx }) => html`<${RecordTab} cfg=${AUDIT} ctx=${ctx} />`;
export function ExportTab({ ctx }) {
  const [m, setM] = useState('');
  const go = async () => { try { setM('Preparing…'); const b = await ctx.svc.exec('exportProject', ctx.pid, {}), a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' })); a.download = `trailmark-${ctx.pid}.json`; a.click();
    setM(`Exported ${when(b.generatedAt)}. Audit chain ${b.auditChainVerified ? 'verified' : 'FAILED verification'}; ${b.agreementVersions.filter(v => !v.hashVerified).length} agreement hash mismatches.`); } catch (e) { setM(e.message); } };
  return html`<div class="panel"><h2>Export project record</h2><p class="note">A structured JSON export with integrity checks and attachment checksums. Each record keeps its own status (submitted, acknowledged, approved, disputed). It is not a court-certified document. Requires a connection.</p><button class="btn" onClick=${go}>Download JSON export</button><p>${m}</p></div>`;
}
