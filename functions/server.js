// Render-hosted API. Holds every secret: Firebase service account, Africa's Talking, Cloudflare R2.
import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { getAuth } from 'firebase-admin/auth';
import { timingSafeEqual } from 'node:crypto';
import { execute, listInvites, statusOf } from './core.js';
import * as sms from './sms.js';
import { HttpError } from './errors.js';

const app = express(); app.set('trust proxy', 1);
app.use(cors({ origin: process.env.ALLOWED_ORIGIN, methods: ['GET', 'POST'], allowedHeaders: ['Content-Type', 'Authorization'] }));
app.use(express.json({ limit: '1mb' })); app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use('/api', rateLimit({ windowMs: 60000, limit: 120, standardHeaders: true }));

const wrap = f => async (req, res) => { try { res.json(await f(req)); } catch (e) {
  const st = e instanceof HttpError ? statusOf(e.code) : 500; if (st === 500) console.error(e);
  res.status(st).json({ error: { code: e.code ?? 'internal', message: st === 500 ? 'Internal error' : e.message } }); } };
const authn = async (req, res, next) => { try {
  const d = await getAuth().verifyIdToken((req.headers.authorization || '').replace(/^Bearer /, ''));
  if (!d.email_verified) throw 0; req.u = d; next();
} catch { res.status(401).json({ error: { code: 'unauthenticated', message: 'Sign in with a verified account' } }); } };
const same = (a, b) => { a = Buffer.from(String(a || '')); b = Buffer.from(String(b || '')); return a.length === b.length && timingSafeEqual(a, b); };

app.get('/healthz', (q, r) => r.send('ok'));
app.post('/api/exec', authn, wrap(async q => ({ result: await execute({ uid: q.u.uid, email: q.u.email, ip: q.ip, body: q.body }) })));
app.post('/api/invites', authn, wrap(async q => ({ invites: await listInvites(q.u.email) })));
app.post('/api/phone/start', authn, wrap(async q => { await sms.phoneStart(q.u.uid, q.body.phone); return { ok: true }; }));
app.post('/api/phone/verify', authn, wrap(async q => { await sms.phoneVerify(q.u.uid, q.body.code); return { ok: true }; }));
app.post('/api/phone/optin', authn, wrap(async q => { await sms.setOptIn(q.u.uid, !!q.body.on); return { ok: true }; }));

// Africa's Talking callbacks. Set these URLs in the AT dashboard, including ?token=<AT_WEBHOOK_TOKEN>.
const hook = f => async (req, res) => { if (!same(req.query.token, process.env.AT_WEBHOOK_TOKEN)) return res.sendStatus(401);
  try { await f(req.body); } catch (e) { console.error(e); } res.sendStatus(200); };
app.post('/webhooks/at/delivery', hook(sms.deliveryReport));
app.post('/webhooks/at/inbound', hook(sms.inbound));
app.post('/internal/sms/flush', async (req, res) => { if (!same(req.headers['x-cron-token'], process.env.CRON_TOKEN)) return res.sendStatus(401); res.json({ sent: await sms.flush() }); });

setInterval(() => sms.flush().catch(console.error), 15000);
app.listen(process.env.PORT || 8080, () => console.log('Trailmark server listening'));
