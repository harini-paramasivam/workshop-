# AI Power UP 2027
Needs Node 22.13+ and no packages. Copy `.env.example` to `.env`, fill it in, run `npm start`.

## Go live
1. Host on a Node server with HTTPS and a persistent disk (not static or serverless hosting). Point DB_PATH at that disk and back it up.
2. Razorpay Dashboard > Webhooks: URL `https://YOUR-DOMAIN/api/webhook`, a strong secret (same as in `.env`), events `payment.captured`, `payment_link.paid`, `refund.processed`.
3. In the payment page/link settings, collect email, and set the after-payment redirect or message to `https://YOUR-DOMAIN/success.html`. Payers enter their payment ID and email there once, then reach the protected /confirmed page.
4. In WhatsApp, turn on "Approve new participants", since a shared invite can be forwarded.

## Before launch
- Make one real payment, verify it on /success.html, then refund it and confirm access is refused.
- Any captured ₹199 payment on this Razorpay account is accepted. If you sell other ₹199 items, add a filter.
- Behind a proxy, the 60-attempts-per-10-minutes limit is shared by all visitors; raise it or limit at the proxy.
- Keep `.env` private.
