# BorderP45

BorderP45 is a Kenya-based digital storefront and support platform operated by Michael Otieno Mahulo.

## Website

- Secure card and Google Pay checkout
- KES and USD pricing
- Customer support and policy pages
- Responsive, dependency-light static architecture

**Live site:** https://borderp45ke.github.io/

## Business automation roadmap

- Replace demo catalog data with a managed product feed
- Store orders and payment events through an authenticated serverless workflow
- Send automated receipts and support notifications
- Add inventory, fulfillment, and refund status automation
- Produce trusted business and uptime reports

## Payments

Checkout is designed for a Cloudflare Worker in `worker/src/index.js`. The browser never receives the Paystack secret key and cannot choose the final amount. Paystack checkout is limited to card payments and Google Pay.

Configure the Worker:

```bash
npx wrangler login
npx wrangler secret put PAYSTACK_SECRET_KEY
npx wrangler secret put PAYSTACK_PUBLIC_KEY
npx wrangler deploy
```

Set the deployed Worker URL in the `borderp45-payments-api` meta tag in `index.html`. Configure the exact Worker URL as the Paystack webhook, and set `/webhook` as the webhook path.
