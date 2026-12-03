import { html, RecordTab, fmt } from '../../components/kit.js';
const AGR = [['title', 'Agreement title'], ['scope', 'Project scope', 'area'], ['work', 'Work description', 'area'], ['materials', 'Materials and responsibilities', 'area'], ['price', 'Contract price', 'money'],
  ['paymentTerms', 'Payment arrangement', 'area'], ['deposit', 'Deposit requirements'], ['deadlines', 'Milestones and deadlines', 'area'], ['completion', 'Completion requirements', 'area'],
  ['inspection', 'Inspection and approval process', 'area'], ['variation', 'Variation / change procedure', 'area'], ['delay', 'Delay procedure', 'area'],
  ['disputeProcedure', 'Dispute-resolution procedure', 'area'], ['termination', 'Termination conditions', 'area'], ['other', 'Other agreed conditions', 'area'], ['clauses', 'Additional clauses (one per line)', 'area']];
const mgr = c => ['owner', 'admin'].includes(c.role);
const VERSIONS = { coll: 'agreementVersions', order: ['versionNumber', 'desc'], title: 'Propose agreement version', list: 'Agreement versions', op: 'version', ops: ['version', 'acceptVersion'], fields: AGR, files: false, can: mgr, submit: 'Send for acceptance',
  build: ({ clauses, priceMinor, ...rest }) => ({ content: { ...rest, priceMinor: priceMinor ?? 0, clauses: (clauses || '').split('\n').map(s => s.trim()).filter(Boolean) } }),
  view: r => html`<b>v${r.versionNumber}: ${r.content.title}</b><div>Price ${fmt(r.content.priceMinor, r.content.currency)}</div><details><summary>Full terms</summary><pre>${JSON.stringify(r.content, null, 1)}</pre></details><small>SHA-256 ${r.hash}</small>`,
  acts: (r, c) => r.status === 'pending_acceptance' && r.requiredUids.includes(c.uid) ? [{ l: 'Accept this version', type: 'acceptVersion', payload: { versionId: r.id, accept: true } }, { l: 'Reject', type: 'acceptVersion', payload: { versionId: r.id, accept: false } }] : [] };
const AMEND = { coll: 'amendments', title: 'Propose amendment', list: 'Amendments', op: 'amend', ops: ['amend', 'amendRespond'],
  fields: [['title', 'Title'], ['description', 'Description', 'area'], ['reason', 'Reason', 'area'], ['priceDelta', 'Price change (negative to reduce)', 'money'], ['daysDelta', 'Schedule change in days', 'num']],
  can: c => ['owner', 'contractor', 'client', 'engineer'].includes(c.role),
  view: (r, c) => html`<b>${r.title}</b><div>${r.description}</div><div class="note">Reason: ${r.reason}</div><div>Price ${fmt(r.priceDeltaMinor, c.project.currency)} · ${r.daysDelta} days · accepted by ${r.acceptedBy.length}/${r.requiredUids.length}</div>`,
  acts: (r, c) => r.status !== 'submitted' ? [] : r.proposedBy === c.uid ? [{ l: 'Withdraw', type: 'amendRespond', payload: { id: r.id, action: 'withdraw' } }]
    : r.requiredUids.includes(c.uid) && !r.acceptedBy.includes(c.uid) ? [{ l: 'Accept', type: 'amendRespond', payload: { id: r.id, action: 'accept' } }, { l: 'Reject', type: 'amendRespond', payload: { id: r.id, action: 'reject' }, ask: 'Reason' }] : [] };
export const AgreementTab = ({ ctx }) => html`<${RecordTab} cfg=${VERSIONS} ctx=${ctx} />`;
export const AmendmentTab = ({ ctx }) => html`<${RecordTab} cfg=${AMEND} ctx=${ctx} />`;
