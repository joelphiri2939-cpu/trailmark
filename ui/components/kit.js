import React, { useState, useEffect } from 'https://esm.sh/react@18.3.1';
import htm from 'https://esm.sh/htm@3.1.1';
export const html = htm.bind(React.createElement);
export { React, useState, useEffect };
export const fmt = (m, c) => `${((m || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${c || ''}`.trim();
export const toMinor = s => { s = String(s).trim(); if (!/^-?\d{1,13}(\.\d{1,2})?$/.test(s)) return null; const neg = s[0] === '-', [a, b = ''] = s.replace('-', '').split('.'); return (neg ? -1 : 1) * (Number(a) * 100 + Number(b.padEnd(2, '0'))); };
export const when = t => t?.toDate ? t.toDate().toLocaleString() : t ? new Date(t).toLocaleString() : '';
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

export function Field({ f, v, on }) {
  const [k, l, t] = f;
  if (Array.isArray(t)) return html`<select value=${v ?? ''} onChange=${e => on(e.target.value)}>${t.map(o => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return html`<option key=${val} value=${val}>${lab}</option>`; })}</select>`;
  if (t === 'area') return html`<textarea rows="3" placeholder=${l} value=${v ?? ''} onChange=${e => on(e.target.value)} />`;
  if (t === 'date') return html`<label class="note">${l}<input type="date" value=${v ?? ''} onChange=${e => on(e.target.value)} /></label>`;
  return html`<input placeholder=${l} inputMode=${t === 'money' || t === 'num' ? 'decimal' : 'text'} value=${v ?? ''} onChange=${e => on(e.target.value)} />`;
}
export function Attach({ r, ctx }) {
  return (r.fileIds || r.evidenceFileIds || []).length ? html`<div>${(r.fileIds || r.evidenceFileIds).map(id => html`<button key=${id} class="btn ghost" onClick=${() => ctx.svc.download(ctx.pid, id).catch(e => alert(e.message))}>Attachment</button>`)}</div>` : null;
}

// Generic form + live list + pending-queue view used by every feature tab.
export function RecordTab({ cfg, ctx }) {
  const { svc, pid } = ctx, [rows, setRows] = useState([]), [pend, setPend] = useState([]), [v, setV] = useState({}), [files, setFiles] = useState([]), [msg, setMsg] = useState('');
  const show = cfg.listIf ? cfg.listIf(ctx) : true, fields = typeof cfg.fields === 'function' ? cfg.fields(ctx) : cfg.fields;
  useEffect(() => {
    if (!show) return;
    const { collection, query, orderBy, onSnapshot } = svc.fs, [of, dir] = cfg.order || ['createdAt', 'desc'];
    return onSnapshot(query(collection(svc.db, 'projects', pid, cfg.coll), orderBy(of, dir)), s => setRows(s.docs.map(d => ({ id: d.id, ...d.data() }))), e => setMsg(e.message));
  }, [pid, cfg.coll]);
  useEffect(() => svc.watchQueue(pid, setPend), [pid]);
  const mine = pend.filter(o => (cfg.ops || [cfg.op]).includes(o.type));
  const submit = async () => {
    try {
      const o = {};
      for (const [k, , t] of fields) {
        const x = String(v[k] ?? '').trim(); if (!x) continue;
        if (t === 'money') { const m = toMinor(x); if (m == null) throw new Error('Invalid amount: ' + k); o[k + 'Minor'] = m; }
        else if (t === 'num') { const n = parseInt(x, 10); if (isNaN(n)) throw new Error('Invalid number: ' + k); o[k] = n; } else o[k] = x;
      }
      await svc.enqueue({ type: cfg.op, pid, payload: cfg.build ? cfg.build(o, ctx) : o, files }); setV({}); setFiles([]); setMsg('');
    } catch (e) { setMsg(e.message); }
  };
  const act = async a => { let note; if (a.ask) { note = prompt(a.ask); if (note === null) return; } await svc.enqueue({ type: a.type, pid, payload: { ...a.payload, ...(note ? { note } : {}) } }); };
  const canForm = fields && (cfg.can ? cfg.can(ctx) : ctx.canWrite);
  return html`<div>
   ${canForm && html`<div class="panel"><h2>${cfg.title}</h2>
     ${fields.map(f => html`<${Field} key=${f[0]} f=${f} v=${v[f[0]]} on=${x => setV({ ...v, [f[0]]: x })} />`)}
     ${cfg.files !== false && html`<input type="file" multiple accept=${ACCEPT} onChange=${e => setFiles([...e.target.files])} />`}
     <button class="btn" onClick=${submit}>${cfg.submit || 'Submit'}</button><p class="err">${msg}</p></div>`}
   ${show && html`<div class="panel"><h2>${cfg.list || cfg.title}</h2>
     ${mine.map(o => html`<div class="ev pend" key=${o.opId}><span class="tag">${o.type} · ${o.status === 'failed' ? 'Failed' : 'Pending sync — stored on this device'}</span>
       ${o.error && html`<div class="err">${o.error}</div>`}<small>${when(o.createdAt)}${o.files?.length ? ` · ${o.files.length} file(s)` : ''}</small>
       <button class="btn ghost" onClick=${() => svc.retryOp(o.opId)}>Retry</button> <button class="btn ghost" onClick=${() => svc.discardOp(o.opId)}>Discard</button></div>`)}
     ${rows.map(r => html`<div class="ev" key=${r.id}><span class="tag">${cfg.status ? cfg.status(r) : r.status || r.reviewStatus || ''}</span>${cfg.view(r, ctx)}<${Attach} r=${r} ctx=${ctx} />
       <small>${when(r.createdAt)} · Synced</small><div>${(cfg.acts?.(r, ctx) || []).map(a => html`<button class="btn ghost" key=${a.l} onClick=${() => act(a)}>${a.l}</button>`)}</div></div>`)}
     ${!rows.length && !mine.length && html`<p class="note">Nothing recorded yet.</p>`}${msg && !canForm && html`<p class="err">${msg}</p>`}</div>`}
  </div>`;
}
export const respActs = (kind, list, who) => (r, c) => (r[who] === c.uid || !c.canWrite) ? [] : list.map(([l, action, ask]) => ({ l, type: 'respond', payload: { kind, id: r.id, action }, ask }));
