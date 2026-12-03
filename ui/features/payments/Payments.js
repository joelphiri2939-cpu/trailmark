import { html, RecordTab, fmt, toMinor, respActs } from '../../components/kit.js';
const CATS = ['Raw materials', 'Transport', 'Labour', 'Equipment hire', 'Fuel', 'Accommodation', 'Other'];
const today = () => new Date().toISOString().slice(0, 10);
const EXP = { coll: 'expenses', title: 'Record expense', list: 'Expenses', op: 'expense', ops: ['expense', 'respond'],
  fields: [['description', 'Description'], ['category', 'Category', CATS], ['amount', 'Amount', 'money'], ['purchaseDate', 'Purchase date', 'date'], ['supplier', 'Supplier'], ['notes', 'Notes', 'area']],
  view: r => html`<b>${r.description}</b><div>${fmt(r.amountMinor, r.currency)} · ${r.category} · ${r.purchaseDate}</div>`,
  acts: respActs('expense', [['Acknowledge', 'acknowledge'], ['Approve', 'approve'], ['Dispute', 'dispute', 'Reason']], 'authorUid') };
const INV = { coll: 'invoices', title: 'Issue invoice', list: 'Invoices', op: 'invoice', ops: ['invoice', 'respond'], can: c => ['owner', 'contractor', 'admin'].includes(c.role),
  fields: c => [['number', 'Invoice number (letters, digits, - . _)'], ['issueDate', 'Issue date', 'date'], ['dueDate', 'Due date', 'date'], ['recipientUid', 'Recipient', [['', '— recipient —'], ...c.parts.filter(p => p.uid !== c.uid && p.status === 'active').map(p => [p.uid, p.name || p.uid])]],
    ['items', 'Line items, one per line: description | quantity | unit price', 'area'], ['tax', 'Tax amount (optional)', 'money'], ['description', 'Description', 'area'], ['paymentInstructions', 'Payment instructions', 'area'], ['corrects', 'Corrects invoice ID (optional, e.g. inv-001)']],
  build: (o, c) => { if (!o.issueDate) o.issueDate = today();
    const items = (o.items || '').split('\n').filter(l => l.trim()).map(l => { const [description, qty, price] = l.split('|').map(s => s.trim()), unitMinor = toMinor(price ?? ''); if (!description || !qty || unitMinor == null) throw new Error('Line items must look like: Steel plate | 2 | 150.00'); return { description, qty, unitMinor }; });
    const { items: _, ...rest } = o; return { ...rest, items }; },
  view: (r, c) => { const late = r.dueDate && r.dueDate < today() && ['submitted', 'received', 'under_review', 'accepted', 'part_paid'].includes(r.status);
    return html`<b>#${r.number}</b> ${late && html`<span class="err">OVERDUE</span>`}<div>Total ${fmt(r.totalMinor, r.currency)} · due ${r.dueDate || '—'}</div>
     <div class="note">Reported paid ${fmt(r.reportedMinor, r.currency)} · Acknowledged ${fmt(r.acknowledgedMinor, r.currency)} · Disputed ${fmt(r.disputedMinor, r.currency)} · Outstanding ${fmt(r.outstandingMinor, r.currency)}</div>
     <details><summary>Items</summary>${r.items.map((i, n) => html`<div key=${n}>${i.description} × ${i.qtyMilli / 1000} @ ${fmt(i.unitMinor)} = ${fmt(i.lineMinor)}</div>`)}</details><small>ID ${r.id}</small>`; },
  acts: respActs('invoice', [['Received', 'receive'], ['Under review', 'review'], ['Accept', 'accept'], ['Reject', 'reject', 'Reason'], ['Dispute', 'dispute', 'Reason']], 'issuerUid') };
const PAY = { coll: 'payments', title: 'Report payment', list: 'Payments', op: 'payment', ops: ['payment', 'respond'],
  fields: [['amount', 'Amount paid', 'money'], ['paymentDate', 'Payment date', 'date'], ['method', 'Method (bank, mobile money, cash…)'], ['reference', 'Transaction reference'], ['invoiceNumber', 'Invoice number (optional)'], ['notes', 'Notes', 'area']],
  build: ({ invoiceNumber, ...o }) => ({ ...o, ...(invoiceNumber ? { invoiceId: 'inv-' + invoiceNumber } : {}) }),
  view: r => html`<b>${fmt(r.amountMinor, r.currency)}</b><div>${r.method || ''} ${r.reference ? '· ref ' + r.reference : ''} ${r.invoiceId ? '· ' + r.invoiceId : ''}</div><div class="note">Reported by the payer; not verified by Trailmark.</div>`,
  acts: respActs('payment', [['Acknowledge receipt', 'acknowledge'], ['Dispute', 'dispute', 'Reason']], 'reportedBy') };
export const ExpensesTab = ({ ctx }) => html`<${RecordTab} cfg=${EXP} ctx=${ctx} />`;
export const InvoicesTab = ({ ctx }) => html`<${RecordTab} cfg=${INV} ctx=${ctx} />`;
export const PaymentsTab = ({ ctx }) => html`<${RecordTab} cfg=${PAY} ctx=${ctx} />`;
