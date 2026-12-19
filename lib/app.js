const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createStore, cleanEmail, cleanText } = require('./store');
const { sendOtpEmail, sendAdminRegistrationEmail, sendStudentRegistrationEmail, isEmailConfigured } = require('./mailer');

const WORKSHOP_AMOUNT = 19900;
const PAYMENT_LINK_URL = 'https://rzp.io/rzp/8pKfC5IY';
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_COOLDOWN_MS = 30 * 1000;
const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);

const {
  RAZORPAY_WEBHOOK_SECRET: SECRET,
  RAZORPAY_KEY_ID: KEY_ID,
  RAZORPAY_KEY_SECRET: KEY_SECRET,
  SESSION_SECRET,
  WHATSAPP_GROUP_URL: GROUP,
  PAYMENT_LINK_ID: LINK,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  DB_PATH,
} = process.env;

const RESOLVED_DB_PATH = DB_PATH || (IS_VERCEL ? '/tmp/registrations.db' : 'registrations.db');
const FALLBACK_JSON_PATH = IS_VERCEL ? '/tmp/registrations.json' : null;
const SIGNING_SECRET = SESSION_SECRET || KEY_SECRET || SECRET || crypto.randomBytes(32).toString('hex');

const store = createStore({
  isVercel: IS_VERCEL,
  dbPath: RESOLVED_DB_PATH,
  fallbackJsonPath: FALLBACK_JSON_PATH,
  supabaseUrl: SUPABASE_URL,
  supabaseKey: SUPABASE_SERVICE_ROLE_KEY,
});

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.webp': 'image/webp',
  '.png': 'image/png',
};

const hits = new Map();
const otpSendHits = new Map();

const normalizePaymentId = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return '';
  return /^pay_/i.test(s) ? 'pay_' + s.slice(4) : 'pay_' + s;
};

const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

const isRateLimited = (req, limit = 60, bucket = 'default') => {
  const now = Date.now();
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const key = `${bucket}:${ip}`;
  const entry = hits.get(key);
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + 600000 });
    return false;
  }
  entry.count += 1;
  return entry.count > limit;
};

const checkOtpRateLimit = (req, email) => {
  const now = Date.now();
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const key = `${ip}:${email}`;
  const entry = otpSendHits.get(key);
  if (!entry || entry.resetAt <= now) {
    otpSendHits.set(key, { count: 1, lastSent: now, resetAt: now + 600000 });
    return null;
  }
  if (now - entry.lastSent < OTP_COOLDOWN_MS) {
    return 'Please wait 30 seconds before requesting another OTP.';
  }
  if (entry.count >= 5) {
    return 'Too many OTP requests. Please try again in 10 minutes.';
  }
  entry.count += 1;
  entry.lastSent = now;
  return null;
};

const signToken = (payloadObj) => {
  const data = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
};

const verifySignedToken = (token) => {
  if (!token || !token.includes('.')) return null;
  const [data, gotSig] = token.split('.');
  if (!data || !gotSig) return null;
  const expectedSig = crypto.createHmac('sha256', SIGNING_SECRET).update(data).digest('base64url');
  const a = Buffer.from(expectedSig);
  const b = Buffer.from(gotSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
};

const getCookie = (req, name) => {
  const raw = String(req.headers.cookie || '');
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|; )${escaped}=([^;]+)`).exec(raw)?.[1] || null;
};

const setCookieHeader = (req, res, name, value, maxAgeSec) => {
  const isHttps = Boolean(req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https');
  const next = `${name}=${value}; HttpOnly;${isHttps ? ' Secure;' : ''} SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', next);
  else res.setHeader('Set-Cookie', Array.isArray(prev) ? [...prev, next] : [prev, next]);
};

const getSession = async (req) => {
  const token = getCookie(req, 'session');
  if (!token) return null;
  const parsed = verifySignedToken(token);
  if (!parsed || !parsed.pid || !parsed.exp || parsed.exp <= Date.now()) return null;
  const row = await store.findByPaymentId(parsed.pid);
  if (row && row.status !== 'paid') return null;
  return {
    payment_id: parsed.pid,
    email: row?.email || parsed.em || null,
    username: row?.username || parsed.un || null,
  };
};

const setSession = (req, res, { paymentId, email = null, username = null }) => {
  const exp = Date.now() + 86400000;
  const token = signToken({ pid: paymentId, em: cleanEmail(email), un: cleanText(username), exp });
  setCookieHeader(req, res, 'session', token, 86400);
};

const hashOtp = (email, otp) =>
  crypto.createHmac('sha256', SIGNING_SECRET).update(`${cleanEmail(email)}:${String(otp).trim()}`).digest('hex');

const razorpayAuth = () => 'Basic ' + Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64');

