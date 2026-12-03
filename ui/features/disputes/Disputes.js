import { html, RecordTab, fmt } from '../../components/kit.js';
const CFG = { coll: 'disputes', title: 'Raise a dispute', list: 'Disputes', op: 'dispute', ops: ['dispute', 'disputeRespond'],
  fields: [['subject', 'Subject'], ['description', 'What is disputed?', 'area'], ['reason', 'Reason', 'area'], ['amount', 'Amount involved (optional)', 'money'], ['targetType', 'Related to', ['event', 'agreement', 'milestone', 'progress', 'expense', 'invoice', 'payment']], ['targetId', 'Related record ID (optional)']],
  view: (r, c) => html`<b>${r.ref}: ${r.subject}</b><div>${r.description}</div>${r.amountMinor != null && html`<div>Amount ${fmt(r.amountMinor, c.project.currency)}</div>`}
    ${r.resolution && html`<div class="note"><b>Resolution:</b> ${r.resolution.description}</div>`}`,
  acts: (r, c) => ['resolved', 'withdrawn'].includes(r.status) || !c.canWrite ? [] : [
    { l: 'Respond', type: 'disputeRespond', payload: { id: r.id, action: 'respond' }, ask: 'Your response' },
    { l: 'Record resolution', type: 'disputeRespond', payload: { id: r.id, action: 'resolve' }, ask: 'Agreed outcome' },
    { l: 'Mark unresolved', type: 'disputeRespond', payload: { id: r.id, action: 'unresolved' } },
    ...(r.openedBy === c.uid ? [{ l: 'Withdraw', type: 'disputeRespond', payload: { id: r.id, action: 'withdraw' } }] : [])] };
export const DisputesTab = ({ ctx }) => html`<${RecordTab} cfg=${CFG} ctx=${ctx} />`;
