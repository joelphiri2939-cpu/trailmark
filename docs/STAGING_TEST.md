# Two-account staging test (do this before any real user)
Use a separate Firebase project + separate Worker/R2 bucket for staging. Account A = contractor, B = client (two real inboxes, two browsers).
1. A and B register; both verify email. Unverified account must be blocked from project actions.
2. A creates a project; invites B -> B gets an email, logs in, accepts on dashboard. Non-invited account C cannot open the project URL.
3. A drafts agreement, finalises v1 (both required). B accepts, A accepts -> "effective". Click "Verify hash". A edits draft, finalises v2; v1 stays readable; diff shows changes.
4. A creates a milestone, starts it, submits for inspection; B approves; try approving your own submission (must fail).
5. A uploads a JPEG + a PDF to a progress report; B opens both. Try renaming a .txt to .jpg (must be refused).
6. A creates an invoice (submit), B receives/accepts; B reports a partial payment; A acknowledges; balances update; overpay is refused; duplicate reference is refused.
7. B raises a dispute on a payment; A responds; both "Agree resolution" -> resolved; history preserved.
8. Go offline (DevTools): A creates a progress report + queues a photo; reload app offline; item remains "Pending sync". Go online -> syncs once (no duplicate). Expire the session and retry.
9. Both edit the agreement draft at the same time: second save must say "changed by someone else".
10. Activity tab: "Verify audit chain" = intact. Export ZIP: JSON, report.pdf, report.html, attachments; hashes present.
11. Close account on a throwaway account C that joined a project: login disabled, records remain, owner of an active project is refused.
12. Check Firebase backup export appeared in the backup bucket and the R2 backup bucket received files after the cron.
