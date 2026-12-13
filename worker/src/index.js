const CATALOG = {
  s1: { usd: 59 },
  s2: { usd: 24 },
  s3: { usd: 12 }
};
const USD_TO_KES = 129;

function json(body, status = 200, origin = "") {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": origin,
      "cache-control": "no-store"
    }
  });
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function paystackSignature(secret, body) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = env.ALLOWED_ORIGIN || "https://borderp45ke.github.io";

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-allow-headers": "Content-Type"
        }
      });
    }

    if (request.headers.get("origin") && request.headers.get("origin") !== origin) {
      return json({ error: "Origin is not allowed." }, 403, origin);
    }

    if (url.pathname === "/health") {
      return json({
        status: "ok",
        payments: env.PAYSTACK_SECRET_KEY ? "configured" : "unconfigured"
      }, 200, origin);
    }

    if (url.pathname === "/initialize" && request.method === "POST") {
      if (!env.PAYSTACK_SECRET_KEY) {
        return json({ error: "Paystack secret key is not configured." }, 503, origin);
      }

      let body;
      try { body = await request.json(); } catch {
        return json({ error: "Invalid JSON." }, 400, origin);
      }

      const email = String(body.email || "").trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        return json({ error: "Enter a valid email address." }, 400, origin);
      }

      const currency = body.currency === "USD" ? "USD" : "KES";
      const cart = body.cart && typeof body.cart === "object" ? body.cart : {};
      let usdTotal = 0;
      const normalizedCart = {};

      for (const [id, quantityValue] of Object.entries(cart)) {
        const quantity = Number(quantityValue);
        if (!CATALOG[id] || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) continue;
        normalizedCart[id] = quantity;
        usdTotal += CATALOG[id].usd * quantity;
      }

      if (!Object.keys(normalizedCart).length) {
        return json({ error: "Add at least one item." }, 400, origin);
      }

      const amount = currency === "USD"
        ? Math.round(usdTotal * 100)
        : Math.round(usdTotal * USD_TO_KES * 100);

      const initialize = await fetch("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.PAYSTACK_SECRET_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email,
          amount,
          currency,
          callback_url: env.CALLBACK_URL,
          channels: ["card", "google_pay"],
          metadata: {
            merchant_id: body.merchant_id,
            cart: normalizedCart,
            currency,
            source: "borderp45-store"
          }
        })
      });

      const result = await initialize.json();
      if (!initialize.ok || !result.status) {
        return json({ error: "Paystack could not initialize checkout." }, 502, origin);
      }

      return json({
        authorization_url: result.data.authorization_url,
        reference: result.data.reference
      }, 200, origin);
    }

    if (url.pathname === "/verify" && request.method === "GET") {
      const reference = url.searchParams.get("reference");
      if (!reference || !/^[-A-Za-z0-9]+$/.test(reference)) {
        return json({ error: "Invalid payment reference." }, 400, origin);
      }
      if (!env.PAYSTACK_SECRET_KEY) {
        return json({ error: "Paystack keys are not configured." }, 503, origin);
      }

      const verify = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
        headers: { "Authorization": `Bearer ${env.PAYSTACK_SECRET_KEY}` }
      });
      const result = await verify.json();
      if (!verify.ok || !result.status || result.data.status !== "success") {
        return json({ status: "failed", paid: false }, 200, origin);
      }

      const currency = result.data.currency === "USD" ? "USD" : "KES";
      const metadataCart = result.data.metadata?.cart;
      let usdTotal = 0;
      let validCart = metadataCart && typeof metadataCart === "object";
      if (validCart) {
        for (const [id, quantityValue] of Object.entries(metadataCart)) {
          const quantity = Number(quantityValue);
          if (!CATALOG[id] || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
            validCart = false;
            break;
          }
          usdTotal += CATALOG[id].usd * quantity;
        }
      }
      const expectedAmount = currency === "USD"
        ? Math.round(usdTotal * 100)
        : Math.round(usdTotal * USD_TO_KES * 100);
      if (!validCart || !usdTotal || result.data.amount !== expectedAmount) {
        return json({ status: "failed", paid: false, reason: "Amount mismatch" }, 200, origin);
      }

      return json({
        status: "success",
        paid: true,
        reference: result.data.reference,
        amount: result.data.amount,
        currency: result.data.currency
      }, 200, origin);
    }

    if (url.pathname === "/webhook" && request.method === "POST") {
      if (!env.PAYSTACK_SECRET_KEY) {
        return json({ error: "Paystack secret is not configured." }, 503, origin);
      }
      const raw = await request.text();
      const received = request.headers.get("x-paystack-signature") || "";
      const expected = await paystackSignature(env.PAYSTACK_SECRET_KEY, raw);
      if (!timingSafeEqual(received, expected)) {
        return json({ error: "Invalid webhook signature." }, 401, origin);
      }

      let event;
      try { event = JSON.parse(raw); } catch {
        return json({ error: "Invalid webhook payload." }, 400, origin);
      }

      if (event.event === "charge.success") {
        const transaction = event.data;
        if (transaction.status === "success") {
          console.log(JSON.stringify({
            automation: "payment_success",
            reference: transaction.reference,
            amount: transaction.amount,
            currency: transaction.currency,
            customer_email: transaction.customer?.email,
            metadata: transaction.metadata
          }));
        }
      }

      return json({ received: true }, 200, origin);
    }

    return json({ error: "Not found." }, 404, origin);
  }
};
