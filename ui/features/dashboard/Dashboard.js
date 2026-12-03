import { html, useState, useEffect, Field, when } from '../../components/kit.js';
const NEW = [['title', 'Project title'], ['description', 'Description and scope', 'area'], ['category', 'Category (e.g. Steel fabrication)'], ['location', 'Location'], ['currency', 'Currency', ['ZMW', 'USD', 'EUR', 'GBP']], ['startDate', 'Proposed start', 'date'], ['targetEndDate', 'Expected completion', 'date']];
function Sms({ svc, user }) {
  const [u, setU] = useState({}), [phone, setPhone] = useState(''), [code, setCode] = useState(''), [sent, setSent] = useState(false), [m, setM] = useState('');
  useEffect(() => svc.fs.onSnapshot(svc.fs.doc(svc.db, 'users', user.uid), s => setU(s.data() || {})), []);
  const post = async (path, body, ok) => { try { await svc.call(path, body); setM(ok); return true; } catch (e) { setM(e.message); } };
  return html`<div class="panel"><h2>SMS notifications</h2>
   ${u.phoneVerified ? html`<p>Sending to <b>${u.phone}</b> · ${u.smsOptIn ? 'On' : 'Off'} <button class="btn ghost" onClick=${() => post('/api/phone/optin', { on: !u.smsOptIn }, 'Updated')}>${u.smsOptIn ? 'Turn off' : 'Turn on'}</button></p>`
     : html`<input placeholder="Phone (e.g. 0977 123456)" value=${phone} onChange=${e => setPhone(e.target.value)} /><button class="btn" onClick=${async () => setSent(await post('/api/phone/start', { phone }, 'Code sent'))}>Send code</button>
       ${sent && html`<input placeholder="6-digit code" value=${code} onChange=${e => setCode(e.target.value)} /><button class="btn" onClick=${() => post('/api/phone/verify', { code }, 'Verified')}>Verify</button>`}`}
   <p class="note">${m} Messages are short and generic; details stay in the app. Reply STOP to opt out.</p></div>`;
}
export function Dashboard({ svc, user, open }) {
  const [rows, setRows] = useState(null), [inv, setInv] = useState([]), [notes, setNotes] = useState([]), [pend, setPend] = useState([]), [v, setV] = useState({ currency: 'ZMW' }), [msg, setMsg] = useState('');
  useEffect(() => svc.watchQueue('*', setPend), []);
  useEffect(() => { const { collection, query, orderBy, limit, onSnapshot } = svc.fs;
    return onSnapshot(query(collection(svc.db, 'users', user.uid, 'notifications'), orderBy('createdAt', 'desc'), limit(10)), s => setNotes(s.docs.map(d => ({ id: d.id, ...d.data() })))); }, []);
  const load = async () => {
    try { const { collectionGroup, query, where, getDocs, getDoc } = svc.fs;
      const s = await getDocs(query(collectionGroup(svc.db, 'participants'), where('uid', '==', user.uid)));
      setRows((await Promise.all(s.docs.map(async m => { const p = await getDoc(m.ref.parent.parent); return p.exists() ? { id: p.id, ...p.data(), role: m.data().role } : null; }))).filter(Boolean)); }
    catch (e) { setMsg(e.message); setRows([]); }
    try { setInv((await svc.call('/api/invites', {})).invites); } catch {}
  };
  useEffect(() => { load(); }, [pend.length]);
  const create = async () => { if (!v.title?.trim()) return setMsg('Enter a title'); try { await svc.enqueue({ type: 'createProject', pid: null, payload: Object.fromEntries(Object.entries(v).filter(([, x]) => x)) }); setV({ currency: 'ZMW' }); setMsg(''); } catch (e) { setMsg(e.message); } };
  const answer = async (i, accept) => { try { await svc.exec('respondInvite', i.pid, { invId: i.id, accept }); load(); } catch (e) { setMsg(e.message); } };
  return html`<div>
   <div class="panel"><h2>New project</h2>${NEW.map(f => html`<${Field} key=${f[0]} f=${f} v=${v[f[0]]} on=${x => setV({ ...v, [f[0]]: x })} />`)}<button class="btn" onClick=${create}>Create project</button><p class="err">${msg}</p></div>
   ${inv.length > 0 && html`<div class="panel"><h2>Invitations</h2>${inv.map(i => html`<div class="proj" key=${i.id}><div><b>${i.title}</b><br /><span class="note">Role: ${i.role}</span></div><span><button class="btn" onClick=${() => answer(i, true)}>Accept</button> <button class="btn ghost" onClick=${() => answer(i, false)}>Decline</button></span></div>`)}</div>`}
   <div class="panel"><h2>Your projects</h2>
    ${pend.filter(o => o.type === 'createProject').map(o => html`<div class="proj" key=${o.opId}><b>${o.payload.title}</b><span class="tag">${o.status === 'failed' ? 'Failed: ' + o.error : 'Pending sync — stored on this device'}</span></div>`)}
    ${rows === null ? html`<p class="note">Loading…</p>` : rows.map(p => html`<div class="proj" key=${p.id} onClick=${() => open(p.id)}><div><b>${p.title}</b><br /><span class="note">${p.currency} · ${p.role}</span></div><span class="tag">${p.status}</span></div>`)}
    ${rows?.length === 0 && !pend.length && html`<p class="note">No projects yet.</p>`}</div>
   <div class="panel"><h2>Notifications</h2>${notes.map(n => html`<div class="ev" key=${n.id} style=${{ opacity: n.read ? .5 : 1 }}>${n.text}<small>${when(n.createdAt)} ${!n.read && html`<a href="#" onClick=${e => { e.preventDefault(); svc.fs.updateDoc(svc.fs.doc(svc.db, 'users', user.uid, 'notifications', n.id), { read: true }); }}>mark read</a>`}</small></div>`)}${!notes.length && html`<p class="note">No notifications.</p>`}</div>
   <${Sms} svc=${svc} user=${user} /></div>`;
}
