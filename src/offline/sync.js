import { auth, callFn } from '../config/firebase.js';
import { dbPut, dbAll, dbDel, dbGet, isQuota } from './db.js';
import { uuid, sha256File } from '../util.js';
import { uploadFile, checkFile } from '../files.js';

const TRANSIENT = ['functions/unavailable', 'functions/internal', 'functions/deadline-exceeded', 'functions/resource-exhausted', 'functions/unknown'];
const CONFLICT = ['functions/failed-precondition', 'functions/aborted', 'functions/already-exists'];
const emit = () => window.dispatchEvent(new Event('tm-sync'));
let running = false;

export const pendingOps = async (uid) => (await dbAll('pending_operations')).filter((o) => !uid || o.uid === uid).sort((a, b) => a.createdAt - b.createdAt);
export const pendingUploads = async (uid) => (await dbAll('pending_uploads')).filter((o) => !uid || o.uid === uid);
export const pendingCount = async (uid) => (await pendingOps(uid)).length + (await pendingUploads(uid)).length;

/** Online: send to server (UI may say "Synced"). Offline/unreachable: queue on device ("Pending sync"). */
export async function submit(name, data, { queueable = false, recordType = '' } = {}) {
  const payload = { ...data, opId: data.opId || uuid() };
  const user = auth.currentUser; if (!user) throw new Error('Sign in required');
  if (navigator.onLine !== false) {
    try { return { synced: true, ...(await callFn(name, payload)) }; }
    catch (e) { if (!(queueable && TRANSIENT.includes(e.code))) throw e; }
  } else if (!queueable) throw new Error('You are offline. This action needs a connection.');
  try {
    await dbPut('pending_operations', { opId: payload.opId, uid: user.uid, projectId: data.projectId || null, name, type: name, recordType, localId: 'local:' + payload.opId, payload,
      createdAt: Date.now(), retryCount: 0, lastAttempt: null, nextAttempt: 0, status: 'pending', error: null });
  } catch (e) { throw new Error(isQuota(e) ? 'Device storage is full. Free space and retry.' : 'Could not store this record on the device.'); }
  emit(); registerBackgroundSync();
  return { synced: false, queued: true, localId: 'local:' + payload.opId };
}
export async function queueUpload(projectId, file) {
  checkFile(file);
  const id = uuid();
  try { await dbPut('pending_uploads', { id, uid: auth.currentUser.uid, projectId, file, name: file.name, mime: file.type, size: file.size, sha256: await sha256File(file), status: 'pending', retryCount: 0, nextAttempt: 0, error: null, createdAt: Date.now() }); }
  catch (e) { throw new Error(isQuota(e) ? 'Not enough device storage to keep this file offline.' : 'Could not store the file on the device.'); }
  emit(); registerBackgroundSync(); return 'local:' + id;
}
export async function discardOp(opId) { await dbDel('pending_operations', opId); emit(); }
export async function discardUpload(id) { await dbDel('pending_uploads', id); emit(); }
export async function editOp(opId, patch) { const o = await dbGet('pending_operations', opId); if (!o || o.status === 'syncing') return; o.payload = { ...o.payload, data: { ...o.payload.data, ...patch } }; o.status = 'pending'; o.error = null; o.nextAttempt = 0; await dbPut('pending_operations', o); emit(); }
export async function retryNow(kind, id) { const s = kind === 'op' ? 'pending_operations' : 'pending_uploads'; const o = await dbGet(s, id); if (o) { Object.assign(o, { status: 'pending', nextAttempt: 0, retryCount: 0, error: null }); await dbPut(s, o); } return syncAll({ force: true }); }

function registerBackgroundSync() { navigator.serviceWorker?.ready.then((r) => r.sync?.register('tm-sync')).catch(() => {}); }
const backoff = (n) => Math.min(300000, 1000 * 2 ** n) + Math.random() * 1000;

async function reachable() { try { await callFn('ping', {}); return true; } catch { return false; } }

export async function syncAll({ force = false } = {}) {
  const user = auth.currentUser;
  if (running || !user) return { skipped: true };
  if (!user.emailVerified) return { skipped: true, reason: 'Verify your email to sync' };
  running = true; emit();
  const res = { synced: 0, failed: 0 };
  try {
    if (!(await reachable())) return { offline: true };
    const map = {};
    for (const u of await pendingUploads(user.uid)) {
      if (u.status === 'failed' && !force) continue;
      if (u.nextAttempt > Date.now() && !force) continue;
      try { map['local:' + u.id] = await uploadFile(u.projectId, u.file, { sha256: u.sha256 }); await dbDel('pending_uploads', u.id); res.synced++; }
      catch (e) { u.retryCount++; u.error = e.message; u.status = e.permanent || u.retryCount >= 8 ? 'failed' : 'pending'; u.nextAttempt = Date.now() + backoff(u.retryCount); await dbPut('pending_uploads', u); res.failed++; }
    }
    for (const o of await pendingOps(user.uid)) {
      if (o.status === 'failed' || o.status === 'conflict') continue;
      if (o.nextAttempt > Date.now() && !force) continue;
      const flat = !o.payload.data; const ids = (flat ? o.payload.fileIds : o.payload.data?.fileIds) || [];
      const stillLocal = ids.some((i) => String(i).startsWith('local:') && !map[i]);
      if (stillLocal) continue; // wait for its file upload
      const nf = ids.map((i) => map[i] || i); const payload = flat ? { ...o.payload, fileIds: nf } : { ...o.payload, data: { ...o.payload.data, fileIds: nf } };
      o.status = 'syncing'; o.lastAttempt = Date.now(); await dbPut('pending_operations', o);
      try { await callFn(o.name, payload); await dbDel('pending_operations', o.opId); res.synced++; }
      catch (e) {
        o.retryCount++; o.error = e.message || 'Failed';
        o.status = CONFLICT.includes(e.code) ? 'conflict' : TRANSIENT.includes(e.code) && o.retryCount < 8 ? 'pending' : 'failed';
        o.nextAttempt = Date.now() + backoff(o.retryCount); await dbPut('pending_operations', o); res.failed++;
      }
    }
  } finally { running = false; emit(); }
  return res;
}
export function startSync() {
  addEventListener('online', () => syncAll());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncAll());
  navigator.serviceWorker?.addEventListener('message', (e) => e.data === 'tm-sync' && syncAll());
  setInterval(() => navigator.onLine && syncAll(), 60000);
  syncAll();
}
