import { html, useState } from '../../components/kit.js';
const B = [['4%', 90, 190, '#3a3f48'], ['30%', 70, 210, '#e8e2d6'], ['62%', 80, 140, '#d8d2c6'], ['82%', 110, 170, '#b5472b']];
export function Landing({ open }) {
  return html`<div>
   <nav><div class="logo">TRAILMARK ⌁</div><div class="navl"><a href="#how">How it works</a><a href="#principles">Principles</a></div><button class="navr" onClick=${open}>Sign in</button></nav>
   <section class="hero"><div class="wrap"><h1>Get ready for the new Dynamic Workplace</h1><p>Every agreement, update, invoice and payment — recorded fairly for both sides.</p><button class="btn" onClick=${open}>Get started →</button></div>
    <div class="city">${B.map(([l, w, h, c]) => html`<div key=${l} class="bld" style=${{ left: l, width: w, height: h, background: c }} />`)}
     <div class="chip" style=${{ left: '12%', bottom: 120 }}>Agreement Accepted</div><div class="chip" style=${{ left: '42%', bottom: 70 }}>Milestone Submitted</div><div class="chip" style=${{ right: '6%', bottom: 30 }}>Invoice Submitted</div>
     <div class="bush" style=${{ left: -20, width: 150, height: 110 }} /><div class="bush" style=${{ left: '36%', width: 120, height: 90, background: '#3d8442' }} /><div class="bush" style=${{ right: -10, width: 170, height: 100 }} /></div></section>
   <section class="sec" id="how"><div class="wrap"><div class="eyebrow">Features</div><h2>Get everything you need to make every engagement work for everyone</h2>
    <div class="cols">${[['01.', 'Agree on Terms', 'Versioned agreements each party accepts individually. Changes become amendments, never silent edits.'], ['02.', 'Manage the day-to-day', 'Progress reports, evidence, expenses and invoices — each recorded with who, what and when.'], ['03.', 'Settle with confidence', 'Payments and disputes tracked openly, and the full record can be exported.']]
      .map(([n, t, d]) => html`<div class="col" key=${n}><div class="n">${n}</div><h3>${t}</h3><p>${d}</p></div>`)}</div></div></section>
   <div class="band"><div class="blk" style=${{ left: '20%' }} /><div class="blk" style=${{ right: '20%', background: '#2f8fc4' }} /><div class="desk" /></div>
   <section class="sec" id="principles"><div class="wrap stories"><div><h2>Fair by design</h2></div>
    <div><p>Submitted, acknowledged, approved and disputed are different things. Trailmark keeps them separate.</p><button class="btn" onClick=${open}>Create an account →</button></div>
    <div><p class="q">No party can secretly rewrite a signed agreement, erase evidence or alter payment history. Trailmark records agreements and activity; it is not legal advice and does not hold funds.</p></div></div></section></div>`;
}
export function AuthModal({ svc, close }) {
  const [reg, setReg] = useState(false), [f, setF] = useState({}), [msg, setMsg] = useState(''), set = k => e => setF({ ...f, [k]: e.target.value });
  const go = async () => { try { setMsg('Working…'); reg ? await svc.auth.register(f.name, f.email, f.pw) : await svc.auth.signIn(f.email, f.pw); } catch (e) { setMsg(String(e.code || e.message).replace('auth/', '').replace(/-/g, ' ')); } };
  const reset = async () => { try { await svc.auth.reset(f.email); setMsg('If that account exists, a reset email was sent.'); } catch (e) { setMsg(e.code || e.message); } };
  return html`<div id="modal" onClick=${e => e.target.id === 'modal' && close()}><div class="panel"><h2>${reg ? 'Create account' : 'Sign in'}</h2>
   ${reg && html`<input placeholder="Full name" value=${f.name || ''} onChange=${set('name')} />`}
   <input type="email" placeholder="Email" autoComplete="email" value=${f.email || ''} onChange=${set('email')} />
   <input type="password" placeholder="Password (8+ characters)" autoComplete=${reg ? 'new-password' : 'current-password'} value=${f.pw || ''} onChange=${set('pw')} />
   <button class="btn" onClick=${go}>${reg ? 'Create account' : 'Sign in'}</button> <button class="btn ghost" onClick=${() => setReg(!reg)}>${reg ? 'I have an account' : 'Create account'}</button>
   ${!reg && html`<p><a href="#" onClick=${e => { e.preventDefault(); reset(); }}>Forgot password?</a></p>`}<p class="err">${msg}</p></div></div>`;
}
export function Verify({ svc, user }) {
  const [m, setM] = useState('');
  return html`<div class="panel"><h2>Verify your email</h2><p>We sent a link to <b>${user.email}</b>. Records can only be created by verified accounts.</p>
   <button class="btn" onClick=${async () => { await svc.auth.reload(); setM('Not verified yet.'); }}>I’ve verified</button> <button class="btn ghost" onClick=${async () => { await svc.auth.resend(); setM('Sent.'); }}>Resend email</button><p class="note">${m}</p></div>`;
}
