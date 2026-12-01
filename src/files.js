import { auth, callFn, WORKER_URL } from './config/firebase.js';
import { sha256File } from './util.js';

export const ALLOWED = { 'image/jpeg': 10e6, 'image/png': 10e6, 'image/webp': 10e6, 'application/pdf': 20e6 };
export function checkFile(f) {
  if (!ALLOWED[f.type]) throw new Error(`${f.name}: only JPEG, PNG, WebP and PDF are allowed`);
  if (f.size > ALLOWED[f.type]) throw new Error(`${f.name}: exceeds the ${ALLOWED[f.type] / 1e6} MB limit`);
  if (!f.size) throw new Error(`${f.name}: file is empty`);
}
const token = () => auth.currentUser.getIdToken();
async function wfetch(path, init) {
  if (!WORKER_URL) throw new Error('File service is not configured (VITE_WORKER_URL missing)');
  return fetch(WORKER_URL + path, { ...init, headers: { ...(init?.headers || {}), Authorization: `Bearer ${await token()}` } });
}
/** Real upload: ticket -> PUT (verified by Worker) -> receipt -> registered in Firestore by a Cloud Function. */
export async function uploadFile(projectId, file, { onProgress, sha256, recordType = '', recordId = '' } = {}) {
  checkFile(file);
  const sum = sha256 || (await sha256File(file));
  const tr = await wfetch('/upload/ticket', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId, name: file.name, mime: file.type, size: file.size, sha256: sum }) });
  const t = await tr.json(); if (!tr.ok) throw Object.assign(new Error(t.error || 'Upload refused'), { permanent: tr.status < 500 && tr.status !== 429 });
  const receipt = await new Promise((resolve, reject) => {
    token().then((tk) => {
      const x = new XMLHttpRequest();
      x.open('PUT', WORKER_URL + '/upload');
      x.setRequestHeader('Authorization', `Bearer ${tk}`); x.setRequestHeader('X-Ticket', t.ticket); x.setRequestHeader('X-Ticket-Sig', t.sig); x.setRequestHeader('Content-Type', file.type);
      x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
      x.onload = () => { let b = {}; try { b = JSON.parse(x.responseText); } catch {} x.status === 200 ? resolve(b) : reject(Object.assign(new Error(b.error || `Upload failed (${x.status})`), { permanent: x.status >= 400 && x.status < 500 && x.status !== 429 })); };
      x.onerror = () => reject(new Error('Network error during upload. You can retry.')); x.send(file);
    }, reject);
  });
  const r = await callFn('registerFile', { payload: receipt.payload, sig: receipt.sig, recordType, recordId, opId: `file_${t.fileId}` });
  return r.fileId;
}
export async function openFile(projectId, fileId) {
  const r = await wfetch(`/file/${encodeURIComponent(projectId)}/${encodeURIComponent(fileId)}`);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not open file');
  return r.blob();
}
export async function viewFile(projectId, fileId) { window.open(URL.createObjectURL(await openFile(projectId, fileId)), '_blank', 'noopener'); }
export async function sendInviteEmail(invitationId) {
  const r = await wfetch('/invite/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invitationId }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not send email');
}
