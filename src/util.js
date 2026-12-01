const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(s);
const val = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(val).join('') : v === false || v == null ? '' : esc(v));
export const html = (st, ...v) => new Raw(st.reduce((a, s, i) => a + s + (i < v.length ? val(v[i]) : ''), ''));
export const mount = (el, r) => { el.innerHTML = r instanceof Raw ? r.s : esc(r); };
export const uuid = () => crypto.randomUUID();
export const $ = (s, r = document) => r.querySelector(s);
export const H = {}; // click handlers by data-act
export const F = {}; // submit handlers by data-form

const DEC = { JPY: 0, UGX: 0, RWF: 0, XAF: 0, XOF: 0, KRW: 0 };
export const dec = (c) => DEC[c] ?? 2;
export function toMinor(s, cur) {
  const d = dec(cur), t = String(s ?? '').trim().replace(/,/g, '');
  if (!(d ? new RegExp(`^\\d+(\\.\\d{1,${d}})?$`) : /^\d+$/).test(t)) throw new Error('Enter a valid amount, e.g. 1250.50');
  const [a, b = ''] = t.split('.');
  return Number(a + b.padEnd(d, '0'));
}
export function fmt(n, cur) {
  const d = dec(cur), neg = n < 0, s = String(Math.abs(n || 0)).padStart(d + 1, '0');
  return `${neg ? '-' : ''}${cur} ${s.slice(0, s.length - d).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${d ? '.' + s.slice(-d) : ''}`;
}
export const when = (t) => { const d = t?.toDate ? t.toDate() : t ? new Date(t) : null; return d ? d.toLocaleString() : '—'; };
export const label = (s) => String(s || '').replace(/_/g, ' ');
export const sha256File = async (blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('');
export const toast = (m, bad) => { const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = m; document.body.append(t); setTimeout(() => t.remove(), 4500); };
const CAT = { reported: 'warn', submitted: 'warn', pending_acceptance: 'warn', awaiting_response: 'warn', under_review: 'warn', acknowledged: 'info', received: 'info', approved: 'ok', accepted: 'ok', effective: 'ok', paid: 'ok', completed: 'ok', resolved: 'ok', disputed: 'bad', rejected: 'bad', open: 'bad', reversed: 'bad', unresolved: 'bad' };
export const badge = (s) => html`<span class="badge ${CAT[s] || ''}">${label(s)}</span>`;
