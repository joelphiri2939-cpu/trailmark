# Trailmark

```
index.html          app shell: React (htm, no build step), Firebase Auth/Firestore reads, IndexedDB offline queue + sync
manifest.json, service-worker.js, icons/   PWA
ui/components, ui/features/{auth,dashboard,projects,agreements,payments,disputes,reports}
functions/          Render-hosted Node API (all writes, audit chain, SMS, R2 signing)
worker/             reserved (optional Cloudflare Worker)
Dockerfile, compose.yaml, package.json   server build (Render / local Docker)
docs/firestore-rules.txt   reference rules to paste in the Firebase Console (not deployed from the repo)
```

## Setup order
1. **Firebase Console**: enable Email/Password auth; add `<you>.github.io` to Authorized domains; create Firestore (Standard);
   paste `docs/firestore-rules.txt` into Rules and publish; add the two collection-group index exemptions listed at its bottom;
   Project settings → Service accounts → generate a key (this JSON goes only into Render as FIREBASE_SERVICE_ACCOUNT).
2. **Cloudflare R2**: create a private bucket; create an API token (Object Read & Write); set bucket CORS to allow PUT and GET from `https://<you>.github.io`
   with header `Content-Type`.
3. **Africa's Talking**: get API key + username (`sandbox` to test). In the dashboard set the delivery-report callback to
   `https://<render-url>/webhooks/at/delivery?token=<AT_WEBHOOK_TOKEN>` and the inbound callback to `.../webhooks/at/inbound?token=<AT_WEBHOOK_TOKEN>`.
4. **Render**: new Web Service from this repo (Docker). Add every variable from `.env.example`. If you use a free instance it sleeps, so also point an
   external cron at `POST /internal/sms/flush` with header `x-cron-token`.
5. **Front end**: set `API_URL` in index.html to the Render URL; push to `main`; Settings → Pages → Source: GitHub Actions.

Local: `cp .env.example .env`, fill it in, `docker compose up --build`.
