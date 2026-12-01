// Trailmark file gateway: Firebase-token auth, project permission checks, validated uploads to a private R2 bucket.
const MAX = { 'image/jpeg': 10e6, 'image/png': 10e6, 'image/webp': 10e6, 'application/pdf': 20e6 };
const MAGIC = { 'image/jpeg': [[0xff, 0xd8, 0xff]], 'image/png': [[0x89, 0x50, 0x4e, 0x47]], 'application/pdf': [[0x25, 0x50, 0x44, 0x46]] };
const enc = new TextEncoder();
const b64u = (b) => Uint8Array.from(atob(b.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
let jwks = null, jwksAt = 0;

const cors = (env, extra = {}) => ({ 'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', Vary: 'Origin', ...extra });
const json = (env, o, status = 200) => new Response(JSON.stringify(o), { status, headers: cors(env, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }) });
const fail = (env, status, error) => json(env, { error }, status);

async function verifyToken(env, token) {
  const [h, p, s] = token.split('.');
  if (!s) throw new Error('bad token');
  const head = JSON.parse(new TextDecoder().decode(b64u(h))), claims = JSON.parse(new TextDecoder().decode(b64u(p)));
  if (Date.now() - jwksAt > 3600e3 || !jwks) { jwks = (await (await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')).json()).keys; jwksAt = Date.now(); }
  const jwk = jwks.find((k) => k.kid === head.kid);
  if (!jwk || head.alg !== 'RS256') throw new Error('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), enc.encode(`${h}.${p}`)))) throw new Error('bad signature');
  const now = Date.now() / 1000, id = env.FIREBASE_PROJECT_ID;
  if (claims.aud !== id || claims.iss !== `https://securetoken.google.com/${id}` || claims.exp < now || !claims.sub) throw new Error('bad claims');
  if (claims.email_verified !== true) throw new Error('email not verified');
  return { uid: claims.sub, token };
}
async function hmac(env, data) {
  const k = await crypto.subtle.importKey('raw', enc.encode(env.UPLOAD_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}
// Reads Firestore with the CALLER's token, so Firestore rules decide membership.
async function fsGet(env, user, path) {
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`, { headers: { Authorization: `Bearer ${user.token}` } });
  if (!r.ok) return null;
  return (await r.json()).fields || {};
}
async function member(env, user, pid) {
  const f = await fsGet(env, user, `projects/${encodeURIComponent(pid)}/participants/${user.uid}`);
  return f && f.status?.stringValue === 'active' ? { role: f.role?.stringValue } : null;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
    try {
      const auth = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
      if (!auth) return fail(env, 401, 'Sign in required');
      let user;
      try { user = await verifyToken(env, auth); } catch { return fail(env, 401, 'Invalid or expired session'); }
      if (env.RL && !(await env.RL.limit({ key: user.uid })).success) return fail(env, 429, 'Too many requests');

      if (req.method === 'POST' && url.pathname === '/upload/ticket') {
        const b = await req.json();
        const m = await member(env, user, String(b.projectId || ''));
        if (!m) return fail(env, 403, 'Not a participant of this project');
        if (m.role === 'observer') return fail(env, 403, 'Observers cannot upload');
        const max = MAX[b.mime];
        if (!max) return fail(env, 400, 'Only JPEG, PNG, WebP and PDF files are allowed');
        if (!Number.isInteger(b.size) || b.size < 1 || b.size > max) return fail(env, 400, `File exceeds the ${max / 1e6} MB limit`);
        if (!/^[0-9a-f]{64}$/.test(b.sha256 || '')) return fail(env, 400, 'sha256 checksum required');
        const fileId = crypto.randomUUID();
        const t = { fileId, key: `projects/${b.projectId}/${fileId}`, projectId: b.projectId, uid: user.uid, name: String(b.name || 'file').slice(0, 200), mime: b.mime, size: b.size, sha256: b.sha256, exp: Date.now() + 600e3 };
        const body = JSON.stringify(t);
        return json(env, { ticket: btoa(body), sig: await hmac(env, body), fileId });
      }

      if (req.method === 'PUT' && url.pathname === '/upload') {
        const body = atob(req.headers.get('X-Ticket') || ''), sig = req.headers.get('X-Ticket-Sig') || '';
        if ((await hmac(env, body)) !== sig) return fail(env, 403, 'Invalid upload ticket');
        const t = JSON.parse(body);
        if (t.exp < Date.now()) return fail(env, 403, 'Upload ticket expired');
        if (t.uid !== user.uid) return fail(env, 403, 'Ticket belongs to another user');
        if (Number(req.headers.get('Content-Length')) !== t.size) return fail(env, 400, 'Size does not match the ticket');
        const buf = await req.arrayBuffer();
        if (buf.byteLength !== t.size) return fail(env, 400, 'Uploaded size does not match');
        if (hex(await crypto.subtle.digest('SHA-256', buf)) !== t.sha256) return fail(env, 400, 'Checksum mismatch: upload corrupted');
        const head = new Uint8Array(buf.slice(0, 12));
        const sigs = MAGIC[t.mime];
        const okType = sigs ? sigs.some((s) => s.every((x, i) => head[i] === x)) : (String.fromCharCode(...head.slice(0, 4)) === 'RIFF' && String.fromCharCode(...head.slice(8, 12)) === 'WEBP');
        if (!okType) return fail(env, 400, 'File content does not match its declared type');
        await env.BUCKET.put(t.key, buf, { httpMetadata: { contentType: t.mime }, customMetadata: { projectId: t.projectId, uploader: t.uid, sha256: t.sha256 } });
        const payload = JSON.stringify({ fileId: t.fileId, key: t.key, projectId: t.projectId, uid: t.uid, name: t.name, mime: t.mime, size: t.size, sha256: t.sha256, ts: Date.now() });
        return json(env, { payload, sig: await hmac(env, payload) });
      }

      if (req.method === 'POST' && url.pathname === '/invite/email') {
        if (!env.RESEND_API_KEY) return fail(env, 503, 'Email is not configured');
        const { invitationId } = await req.json();
        const f = await fsGet(env, user, `invitations/${encodeURIComponent(String(invitationId || ''))}`);
        if (!f || f.invitedBy?.stringValue !== user.uid) return fail(env, 403, 'Not your invitation');
        if (f.status?.stringValue !== 'pending') return fail(env, 400, 'Invitation is not pending');
        const e = (x) => String(x || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const what = f.projectTitle?.stringValue ? `the project "${f.projectTitle.stringValue}"` : `the organisation "${f.orgName?.stringValue || ''}"`;
        const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: env.MAIL_FROM, to: [f.emailLower.stringValue], subject: `${f.inviterName?.stringValue || 'Someone'} invited you to Trailmark`,
            html: `<p>${e(f.inviterName?.stringValue)} invited you to join ${e(what)} on Trailmark as <b>${e(f.role?.stringValue)}</b>.</p><p>Log in or register with <b>this email address</b> to accept: <a href="${e(env.ALLOWED_ORIGIN)}/#/login">${e(env.ALLOWED_ORIGIN)}</a></p><p>The invitation expires in 14 days. If you were not expecting it, ignore this email.</p>` }) });
        return r.ok ? json(env, { sent: true }) : fail(env, 502, 'Email provider rejected the message');
      }

      const dl = url.pathname.match(/^\/file\/([^/]+)\/([^/]+)$/);
      if (req.method === 'GET' && dl) {
        const [, pid, fid] = dl.map(decodeURIComponent);
        if (!(await member(env, user, pid))) return fail(env, 403, 'Not a participant of this project');
        const f = await fsGet(env, user, `projects/${encodeURIComponent(pid)}/files/${encodeURIComponent(fid)}`);
        if (!f || f.status?.stringValue !== 'uploaded') return fail(env, 404, 'File not found');
        const obj = await env.BUCKET.get(f.objectKey.stringValue);
        if (!obj) return fail(env, 404, 'File data missing');
        return new Response(obj.body, { headers: cors(env, { 'Content-Type': f.mime.stringValue, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.originalName.stringValue)}`,
          'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }) });
      }
      return fail(env, 404, 'Not found');
    } catch (e) { return fail(env, 500, 'Server error'); }
  }
,
  // Daily cron: copy new objects from the private bucket to a second bucket (point it at a different account/provider for real DR).
  async scheduled(_e, env) {
    if (!env.BACKUP) return;
    let cursor, copied = 0;
    do {
      const l = await env.BUCKET.list({ cursor, limit: 500 });
      for (const o of l.objects) {
        if (await env.BACKUP.head(o.key)) continue;
        const b = await env.BUCKET.get(o.key);
        if (b) { await env.BACKUP.put(o.key, b.body, { httpMetadata: b.httpMetadata, customMetadata: b.customMetadata }); if (++copied >= 1000) return; }
      }
      cursor = l.truncated ? l.cursor : undefined;
    } while (cursor);
  }
};