const verifyCapturedWorkshopPayment = async (payId) => {
  if (!KEY_ID || !KEY_SECRET || !/^pay_[A-Za-z0-9]+$/.test(String(payId || ''))) return null;
  try {
    const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payId)}`, {
      headers: { Authorization: razorpayAuth() },
    });
    if (!r.ok) return null;
    const p = await r.json();
    if (p.status !== 'captured' || p.amount !== WORKSHOP_AMOUNT || p.currency !== 'INR') return null;
    if (p.amount_refunded > 0) {
      await store.revoke(p.id);
      return null;
    }
    return p;
  } catch (err) {
    console.error('Razorpay existing payment verification failed:', err?.message || err);
    return null;
  }
};

const fetchRazorpayPayment = async (payId, payEmail) => {
  if (!KEY_ID || !KEY_SECRET || !/^pay_[A-Za-z0-9]+$/.test(payId)) return false;
  try {
    const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payId)}`, {
      headers: { Authorization: razorpayAuth() },
    });
    if (!r.ok) return false;
    const p = await r.json();
    if (p.status !== 'captured' || p.amount !== WORKSHOP_AMOUNT || p.currency !== 'INR') return false;
    if (p.amount_refunded > 0) {
      await store.revoke(p.id);
      return false;
    }
    const rzpEmail = cleanEmail(p.email) || cleanEmail(p.notes?.email);
    if (rzpEmail && rzpEmail !== payEmail) return false;
    await store.savePaid({
      paymentId: p.id,
      email: payEmail,
      contact: p.contact,
      username: p.notes?.username,
      orderId: p.order_id,
    });
    return true;
  } catch {
    return false;
  }
};

const findRazorpayPaymentByEmail = async (email) => {
  if (!KEY_ID || !KEY_SECRET || !email) return null;
  try {
    const r = await fetch('https://api.razorpay.com/v1/payments?count=100', {
      headers: { Authorization: razorpayAuth() },
    });
    if (!r.ok) return null;
    const data = await r.json();
    const items = Array.isArray(data.items) ? data.items : [];
    const target = email.toLowerCase();
    const match = items.find((p) => {
      if (p.status !== 'captured' || p.amount !== WORKSHOP_AMOUNT || p.currency !== 'INR') return false;
      if (p.amount_refunded > 0) return false;
      const pe = cleanEmail(p.email);
      const ne = cleanEmail(p.notes?.email);
      return pe === target || ne === target;
    });
    if (!match) return null;
    await store.savePaid({
      paymentId: match.id,
      email: target,
      contact: match.contact,
      username: match.notes?.username,
      orderId: match.order_id,
    });
    return {
      payment_id: match.id,
      email: target,
      username: cleanText(match.notes?.username),
      status: 'paid',
      order_id: match.order_id,
    };
  } catch {
    return null;
  }
};

