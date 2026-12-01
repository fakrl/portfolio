# Support worker

Saweria webhook -> this Worker (verifies signature) -> Firebase RTDB `/support/*` -> site (`support.js`) listens live.

## Setup (once)

1. **Firebase service account.** Firebase console > Project settings > Service accounts > *Generate new private key*. Keep the JSON file out of the repo.
2. **Firebase rules.** Add a `support` node next to your existing rules (merge, don't replace):

   ```json
   "support": { ".read": true, ".write": false }
   ```

   The Worker writes with the service account, which bypasses rules; browsers can only read.
3. **Deploy the Worker** (from this folder):

   ```
   npm install
   npx wrangler login
   npx wrangler secret put SAWERIA_STREAMING_KEY   # Saweria dashboard > Integrations > Stream Key
   npx wrangler secret put FIREBASE_SA             # paste the whole service-account JSON
   npx wrangler deploy
   ```

   Wrangler prints the URL, e.g. `https://fakrul-support.<you>.workers.dev`.
4. **Saweria.** Dashboard > Integrations > Webhook: set the URL to the Worker URL, toggle ON, then press *Munculkan Notifikasi* to send a test.
5. Open https://fakrul.dev/support/ in another tab first. The test should pop the animation and add a row to the leaderboard.

## Check

- `npm test` runs the unit tests (signature, replay, sanitizing, totals, email never stored).
- `npx wrangler tail` shows live logs (`support: ...` lines are errors).
- Bad data: delete the node in the Firebase console (`support/events/<id>`, `support/leaderboard/<key>`).

## Notes

- `message`, `cut`, `created_at` are not covered by Saweria's signature, so the first write per donation `id` wins and text is sanitized (tags, links and a small word list removed; 24/160 char caps).
- Donor email is used only for the signature check and is never stored.
- The donate button points at `https://saweria.co/fakrl` in `support/index.html`. Change it there if your page URL differs.
