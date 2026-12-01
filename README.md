# Trailmark

Vite PWA + Firebase (Auth, Firestore, Cloud Functions) + Cloudflare (Pages, Worker, R2).

## Layout
- `src/` frontend (pages, offline outbox/sync, files)
- `functions/` all trusted business logic (callable Cloud Functions): projects, invitations, agreements + SHA-256 versions/acceptance, records and responses, payments/balances, disputes, hash-chained audit, exports
- `worker/` Cloudflare Worker: Firebase-token auth, membership checks, validated uploads/downloads to private R2
- `firestore.rules` deny-by-default; clients can only READ (members), never write business records

## Secrets
- `UPLOAD_SECRET` (random 32+ chars, signs upload tickets/receipts): set the SAME value in `firebase functions:secrets:set UPLOAD_SECRET` and `cd worker && npx wrangler secret put UPLOAD_SECRET`.
- `RESEND_API_KEY` (invitation emails): `npx wrangler secret put RESEND_API_KEY`; verify a sending domain in Resend and set `MAIL_FROM`/`ALLOWED_ORIGIN` in `worker/wrangler.toml`.
Render env vars are not read by Firebase or Cloudflare. Keeping a copy in Render as your vault is fine, but the values must be set in the two places above. R2 and Firebase Admin need no keys.

## Notifications
There are no notification Cloud Functions. The Notifications page and dashboard compute "waiting on you" items live from Firestore. Invitation emails are sent by the Worker.

## Deploy
1. Firebase: enable Email/Password auth, upgrade to Blaze, create Firestore (Standard).
2. `npm install && (cd functions && npm install)`; `firebase deploy --only firestore,functions` (you will be asked for `BACKUP_BUCKET`).
3. Backups: create a GCS bucket for Firestore exports; grant the functions service account `roles/datastore.importExportAdmin` and storage admin on it; add a lifecycle rule for retention (e.g. delete after 90 days). `backupFirestore` runs daily 02:00 Africa/Lusaka.
4. Cloudflare: `cd worker && npm install`; create PRIVATE buckets `trailmark-files` and `trailmark-files-backup` (`npx wrangler r2 bucket create ...`); set vars and secrets; `npx wrangler deploy`. The daily cron copies new files to the backup bucket (for real disaster recovery, copy that bucket to a different account/provider as well).
5. Pages: build `npm run build`, output `dist`, env `VITE_WORKER_URL=https://<worker>.workers.dev`. Add the Pages domain to Firebase Auth authorised domains.
6. Do a restore test of both backups before the pilot and write down the retention period you will promise users.

## Tests
- `cd functions && npm test`: unit tests (invoice maths, audit chain tamper detection, agreement hashes). Pass locally.
- `npm run test:rules` (in `functions/`, needs Firebase emulator): security-rule tests. Written, not yet run.
- `docs/STAGING_TEST.md`: manual two-account end-to-end checklist. CI runs unit + rules tests on GitHub.

## Still manual / open
Emulator-based end-to-end tests of the Cloud Functions and Worker are not written; legal review is required before calling acceptance an electronic signature; retention periods and restore drills are your decision and responsibility.