const syncPendingOrderFromRazorpay = async (orderId, fallbackEmail, fallbackUsername) => {
  if (!KEY_ID || !KEY_SECRET || !orderId) return null;
  try {
    const r = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`, {
      headers: { Authorization: razorpayAuth() },
    });
    if (!r.ok) return null;
    const data = await r.json();
    const items = Array.isArray(data.items) ? data.items : [];
    const captured = items.find(
      (p) =>
        p.status === 'captured' &&
        p.amount === WORKSHOP_AMOUNT &&
        p.currency === 'INR' &&
        !(p.amount_refunded > 0)
    );
    if (captured) {
      const em = cleanEmail(captured.email) || cleanEmail(captured.notes?.email) || cleanEmail(fallbackEmail);
      await store.savePaid({
        paymentId: captured.id,
        email: em,
        contact: captured.contact,
        username: fallbackUsername || captured.notes?.username,
        orderId,
      });
      return { status: 'paid', paymentId: captured.id, email: em };
    }
    if (items.some((p) => p.status === 'failed')) {
      await store.markOrderStatus('failed', orderId);
      return { status: 'failed' };
    }
    return null;
  } catch {
    return null;
  }
};

const createRazorpayOrder = async ({ email, username }) => {
  if (!KEY_ID || !KEY_SECRET) {
    console.error('Razorpay order creation skipped: missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET.');
    return null;
  }
  try {
    const r = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: razorpayAuth(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: WORKSHOP_AMOUNT,
        currency: 'INR',
        receipt: 'ai_power_up_' + Date.now(),
        notes: { workshop: 'AI POWER UP 2027', email, username: username || '' },
      }),
    });
    if (!r.ok) {
      const errBody = await r.text().catch(() => '');
      console.error(`Razorpay order API failed (${r.status}): ${errBody}`);
      return null;
    }
    return await r.json();
  } catch (err) {
    console.error('Razorpay order creation error:', err?.message || err);
    return null;
  }
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    if (Buffer.isBuffer(req.body)) return resolve({ raw: req.body, parsed: null });
    if (typeof req.body === 'string') return resolve({ raw: Buffer.from(req.body), parsed: null });
    if (req.body && typeof req.body === 'object' && req.readableEnded) {
      return resolve({ raw: Buffer.from(JSON.stringify(req.body)), parsed: req.body });
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e5) {
        req.destroy();
        reject(new Error('Payload too large'));
      } else {
        chunks.push(c);
      }
    });
    req.on('end', () => resolve({ raw: Buffer.concat(chunks), parsed: null }));
    req.on('error', reject);
  });

const readConfirmedView = () => {
  try {
    return fs.readFileSync(path.join(__dirname, '..', 'views', 'confirmed.html'));
  } catch {
    try {
      return fs.readFileSync(path.join(process.cwd(), 'views', 'confirmed.html'));
    } catch {
      return null;
    }
  }
};

const readPublicFile = (pathname) => {
  const rel = path.basename(pathname === '/' ? 'index.html' : pathname);
  try {
    const filePath = path.join(__dirname, '..', 'public', rel);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return { filePath, data: fs.readFileSync(filePath) };
    }
  } catch {}
  try {
    const filePath = path.join(process.cwd(), 'public', rel);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return { filePath, data: fs.readFileSync(filePath) };
    }
  } catch {}
  return null;
};

module.exports = async (req, res) => {
  try {
    const pathname = (req.url || '/').split('?')[0];

    if (req.method === 'POST') {
      let bodyData;
      try {
        bodyData = await readBody(req);
      } catch {
        return send(res, 400, { error: 'Invalid request body' });
      }
      const { raw, parsed } = bodyData;
      const getJson = () => parsed || JSON.parse(raw.toString('utf8'));

      // 1. Razorpay Webhook (HMAC-SHA256 verified + idempotent)
      if (pathname === '/api/webhook') {
        if (!SECRET) return send(res, 503, { error: 'Webhook not configured' });
        const sig = Buffer.from(crypto.createHmac('sha256', SECRET).update(raw).digest('hex'));
        const got = Buffer.from(String(req.headers['x-razorpay-signature'] || ''));
        if (sig.length !== got.length || !crypto.timingSafeEqual(sig, got)) {
          return send(res, 400, { error: 'Bad signature' });
        }

        const { event, payload } = getJson();
        const p = payload?.payment?.entity;
        const eventKey = String(req.headers['x-razorpay-event-id'] || `${event}:${p?.id || ''}:${p?.status || ''}`);
        const isNewEvent = await store.recordWebhookEvent(eventKey, String(event || ''), p?.id);
        if (!isNewEvent) {
          return send(res, 200, { ok: true, duplicate: true });
        }

        if (
          (event === 'payment.captured' || event === 'payment_link.paid') &&
          p?.status === 'captured' &&
          p.amount === WORKSHOP_AMOUNT &&
          p.currency === 'INR' &&
          !(p.amount_refunded > 0) &&
          (!LINK || payload.payment_link?.entity?.id === LINK)
        ) {
          try {
            await store.savePaid({
              paymentId: p.id,
              email: p.email || p.notes?.email,
              contact: p.contact,
              username: p.notes?.username,
              orderId: p.order_id,
            });
          } catch (e) {
            if (e.message === 'PAYMENT_ID_CONFLICT') {
              return send(res, 409, { error: 'Payment ID conflict' });
            }
            throw e;
          }
        }
        if (event === 'payment.failed' && p?.order_id) {
          await store.markOrderStatus('failed', p.order_id);
        }
        if (event === 'refund.processed' && p && p.amount_refunded >= p.amount) {
          await store.revoke(p.id);
        }
        return send(res, 200, { ok: true });
      }

      // 1b. Workshop Registration (Full Name + Email + Indian Phone -> DB pending + Admin & Student SMTP emails)
      if (pathname === '/api/register') {
        if (isRateLimited(req, 20, 'register')) {
          return send(res, 429, { error: 'Too many registration attempts. Please try again in 10 minutes.' });
        }
        const body = getJson();
        const username = String(body.username || '').trim().replace(/\s+/g, ' ');
        const email = cleanEmail(body.email);
        const contact = String(body.contact || '').trim();

        if (!username || username.length < 2 || username.length > 80) {
          return send(res, 400, { error: 'Please enter your full name (minimum 2 characters).' });
        }
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          return send(res, 400, { error: 'Please enter a valid email address.' });
        }
        if (!/^[6-9]\d{9}$/.test(contact)) {
          return send(res, 400, {
            error: 'Please enter a valid 10-digit Indian mobile number starting with 6–9.',
          });
        }

        const result = await store.createRegistration({ username, email, contact });
        if (result.duplicate) {
          const ex = result.existing;
          return send(res, 409, {
            ok: false,
            duplicate: true,
            errorCode: 'DUPLICATE_REGISTRATION',
            status: ex?.status || 'pending',
            registrationId: ex?.registrationId || null,
            error:
              ex?.status === 'paid'
                ? 'This email address already has a verified registration. Use "Check Payment Status" with your Razorpay Payment ID to access your details.'
                : 'This email address is already registered for AI POWER UP 2027. Duplicate registrations are prevented.',
          });
        }

        const reg = result.registration;
        const regStatusLabel = 'Pending Payment';
        const mailPayload = {
          registrationId: reg.registrationId,
          username: reg.username,
          email: reg.email,
          contact: reg.contact,
          workshopName: 'AI POWER UP 2027',
          registeredAt: reg.createdAt,
          status: regStatusLabel,
        };

        const [adminRes, studentRes] = await Promise.allSettled([
          sendAdminRegistrationEmail(mailPayload),
          sendStudentRegistrationEmail(mailPayload),
        ]);
        const adminSent = adminRes.status === 'fulfilled';
        const studentSent = studentRes.status === 'fulfilled';
        if (!adminSent) {
          console.error('Admin notification email failed:', adminRes.reason?.message || adminRes.reason);
        }
        if (!studentSent) {
          console.error('Student confirmation email failed:', studentRes.reason?.message || studentRes.reason);
        }

        return send(res, 201, {
          ok: true,
          registrationId: reg.registrationId,
          username: reg.username,
          email: reg.email,
          contact: reg.contact,
          workshopName: 'AI POWER UP 2027',
          status: 'pending',
          registrationStatus: regStatusLabel,
          createdAt: reg.createdAt,
          emailStatus: { adminSent, studentSent },
        });
      }

      // 2. Step 1 Registration -> Create PENDING row + genuine Razorpay Order (19900 INR)
      if (pathname === '/api/create-order') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
        const body = getJson();
        const email = cleanEmail(body.email);
        const username = cleanText(body.username);
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return send(res, 400, { error: 'Please enter a valid email address.' });
        }
        if (!username || username.length < 2) {
          return send(res, 400, { error: 'Please enter your name or username.' });
        }

        if (!GROUP || !KEY_ID || !KEY_SECRET) {
          console.error(
            `Create order unavailable: missing config (GROUP=${Boolean(GROUP)}, KEY_ID=${Boolean(KEY_ID)}, KEY_SECRET=${Boolean(KEY_SECRET)})`
          );
          return send(res, 503, {
            errorCode: 'PAYMENT_UNAVAILABLE',
            error: 'Unable to initiate your payment right now. Please try again in a few moments.',
          });
        }

        let alreadyPaid = await store.findPaidByEmail(email);
        if (alreadyPaid?.payment_id) {
          const livePayment = await verifyCapturedWorkshopPayment(alreadyPaid.payment_id);
          if (!livePayment) {
            alreadyPaid = null;
          } else {
            const resolvedOrderId = alreadyPaid.order_id || livePayment.order_id || null;
            const resolvedUsername = alreadyPaid.username || cleanText(livePayment.notes?.username) || username;
            if ((!alreadyPaid.order_id && resolvedOrderId) || (!alreadyPaid.username && resolvedUsername)) {
              await store.savePaid({
                paymentId: alreadyPaid.payment_id,
                email: alreadyPaid.email || email,
                contact: livePayment.contact || alreadyPaid.contact,
                username: resolvedUsername,
                orderId: resolvedOrderId,
              }).catch((err) => console.error('Reconcile paid row warning:', err?.message || err));
            }
            setSession(req, res, {
              paymentId: alreadyPaid.payment_id,
              email: alreadyPaid.email || email,
              username: resolvedUsername,
            });
            return send(res, 409, {
              duplicate: true,
              verified: true,
              status: 'paid',
              username: resolvedUsername,
              email: alreadyPaid.email || email,
              paymentId: alreadyPaid.payment_id,
              amountPaid: 199,
              whatsappUrl: GROUP,
              message: 'Payment Already Completed',
            });
          }
        }

        if (!alreadyPaid) {
          alreadyPaid = await findRazorpayPaymentByEmail(email);
        }
        if (alreadyPaid) {
          setSession(req, res, {
            paymentId: alreadyPaid.payment_id,
            email: alreadyPaid.email || email,
            username: alreadyPaid.username || username,
          });
          return send(res, 409, {
            duplicate: true,
            verified: true,
            status: 'paid',
            username: alreadyPaid.username || username,
            email: alreadyPaid.email || email,
            paymentId: alreadyPaid.payment_id,
            amountPaid: 199,
            whatsappUrl: GROUP,
            message: 'Payment Already Completed',
          });
        }

        const order = await createRazorpayOrder({ email, username });
        if (!order?.id) {
          return send(res, 503, {
            errorCode: 'PAYMENT_UNAVAILABLE',
            error: 'Unable to initiate your payment right now. Please try again in a few moments.',
          });
        }

        await store.upsertPending({ email, username, orderId: order.id });
        return send(res, 200, {
          ok: true,
          mode: 'checkout',
          keyId: KEY_ID,
          orderId: order.id,
          amount: WORKSHOP_AMOUNT,
          currency: 'INR',
          email,
          username,
        });
      }

      // 3. Step 3 Strict Backend Verification (HMAC signature + order ownership + Razorpay API capture check)
      if (pathname === '/api/verify-payment') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Please try again in 10 minutes.' });
        if (!GROUP || !KEY_ID || !KEY_SECRET) {
          console.error(
            `Payment verification unavailable: missing config (GROUP=${Boolean(GROUP)}, KEY_ID=${Boolean(KEY_ID)}, KEY_SECRET=${Boolean(KEY_SECRET)})`
          );
          return send(res, 503, {
            errorCode: 'PAYMENT_UNAVAILABLE',
            error: 'Unable to initiate your payment right now. Please try again in a few moments.',
          });
        }

        const { razorpay_order_id: oid, razorpay_payment_id: pid, razorpay_signature: gotSig } = getJson();
        const orderId = String(oid || '').trim();
        const payId = normalizePaymentId(pid);
        if (!orderId || !payId || !/^pay_[A-Za-z0-9]+$/.test(payId) || !gotSig) {
          return send(res, 400, { error: 'Payment Not Verified: Missing Razorpay payment verification details.' });
        }

        // Verify Order belongs to an actual registration in our DB
        const reg = await store.findByOrderId(orderId);
        if (!reg) {
          return send(res, 404, { error: 'Payment Not Verified: Registration order not found.' });
        }
        if (reg.status === 'refunded') {
          return send(res, 403, { error: 'Payment Not Verified: This payment has been refunded.' });
        }

        // Verify HMAC-SHA256(order_id + '|' + payment_id, KEY_SECRET)
        const expected = Buffer.from(
          crypto.createHmac('sha256', KEY_SECRET).update(`${orderId}|${payId}`).digest('hex')
        );
        const got = Buffer.from(String(gotSig));
        if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) {
          await store.markOrderStatus('failed', orderId);
          return send(res, 400, { error: 'Payment Not Verified: Invalid Razorpay signature.' });
        }

        // Prevent same Payment ID from being linked to multiple registrations
        const existingPid = await store.findByPaymentId(payId);
        if (
          existingPid &&
          ((existingPid.order_id && existingPid.order_id !== orderId) ||
            (existingPid.email && reg.email && existingPid.email.toLowerCase() !== reg.email.toLowerCase()))
        ) {
          return send(res, 409, { error: 'Payment Not Verified: Payment ID belongs to another registration.' });
        }

        // Fetch actual payment details from Razorpay server-side API (mandatory)
        let p;
        try {
          const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payId)}`, {
            headers: { Authorization: razorpayAuth() },
          });
          if (!r.ok) {
            console.error(`Razorpay verify-payment fetch failed (${r.status}) for ${payId}`);
            return send(res, 502, {
              errorCode: 'PAYMENT_UNAVAILABLE',
              error: 'Unable to verify your payment right now. Please try again in a few moments.',
            });
          }
          p = await r.json();
        } catch (err) {
          console.error('Razorpay verify-payment fetch exception:', err?.message || err);
          return send(res, 502, {
            errorCode: 'PAYMENT_UNAVAILABLE',
            error: 'Unable to verify your payment right now. Please try again in a few moments.',
          });
        }

        if (p.order_id !== orderId) {
          return send(res, 400, { error: 'Payment Not Verified: Payment ID does not match this Order ID.' });
        }
        if (p.status !== 'captured') {
          if (p.status === 'failed') await store.markOrderStatus('failed', orderId);
          return send(res, 400, { error: `Payment Not Verified: Payment status is "${p.status}", not captured.` });
        }
        if (p.amount !== WORKSHOP_AMOUNT || p.currency !== 'INR') {
          return send(res, 400, { error: 'Payment Not Verified: Payment amount or currency mismatch.' });
        }
        if (p.amount_refunded > 0) {
          await store.revoke(payId);
          return send(res, 403, { error: 'Payment Not Verified: Payment has been refunded.' });
        }

        const rzpEmail = cleanEmail(p.email) || cleanEmail(p.notes?.email);
        if (rzpEmail && reg.email && rzpEmail !== reg.email.toLowerCase()) {
          return send(res, 400, { error: 'Payment Not Verified: Payment email mismatch.' });
        }

        await store.savePaid({
          paymentId: payId,
          email: reg.email,
          contact: p.contact,
          username: reg.username,
          orderId,
        });
        if (!reg.order_id && p.order_id) {
          await store.savePaid({
            paymentId: payId,
            email: reg.email,
            contact: p.contact || reg.contact,
            username: reg.username,
            orderId: p.order_id,
          }).catch((err) => console.error('Backfill order_id warning:', err?.message || err));
        }

        setSession(req, res, { paymentId: payId, email: reg.email, username: reg.username });
        return send(res, 200, {
          ok: true,
          verified: true,
          status: 'paid',
          paymentId: payId,
          username: reg.username,
          email: reg.email,
          amountPaid: 199,
          whatsappUrl: GROUP,
        });
      }

      // 4. Strict Razorpay Payment ID Verification (Check Payment Status tab)
      if (pathname === '/api/verify-payment-id') {
        if (isRateLimited(req, 15, 'verify-pid')) {
          return send(res, 429, {
            verified: false,
            errorCode: 'RATE_LIMITED',
            error: 'Too many verification attempts. Please try again in 10 minutes.',
          });
        }
        if (!GROUP || !KEY_ID || !KEY_SECRET) {
          console.error(
            `Payment ID check unavailable: missing config (GROUP=${Boolean(GROUP)}, KEY_ID=${Boolean(KEY_ID)}, KEY_SECRET=${Boolean(KEY_SECRET)})`
          );
          return send(res, 503, {
            verified: false,
            errorCode: 'PAYMENT_UNAVAILABLE',
            error: 'Unable to initiate your payment right now. Please try again in a few moments.',
          });
        }

        const INVALID_PAYMENT_ERR =
          "We couldn't find a verified payment associated with this Payment ID. Please check the ID and try again.";
        const REG_NOT_FOUND_ERR =
          'No successful workshop registration was found for this Payment ID. Please complete your ₹199 registration to access the workshop.';

        const body = getJson();
        const payId = String(body.paymentId || body.id || '').trim();
        if (!/^pay_[A-Za-z0-9]{10,30}$/.test(payId)) {
          return send(res, 400, { verified: false, errorCode: 'INVALID_PAYMENT_ID', error: INVALID_PAYMENT_ERR });
        }

        let p;
        try {
          const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payId)}`, {
            headers: { Authorization: razorpayAuth() },
          });
          if (!r.ok) {
            if (r.status >= 500) {
              console.error(`Razorpay verify-payment-id server error (${r.status}) for ${payId}`);
              return send(res, 502, {
                verified: false,
                errorCode: 'PAYMENT_UNAVAILABLE',
                error: 'Unable to verify your payment right now. Please try again in a few moments.',
              });
            }
            return send(res, 404, { verified: false, errorCode: 'INVALID_PAYMENT_ID', error: INVALID_PAYMENT_ERR });
          }
          p = await r.json();
        } catch (err) {
          console.error('Razorpay verify-payment-id fetch exception:', err?.message || err);
          return send(res, 502, {
            verified: false,
            errorCode: 'PAYMENT_UNAVAILABLE',
            error: 'Unable to verify your payment right now. Please try again in a few moments.',
          });
        }

        if (
          !p ||
          p.id !== payId ||
          p.status !== 'captured' ||
          p.amount !== WORKSHOP_AMOUNT ||
          p.currency !== 'INR' ||
          p.amount_refunded > 0
        ) {
          return send(res, 404, { verified: false, errorCode: 'INVALID_PAYMENT_ID', error: INVALID_PAYMENT_ERR });
        }

        let reg = await store.findByPaymentId(payId);
        if (!reg && p.order_id) {
          reg = await store.findByOrderId(p.order_id);
        }
        if (
          !reg ||
          reg.status !== 'paid' ||
          (reg.payment_id && reg.payment_id !== payId) ||
          (reg.order_id && p.order_id !== reg.order_id)
        ) {
          return send(res, 404, { verified: false, errorCode: 'REGISTRATION_NOT_FOUND', error: REG_NOT_FOUND_ERR });
        }

        if (!reg.order_id && p.order_id) {
          await store.savePaid({
            paymentId: payId,
            email: reg.email,
            contact: p.contact || reg.contact,
            username: reg.username,
            orderId: p.order_id,
          }).catch((err) => console.error('Backfill order_id warning:', err?.message || err));
        }

        setSession(req, res, { paymentId: payId, email: reg.email, username: reg.username });
        return send(res, 200, {
          verified: true,
          status: 'paid',
          username: reg.username || 'Verified Student',
          email: reg.email,
          paymentId: payId,
          amountPaid: 199,
          whatsappUrl: GROUP,
        });
      }

      // 4a. Check Payment Status — Step 1: Request Email OTP (or re-authorize matching active session)
      if (pathname === '/api/status/request-otp') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
        const body = getJson();
        const email = cleanEmail(body.email);
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return send(res, 400, { error: 'Please enter a valid email address.' });
        }

        let row = await store.findLatestByEmail(email);
        if (!row) row = await findRazorpayPaymentByEmail(email);
        if (row && row.status === 'pending' && row.order_id) {
          const synced = await syncPendingOrderFromRazorpay(row.order_id, row.email, row.username);
          if (synced?.status === 'paid') {
            row = (await store.findLatestByEmail(email)) || { ...row, status: 'paid', payment_id: synced.paymentId };
          } else if (synced?.status === 'failed') {
            row.status = 'failed';
          }
        }

        if (!row) {
          return send(res, 200, { found: false, status: 'not_found', message: 'No registration found for this email.' });
        }

        // If the browser ALREADY holds a verified HttpOnly session cookie for this exact email (TEST 8)
        const sess = await getSession(req);
        if (sess && row.status === 'paid' && sess.payment_id === row.payment_id) {
          return send(res, 200, {
            found: true,
            verified: true,
            status: 'paid',
            username: row.username,
            email: row.email,
            paymentId: row.payment_id,
            amountPaid: 199,
            whatsappUrl: GROUP,
          });
        }

        const rateErr = checkOtpRateLimit(req, email);
        if (rateErr) return send(res, 429, { error: rateErr });

        if (!isEmailConfigured()) {
          console.error('OTP email skipped: missing RESEND_API_KEY or SMTP credentials.');
          return send(res, 503, {
            error: 'Verification service is currently unavailable. Please use your Razorpay Payment ID instead.',
          });
        }

        const otp = String(crypto.randomInt(100000, 1000000));
        const otpHash = hashOtp(email, otp);
        const expiresAt = Date.now() + OTP_TTL_MS;
        const jti = crypto.randomBytes(12).toString('hex');
        await store.saveOtp({ email, otpHash, expiresAt, requestedAt: Date.now() });

        const otpToken = signToken({ em: email, h: otpHash, exp: expiresAt, jti });
        setCookieHeader(req, res, 'otp_challenge', otpToken, 300);

        try {
          await sendOtpEmail({ to: email, otp });
        } catch (mailErr) {
          console.error('OTP email send failed:', mailErr.message);
          return send(res, 502, { error: 'Could not send verification OTP email. Please try again shortly.' });
        }

        return send(res, 200, {
          ok: true,
          found: true,
          otpRequired: true,
          message: 'A 6-digit verification code has been sent to your email. It expires in 5 minutes.',
        });
      }

      // 4b. Check Payment Status — Step 2: Verify Email OTP
      if (pathname === '/api/status/verify-otp') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
        const body = getJson();
        const email = cleanEmail(body.email);
        const otp = String(body.otp || '').trim();
        if (!email || !/^\d{6}$/.test(otp)) {
          return send(res, 400, { error: 'Please enter your email and the 6-digit OTP code.' });
        }

        let challenge = await store.getOtp(email);
        const cookieChallenge = verifySignedToken(getCookie(req, 'otp_challenge'));
        const usedCookieChallenge = !challenge && cookieChallenge && cookieChallenge.em === email;
        if (usedCookieChallenge) {
          challenge = {
            email,
            otp_hash: cookieChallenge.h,
            attempts: 0,
            expires_at: cookieChallenge.exp,
            jti: cookieChallenge.jti,
          };
        }

        if (!challenge) {
          return send(res, 400, { error: 'No active OTP challenge found. Please request a new code.' });
        }
        if (Number(challenge.expires_at) <= Date.now()) {
          await store.deleteOtp(email);
          return send(res, 400, { error: 'Verification code has expired. Please request a new OTP.' });
        }
        if (Number(challenge.attempts) >= OTP_MAX_ATTEMPTS) {
          await store.deleteOtp(email);
          return send(res, 429, { error: 'Too many invalid OTP attempts. Please request a new code.' });
        }

        const expectedHash = Buffer.from(String(challenge.otp_hash));
        const gotHash = Buffer.from(hashOtp(email, otp));
        if (expectedHash.length !== gotHash.length || !crypto.timingSafeEqual(expectedHash, gotHash)) {
          const attempts = await store.incrementOtpAttempts(email);
          if (attempts >= OTP_MAX_ATTEMPTS) await store.deleteOtp(email);
          return send(res, 401, { error: 'Invalid verification code.' });
        }

        // Single-use OTP: consume immediately and block replay across instances
        const otpJti = cookieChallenge?.jti || challenge.jti || challenge.otp_hash;
        const freshOtp = await store.recordWebhookEvent(`otp_used:${email}:${otpJti}`, 'otp', null);
        await store.deleteOtp(email);
        setCookieHeader(req, res, 'otp_challenge', '', 0);
        if (!freshOtp) {
          return send(res, 400, { error: 'This verification code has already been used. Please request a new OTP.' });
        }

        let row = await store.findLatestByEmail(email);
        if (!row) row = await findRazorpayPaymentByEmail(email);
        if (row && row.status === 'pending' && row.order_id) {
          const synced = await syncPendingOrderFromRazorpay(row.order_id, row.email, row.username);
          if (synced?.status === 'paid') {
            row = (await store.findLatestByEmail(email)) || { ...row, status: 'paid', payment_id: synced.paymentId };
          } else if (synced?.status === 'failed') {
            row.status = 'failed';
          }
        }

        if (!row) {
          return send(res, 200, { found: false, verified: false, status: 'not_found' });
        }

        if (row.status === 'paid') {
          if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
          setSession(req, res, { paymentId: row.payment_id, email: row.email, username: row.username });
          return send(res, 200, {
            found: true,
            verified: true,
            status: 'paid',
            username: row.username,
            email: row.email,
            paymentId: row.payment_id,
            amountPaid: 199,
            whatsappUrl: GROUP,
          });
        }

        return send(res, 200, {
          found: true,
          verified: false,
          status: row.status,
          username: row.username,
          email: row.email,
        });
      }

      // 5. /success.html direct receipt verification (strictly checks DB + Razorpay API)
      if (pathname === '/api/verify') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
        if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
        const { id, email } = getJson();
        const payId = normalizePaymentId(id);
        const payEmail = cleanEmail(email);
        if (!payId || !/^pay_[A-Za-z0-9]+$/.test(payId) || !payEmail) {
          return send(res, 400, { error: 'Please enter a valid Payment ID and email.' });
        }

        const existing = await store.findByPaymentId(payId);
        if (existing && (existing.status === 'refunded' || existing.status === 'failed')) {
          return send(res, 404, { error: 'Payment Not Verified: Check your details and try again.' });
        }
        if (existing && existing.email && existing.email.toLowerCase() !== payEmail) {
          return send(res, 404, { error: 'Payment Not Verified: Email does not match this Payment ID.' });
        }

        let ok = await store.findPair(payId, payEmail);
        if (!ok && existing && existing.status === 'paid' && !cleanEmail(existing.email)) {
          await store.claimEmail(payEmail, payId);
          ok = await store.findPair(payId, payEmail);
        }
        if (!ok && (!existing || existing.status === 'pending')) {
          ok = await fetchRazorpayPayment(payId, payEmail);
        }
        if (!ok) {
          return send(res, 404, { error: 'Payment Not Verified: No captured ₹199 Razorpay payment found.' });
        }
        const verifiedRow = await store.findByPaymentId(payId);
        setSession(req, res, { paymentId: payId, email: payEmail, username: verifiedRow?.username });
        return send(res, 200, { ok: true, paymentId: payId, whatsappUrl: GROUP });
      }

      // 6. Payment Link signed redirect callback (verifies HMAC + live Razorpay capture)
      if (pathname === '/api/verify-callback') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
        if (!GROUP || !KEY_SECRET) {
          return send(res, 503, { error: 'Instant callback verification is not configured.' });
        }
        const {
          razorpay_payment_id: pid,
          razorpay_payment_link_id: plid,
          razorpay_payment_link_reference_id: ref = '',
          razorpay_payment_link_status: status,
          razorpay_signature: gotSig,
        } = getJson();
        const cleanPid = normalizePaymentId(pid);
        if (!cleanPid || !plid || status !== 'paid' || !gotSig || (LINK && plid !== LINK)) {
          return send(res, 400, { error: 'Invalid payment callback.' });
        }
        const expected = Buffer.from(
          crypto.createHmac('sha256', KEY_SECRET).update(`${plid}|${ref}|${status}|${cleanPid}`).digest('hex')
        );
        const got = Buffer.from(String(gotSig));
        if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) {
          return send(res, 400, { error: 'Signature verification failed.' });
        }

        if (KEY_ID) {
          const ok = await fetchRazorpayPayment(cleanPid, null);
          if (!ok) {
            return send(res, 400, { error: 'Payment Not Verified: Could not confirm captured ₹199 payment.' });
          }
        }
        const row = await store.findByPaymentId(cleanPid);
        if (row?.status === 'refunded') return send(res, 403, { error: 'This payment has been refunded.' });
        setSession(req, res, { paymentId: cleanPid, email: row?.email, username: row?.username });
        return send(res, 200, {
          ok: true,
          paymentId: cleanPid,
          email: row?.email || null,
          username: row?.username || null,
          amountPaid: 199,
          whatsappUrl: GROUP,
        });
      }

      return send(res, 404, { error: 'Not found' });
    }

    if (pathname === '/api/status') {
      const sess = await getSession(req);
      return send(
        res,
        200,
        sess ? { verified: true, paymentId: sess.payment_id, email: sess.email, username: sess.username } : { verified: false }
      );
    }

    if (pathname === '/api/whatsapp-link') {
      const sess = await getSession(req);
      if (!sess) return send(res, 401, { error: 'Unauthorized. Payment verification required.' });
      if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
      return send(res, 200, {
        verified: true,
        paymentId: sess.payment_id,
        email: sess.email,
        username: sess.username,
        amountPaid: 199,
        url: GROUP,
      });
    }

    if (pathname === '/join') {
      const sess = await getSession(req);
      if (!sess) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('Unauthorized: Verified payment required.');
      }
      if (!GROUP) {
        res.writeHead(503);
        return res.end('Group access is not configured yet.');
      }
      res.writeHead(302, { Location: GROUP, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      return res.end();
    }

    if (pathname === '/confirmed') {
      const sess = await getSession(req);
      if (!sess) {
        if (String(req.headers.accept || '').includes('text/html')) {
          res.writeHead(302, { Location: '/success.html', 'Cache-Control': 'no-store' });
          return res.end();
        }
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('Unauthorized: Verified payment required.');
      }
      const view = readConfirmedView();
      if (!view) {
        res.writeHead(500);
        return res.end('Confirmation view missing.');
      }
      res.writeHead(200, { 'Content-Type': types['.html'], 'Cache-Control': 'no-store' });
      return res.end(view);
    }

    const asset = readPublicFile(pathname);
    if (!asset) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(asset.filePath)] || 'application/octet-stream' });
    return res.end(asset.data);
  } catch (err) {
    console.error('Unhandled request error:', err);
    if (!res.headersSent) {
      return send(res, 500, { error: 'Internal server error' });
    }
    return res.end();
  }
};
