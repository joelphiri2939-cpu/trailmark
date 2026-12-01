import './styles/main.css';
import { auth } from './config/firebase.js';
import { register, login, resetPassword, resendVerification, logout, onUser } from './auth/auth.js';
import { html, mount, $, H, F, toast } from './util.js';
import { PUBLIC, authPage } from './pages/public.js';
import * as A from './pages/app.js';
import { showProject, leaveProject } from './pages/project.js';
import { startSync, pendingCount, syncAll } from './offline/sync.js';

let user, booted = false;
const root = $('#root');

async function updateBar() {
  const el = $('#syncinfo'); if (!el || !auth.currentUser) return;
  const n = await pendingCount(auth.currentUser.uid);
  el.innerHTML = `${navigator.onLine ? 'Online' : 'Offline'} · <a href="#/app/sync" style="color:#fff">${n} pending</a>`;
}
async function shell() {
  if ($('#view')) return updateBar();
  mount(root, html`<div class="bar"><a href="#/app" class="blogo">TRAILMARK</a><span class="sync" id="syncinfo"></span>
    <span><button data-act="syncnow">Sync</button> <button data-act="logout">Log out</button></span></div>
    <div class="appnav"><a href="#/app">Dashboard</a><a href="#/app/new">New project</a><a href="#/app/notifications">Notifications</a><a href="#/app/orgs">Organisations</a><a href="#/app/profile">Profile</a><a href="#/app/settings">Settings</a></div>
    <div id="view"></div>`);
  return updateBar();
}
async function route() {
  const h = location.hash.replace(/^#\/?/, ''), parts = h.split('/');
  leaveProjectIfNeeded(parts);
  if (!user) {
    if (parts[0] === 'app') return (location.hash = '#/login');
    if (['login', 'register', 'reset'].includes(parts[0])) return mount(root, authPage(parts[0]));
    return mount(root, (PUBLIC[parts[0]] || PUBLIC[''])());
  }
  if (parts[0] !== 'app') return (location.hash = '#/app');
  await shell();
  const v = $('#view');
  const [, a, b, c] = parts;
  try {
    if (!a) return A.dashboard(v);
    if (a === 'new') return A.newProject(v);
    if (a === 'notifications') return A.notifications(v);
    if (a === 'orgs') return A.orgs(v);
    if (a === 'profile') return A.profile(v);
    if (a === 'sync') return A.syncPage(v);
    if (a === 'settings') return A.settings(v);
    if (a === 'p' && b) return showProject(b, c || 'overview', v);
    mount(v, html`<p class="panel">Page not found.</p>`);
  } catch (e) { toast(e.message, true); }
}
let lastPid = null;
function leaveProjectIfNeeded(p) { if (!(p[0] === 'app' && p[1] === 'p')) leaveProject(); }
addEventListener('hashchange', route);
addEventListener('tm-sync', () => user && updateBar());
addEventListener('online', () => user && updateBar());
addEventListener('offline', () => user && updateBar());

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]'); if (!t || !H[t.dataset.act]) return;
  try { await H[t.dataset.act](t, e); } catch (err) { toast(err.message || 'Something went wrong', true); }
});
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-form]'); if (!f || !F[f.dataset.form]) return;
  e.preventDefault(); const b = f.querySelector('button:not([type=button])'); b && (b.disabled = true);
  try { await F[f.dataset.form](f, e); } catch (err) { const el = f.querySelector('.err'); el ? ((el.className = 'err'), (el.textContent = err.message)) : toast(err.message, true); }
  finally { b && (b.disabled = false); }
});
H.logout = async () => {
  const n = await pendingCount(auth.currentUser.uid);
  if (n && !confirm(`${n} item(s) exist only on this device and have not synced. Signing out does not delete them, but clearing browser data would. Sign out anyway?`)) return;
  await logout();
};
H.syncnow = async () => { const r = await syncAll({ force: true }); toast(r.offline ? 'Server not reachable' : r.skipped ? r.reason || 'Nothing to sync' : `Synced ${r.synced}, failed ${r.failed}`); };
H.resend = () => resendVerification().then(() => toast('Verification email sent')).catch(() => toast('Could not send email', true));
F.auth = async (f) => {
  const m = f.dataset.mode, email = f.email.value.trim();
  if (m === 'register') { await register({ name: f.name.value.trim(), email, password: f.password.value, country: f.country.value.trim() }); }
  else if (m === 'reset') { await resetPassword(email); const e = f.querySelector('.err'); e.className = 'ok'; e.textContent = 'If that account exists, a reset email was sent.'; }
  else await login(email, f.password.value);
};
onUser((u) => { user = u; if (u && !booted) { booted = true; startSync(); } if (!u) { booted = false; root.innerHTML = ''; location.hash = location.hash.startsWith('#/app') ? '#/login' : location.hash; } route(); });
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js');
