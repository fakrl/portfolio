# Support section: donations, leaderboard, thank-you animation

Date: 2026-12-01. Status: waiting for Fakrul's approval. Nothing is built yet. Saweria webhook contract confirmed from the official docs (1 Dec).

## Intent
Fakrul wants a "Support" section on his portfolio, mainly as a showpiece for recruiters (a real serverless + realtime + payments flow he built), and also as a real way for people to donate to him. When a donation is paid, a funny "thanks for the support" animation (memes/stickers) plays on the portfolio for the donor and for everyone who has the site open at that moment. A leaderboard of top supporters sits in the same section.

## Goals
- New section `#support` on the home page, directly above the footer.
- Donate buttons that open his Saweria and/or Trakteer page in a new tab (he keeps using what he already has; no payment is handled on the site).
- Leaderboard: top supporters by total donated (names as entered on the platform, "Anonymous" stays anonymous).
- Realtime thank-you animation for every open tab when a verified donation arrives, including the donor's own original tab.
- A "Preview animation" button so a recruiter can see the animation without paying.
- EN and ID text, light and dark theme, works on phones, respects `prefers-reduced-motion`.

## Non-goals
- No payment processing, no card/QRIS handling, no accounts, no refunds, no receipts on the site.
- No custom payment gateway (Midtrans/Xendit): too much overhead for personal donations.
- No back-office UI. Moderation happens in the Firebase console.

## Anti-goals (would make this a failure even if it "works")
- Anyone being able to fake a donation or edit the leaderboard from the browser.
- A secret (webhook token, Firebase service account) ending up in the repo or the page.
- Donor-supplied text breaking the page (HTML injection) or showing abusive content unchecked.
- The animation replaying on every page load, or stacking up and freezing a phone.
- The section slowing down the rest of the site (it must load lazily, like the guestbook).

## Constraints
- The site is static (GitHub Pages). No server of his own. Free tiers only: Cloudflare Workers, Firebase Spark (already used for the guestbook).
- The platform must provide a webhook (callback URL + a token or signature). Not confirmed yet, see open item 1.

## Approaches considered
- A. Platform webhook -> Cloudflare Worker -> Firebase Realtime Database -> site listens. Chosen by Fakrul.
- B. Firebase Cloud Functions instead of the Worker: needs the Blaze (card) plan.
- C. Embed the platform's own widgets: no custom animation, weak leaderboard, little showpiece value.
- D. Own payment gateway: KYC, fees and legal overhead for no gain.

## Design (approach A)
1. **Webhook receiver (Cloudflare Worker).** Accepts the platform's POST, verifies the token/signature (reject otherwise, constant-time compare), ignores duplicates by donation id, sanitizes name and message (length caps, strip markup, simple blocklist), then writes to Firebase over REST using a service account stored as a Worker secret. Written as a small adapter per platform so Trakteer can be added next to Saweria.
2. **Data (Firebase RTDB).** `/support/events/{donationId}` = `{ name, amount, message, ts }` and `/support/leaderboard/{nameKey}` = `{ name, total, count, last }`, updated by the Worker (conditional write on the ETag so two near-simultaneous donations do not overwrite each other). Rules: public read on `/support`, client writes denied.
3. **Site (`support.js`, lazy-loaded when the section nears the viewport).** Reads the top 10 of the leaderboard. Subscribes to new events with `ts` later than the moment the page was opened, so history never replays. Remembers shown event ids in `localStorage`. New events go into a small queue, at most one animation per 6 seconds.
4. **Animation.** A full-screen, non-blocking overlay: a handful of original sticker-style reaction images fall and bounce around a big "Thanks, {name}!" card for about 4 seconds, then fade. Built with CSS/WAAPI only, small images, `pointer-events: none` except a close button. With reduced motion: a static thank-you toast.
5. **Demo.** The "Preview animation" button runs the same code path locally with a fake name, never touching Firebase.

## Saweria webhook contract (from Saweria's own docs)
- `POST` JSON to a URL set in Dashboard > Integrations > Webhook; header `Saweria-Callback-Signature`.
- Body: `version, created_at, id, amount_raw (int), cut (int), donator_name, donator_email, donator_is_user, message`.
- Signature = hex HMAC-SHA256 with the account's **streaming key** over the concatenation `version + id + amount_raw + donator_name + donator_email` (order matters, `amount_raw` as a plain decimal string).
- The dashboard has a "Munculkan Notifikasi" test button; used for the end-to-end check, so no real money is needed to test.
- Consequences for the design:
  - `message`, `cut` and `created_at` are **not** covered by the signature. A captured valid request could be replayed with a different message, so: first write per `id` wins (duplicates ignored), the message is only ever displayed after sanitizing, and nothing trusts it for logic.
  - `donator_email` is personal data: used only for the signature check, never stored or published.
  - The streaming key is a secret (a Worker secret, never in the repo or the page). Compare signatures in constant time and answer 200 fast so Saweria does not count a failure.
  - The platform is not designed for "re-querying" a payment, so there is no second confirmation step; verification rests entirely on the signature.

## Calls made on Fakrul's behalf (he can change any of these)
- Home page only, not on every page.
- The animation uses original sticker/reaction artwork made for the site rather than copyrighted meme templates (to avoid takedowns). If he wants real memes, he supplies the image files and accepts that risk.
- Leaderboard shows names and total amount; amounts of individual messages are shown only in the animation, not stored in public listings beyond the event record.
- Webhook-first with Saweria; Trakteer added the same way once its webhook is confirmed.

## Open items only Fakrul can settle
1. ~~Does the platform have a webhook?~~ Saweria does (confirmed in his dashboard and docs). Trakteer is still unchecked; it is optional and can be added later.
2. His public donation page URLs (for the buttons).
3. Does he want real meme images (he provides files) or the original sticker set?

## Left to the builder
Exact RTDB key names, JWT signing for the service account, queue/animation timings, sticker artwork details, test fixtures. Tests: signature accept/reject, duplicate donation, sanitization, leaderboard totals under concurrent writes; manual end-to-end with a small real donation.
