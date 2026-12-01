// Declarative definitions for record types: form fields, display, and which actions each party may take.
// (The server enforces every rule again; these only decide which buttons to show.)
const CATS = ['raw_materials', 'transport', 'labour', 'equipment_hire', 'fuel', 'accommodation', 'other'];
export const REC = {
  progress: { label: 'Progress reports', col: 'progressReports', queue: true, fields: [
    ['workCompleted', 'Work completed', 'textarea'], ['inProgress', 'Work in progress', 'textarea'], ['remaining', 'Work remaining', 'textarea'], ['delays', 'Delays', 'textarea'],
    ['problems', 'Problems encountered', 'textarea'], ['materials', 'Materials used', 'textarea'], ['nextSteps', 'Next steps', 'textarea'], ['files', 'Photos / documents', 'files']],
    actions: [['acknowledge', 'Acknowledge', null, 'other'], ['comment', 'Comment', null, 'any', true]] },
  expense: { label: 'Expenses', col: 'expenses', queue: true, fields: [
    ['description', 'Description', 'text', true], ['category', 'Category', 'select', true, CATS], ['amount', 'Amount', 'money', true], ['purchaseDate', 'Purchase date', 'date', true],
    ['supplier', 'Supplier', 'text'], ['paidBy', 'Paid by', 'text'], ['milestoneId', 'Milestone', 'milestone'], ['notes', 'Notes', 'textarea'], ['files', 'Receipt', 'files']],
    actions: [['acknowledge', 'Acknowledge', ['submitted'], 'other'], ['approve', 'Approve', ['submitted', 'acknowledged'], 'other'], ['dispute', 'Dispute', ['submitted', 'acknowledged', 'approved'], 'other', true]] },
  milestone: { label: 'Milestones', col: 'milestones', queue: false, fields: [
    ['title', 'Title', 'text', true], ['description', 'Description', 'textarea'], ['expectedDate', 'Expected completion', 'date', true], ['responsibleUid', 'Responsible party', 'participant', true],
    ['amount', 'Amount (optional)', 'money'], ['criteria', 'Completion criteria', 'textarea', true]],
    actions: [['start', 'Start work', ['not_started'], 'responsible'], ['submit', 'Submit for inspection', ['in_progress', 'rejected'], 'responsible', false, true],
      ['acknowledge', 'Acknowledge receipt', ['submitted_for_inspection'], 'reviewer'], ['approve', 'Approve', ['submitted_for_inspection'], 'reviewer'], ['reject', 'Reject', ['submitted_for_inspection'], 'reviewer', true],
      ['request_info', 'Request info', ['submitted_for_inspection'], 'reviewer', true], ['dispute', 'Dispute', ['submitted_for_inspection', 'approved'], 'reviewer', true], ['complete', 'Mark completed', ['approved'], 'reviewer']] },
  amendment: { label: 'Amendments', col: 'amendments', queue: false, fields: [
    ['title', 'Title', 'text', true], ['description', 'Description', 'textarea', true], ['reason', 'Reason', 'textarea', true], ['changes', 'Proposed changes', 'textarea', true],
    ['financialImpact', 'Financial impact (+/-)', 'signedmoney'], ['scheduleImpactDays', 'Schedule impact (days, +/-)', 'number'], ['files', 'Attachments', 'files']],
    actions: [['review', 'Start review', ['submitted'], 'other'], ['accept', 'Accept', ['submitted', 'under_review'], 'other'], ['reject', 'Reject', ['submitted', 'under_review'], 'other', true], ['withdraw', 'Withdraw', ['submitted', 'under_review'], 'creator']] },
  invoice: { label: 'Invoices', col: 'invoices', queue: true, fields: [
    ['number', 'Invoice number', 'text', true], ['recipientUid', 'Recipient', 'participant', true], ['issueDate', 'Issue date', 'date', true], ['dueDate', 'Due date', 'date', true], ['description', 'Description', 'textarea'],
    ['lineItems', 'Line items (one per line: description | quantity | unit price)', 'textarea', true], ['taxPct', 'Tax % (optional)', 'text'], ['paymentInstructions', 'Payment instructions', 'textarea'],
    ['corrects', 'Corrects invoice (optional)', 'invoiceSel'], ['files', 'Supporting documents', 'files'], ['submit', 'Submit to recipient now (otherwise saved as draft)', 'checkbox']],
    actions: [['submit', 'Submit', ['draft'], 'issuer'], ['receive', 'Mark received', ['submitted'], 'recipient'], ['review', 'Under review', ['submitted', 'received'], 'recipient'],
      ['accept', 'Accept', ['submitted', 'received', 'under_review'], 'recipient'], ['reject', 'Reject', ['submitted', 'received', 'under_review'], 'recipient', true],
      ['dispute', 'Dispute', ['submitted', 'received', 'under_review', 'accepted', 'partially_paid'], 'recipient', true]] },
  payment: { label: 'Payments', col: 'payments', queue: true, fields: [
    ['invoiceId', 'Invoice', 'invoiceSel', true], ['amount', 'Amount paid', 'money', true], ['paymentDate', 'Payment date', 'date', true], ['method', 'Payment method', 'text', true],
    ['reference', 'Transaction reference', 'text'], ['notes', 'Notes', 'textarea'], ['files', 'Proof of payment', 'files']],
    actions: [['acknowledge', 'Acknowledge receipt', ['reported'], 'recipient'], ['dispute', 'Dispute', ['reported'], 'recipient', true], ['reverse', 'Reverse / correct', ['reported', 'acknowledged', 'disputed'], 'party', true]] },
  dispute: { label: 'Disputes', col: 'disputes', queue: true, fields: [
    ['relatedType', 'Related to', 'select', true, ['agreement', 'milestone', 'progress', 'expense', 'invoice', 'payment', 'event']], ['relatedId', 'Related record ID', 'text', true],
    ['description', 'Description', 'textarea', true], ['reason', 'Reason', 'textarea', true], ['amount', 'Amount involved (optional)', 'money'], ['files', 'Evidence', 'files']],
    actions: [['respond', 'Respond', ['open', 'awaiting_response', 'under_discussion'], 'any', true], ['resolve', 'Agree resolution', ['open', 'awaiting_response', 'under_discussion'], 'any', true],
      ['unresolved', 'Mark unresolved', ['open', 'awaiting_response', 'under_discussion'], 'any', true], ['withdraw', 'Withdraw', ['open', 'awaiting_response', 'under_discussion'], 'creator']] }
};
export const can = (who, r, uid) => ({ any: true, other: r.createdBy !== uid, creator: r.createdBy === uid, issuer: r.issuerUid === uid, recipient: r.recipientUid === uid,
  responsible: r.responsibleUid === uid, reviewer: r.responsibleUid !== uid, party: r.createdBy === uid || r.recipientUid === uid }[who]);
export const AGR_FIELDS = [['parties', 'Parties and their roles'], ['scope', 'Project scope'], ['workDescription', 'Work description'], ['materials', 'Materials and responsibilities'],
  ['paymentArrangement', 'Payment arrangement'], ['deposit', 'Deposit requirements'], ['milestonesText', 'Milestones'], ['deadlines', 'Expected deadlines'], ['completionRequirements', 'Completion requirements'],
  ['inspection', 'Inspection and approval process'], ['variationProcedure', 'Variation / change procedure'], ['delayProcedure', 'Delay procedure'], ['disputeProcedure', 'Dispute-resolution procedure'],
  ['termination', 'Termination conditions'], ['otherConditions', 'Other agreed conditions']];
