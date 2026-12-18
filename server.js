const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const {
  RAZORPAY_WEBHOOK_SECRET: SECRET,
  RAZORPAY_KEY_ID: KEY_ID,
  RAZORPAY_KEY_SECRET: KEY_SECRET,
  WHATSAPP_GROUP_URL: GROUP,
  PAYMENT_LINK_ID: LINK,
  PORT = 3000,
  DB_PATH = 'registrations.db',
} = process.env;

const WORKSHOP_AMOUNT = 19900;
const PAYMENT_LINK_URL = 'https://rzp.io/rzp/8pKfC5IY';

const db = new DatabaseSync(DB_PATH);
db.exec('CREATE TABLE IF NOT EXISTS reg(payment_id TEXT PRIMARY KEY,email TEXT,contact TEXT,status TEXT,at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(email,contact))');
db.exec('CREATE TABLE IF NOT EXISTS session(token TEXT PRIMARY KEY,payment_id TEXT,expires INTEGER)');

const regCols = new Set(db.prepare('PRAGMA table_info(reg)').all().map((c) => c.name));
if (!regCols.has('username')) db.exec('ALTER TABLE reg ADD COLUMN username TEXT');
if (!regCols.has('order_id')) db.exec('ALTER TABLE reg ADD COLUMN order_id TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_reg_email ON reg(LOWER(email))');
db.exec('CREATE INDEX IF NOT EXISTS idx_reg_username ON reg(LOWER(username))');
db.exec('CREATE INDEX IF NOT EXISTS idx_reg_order ON reg(order_id)');

const addS = db.prepare('INSERT INTO session VALUES(?,?,?)');
const findS = db.prepare(
  "SELECT r.payment_id, r.email, r.username FROM session s JOIN reg r USING(payment_id) WHERE s.token=? AND s.expires>? AND r.status='paid'"
);
const upsertPaid = db.prepare(`
  INSERT INTO reg(payment_id,email,contact,status,username,order_id)
  VALUES(?,?,?,'paid',?,?)
  ON CONFLICT(payment_id) DO UPDATE SET
    email=COALESCE(excluded.email, reg.email),
    contact=COALESCE(NULLIF(excluded.contact,''), reg.contact),
    username=COALESCE(excluded.username, reg.username),
    order_id=COALESCE(excluded.order_id, reg.order_id),
    status='paid'
`);
const findPaidByEmail = db.prepare(
  "SELECT payment_id, email, username, status, at FROM reg WHERE LOWER(email)=LOWER(?) AND status='paid' LIMIT 1"
);
const findLatestByEmail = db.prepare(`
  SELECT payment_id, email, username, contact, status, order_id, at
  FROM reg
  WHERE LOWER(email)=LOWER(?)
  ORDER BY CASE status WHEN 'paid' THEN 0 WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, at DESC
  LIMIT 1
`);
const findPendingByEmail = db.prepare(
  "SELECT payment_id, email, username, order_id FROM reg WHERE LOWER(email)=LOWER(?) AND status!='paid' LIMIT 1"
);
const findByOrderId = db.prepare('SELECT payment_id, email, username, status FROM reg WHERE order_id=? LIMIT 1');
const insertPending = db.prepare(
  "INSERT INTO reg(payment_id,email,contact,status,username,order_id) VALUES(?,?,'','pending',?,?)"
);
const updatePendingByRow = db.prepare(
  "UPDATE reg SET username=COALESCE(?, username), order_id=?, status='pending', at=CURRENT_TIMESTAMP WHERE payment_id=?"
);
const markOrderPaid = db.prepare(
  "UPDATE reg SET payment_id=?, email=COALESCE(?, email), contact=COALESCE(NULLIF(?,''), contact), username=COALESCE(?, username), status='paid', at=CURRENT_TIMESTAMP WHERE order_id=?"
);
const markOrderStatus = db.prepare("UPDATE reg SET status=? WHERE order_id=? AND status!='paid'");
const deletePendingEmail = db.prepare("DELETE FROM reg WHERE LOWER(email)=LOWER(?) AND status='pending'");
const addCb = db.prepare("INSERT OR IGNORE INTO reg(payment_id,email,contact,status) VALUES(?,NULL,NULL,'paid')");
const claimEmail = db.prepare("UPDATE reg SET email=? WHERE payment_id=? AND status='paid' AND (email IS NULL OR email='')");
const getStatus = db.prepare('SELECT email,username,status,order_id FROM reg WHERE payment_id=?');
const revoke = db.prepare("UPDATE reg SET status='refunded' WHERE payment_id=?");
const find = db.prepare("SELECT 1 FROM reg WHERE payment_id=? AND LOWER(email)=LOWER(?) AND status='paid'");

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.webp': 'image/webp',
  '.png': 'image/png',
};

const hits = new Map();
setInterval(() => hits.clear(), 600000).unref();

const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

const cleanEmail = (val) => {
  const s = String(val || '').trim().toLowerCase();
  return !s || s === 'void@razorpay.com' ? null : s;
};

const cleanText = (val) => {
  const s = String(val || '').trim();
  return s || null;
};

const normalizePaymentId = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return '';
  return /^pay_/i.test(s) ? 'pay_' + s.slice(4) : 'pay_' + s;
};

const isRateLimited = (req) => {
  const ip = req.socket.remoteAddress;
  const n = (hits.get(ip) || 0) + 1;
  hits.set(ip, n);
  return n > 60;
};

const getSession = (req) => {
  const token = /(?:^|; )session=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
  if (!token) return null;
  return findS.get(token, Date.now()) || null;
};

const setSession = (req, res, paymentId) => {
  const token = crypto.randomBytes(32).toString('hex');
  addS.run(token, paymentId, Date.now() + 86400000);
  const isHttps = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader(
    'Set-Cookie',
    `session=${token}; HttpOnly;${isHttps ? ' Secure;' : ''} SameSite=Lax; Path=/; Max-Age=86400`
  );
};

const razorpayAuth = () => 'Basic ' + Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64');

const savePaidPayment = ({ paymentId, email, contact, username, orderId }) => {
  const em = cleanEmail(email);
  const existingOrder = orderId ? findByOrderId.get(orderId) : null;
  if (existingOrder) {
    markOrderPaid.run(paymentId, em, String(contact || ''), cleanText(username), orderId);
    return;
  }
  if (em) deletePendingEmail.run(em);
  try {
    upsertPaid.run(paymentId, em, String(contact || ''), cleanText(username), orderId || null);
  } catch {
    const existingByEmail = em ? findPendingByEmail.get(em) : null;
    if (existingByEmail) {
      db.prepare(
        "UPDATE reg SET payment_id=?, contact=?, status='paid', username=COALESCE(?, username), order_id=COALESCE(?, order_id) WHERE payment_id=?"
      ).run(paymentId, String(contact || ''), cleanText(username), orderId || null, existingByEmail.payment_id);
    }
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
    if (p.amount_refunded >= p.amount) {
      revoke.run(p.id);
      return false;
    }
    const rzpEmail = cleanEmail(p.email);
    if (rzpEmail && rzpEmail !== payEmail) return false;
    savePaidPayment({
      paymentId: p.id,
      email: payEmail,
      contact: p.contact,
      orderId: p.order_id,
    });
    return true;
  } catch {
    return false;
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
        !(p.amount_refunded >= p.amount)
    );
    if (captured) {
      const em = cleanEmail(captured.email) || cleanEmail(fallbackEmail);
      savePaidPayment({
        paymentId: captured.id,
        email: em,
        contact: captured.contact,
        username: fallbackUsername,
        orderId,
      });
      return { status: 'paid', paymentId: captured.id, email: em };
    }
    if (items.some((p) => p.status === 'failed')) {
      markOrderStatus.run('failed', orderId);
      return { status: 'failed' };
    }
    return null;
  } catch {
    return null;
  }
};

const createRazorpayOrder = async ({ email, username }) => {
  if (!KEY_ID || !KEY_SECRET) return null;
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
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
};

http.createServer((req, res) => {
  if (req.method === 'POST') {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e5) req.destroy();
      else chunks.push(c);
    });
    req.on('end', async () => {
      try {
        const raw = Buffer.concat(chunks);

        if (req.url === '/api/webhook') {
          if (!SECRET) return send(res, 503, { error: 'Webhook not configured' });
          const sig = Buffer.from(crypto.createHmac('sha256', SECRET).update(raw).digest('hex'));
          const got = Buffer.from(String(req.headers['x-razorpay-signature'] || ''));
          if (sig.length !== got.length || !crypto.timingSafeEqual(sig, got)) {
            return send(res, 400, { error: 'Bad signature' });
          }
          const { event, payload } = JSON.parse(raw);
          const p = payload?.payment?.entity;
          if (
            (event === 'payment.captured' || event === 'payment_link.paid') &&
            p?.status === 'captured' &&
            p.amount === WORKSHOP_AMOUNT &&
            p.currency === 'INR' &&
            (!LINK || payload.payment_link?.entity?.id === LINK)
          ) {
            savePaidPayment({
              paymentId: p.id,
              email: p.email,
              contact: p.contact,
              username: p.notes?.username,
              orderId: p.order_id,
            });
          }
          if (event === 'payment.failed' && p?.order_id) {
            markOrderStatus.run('failed', p.order_id);
          }
          if (event === 'refund.processed' && p && p.amount_refunded >= p.amount) {
            revoke.run(p.id);
          }
          return send(res, 200, { ok: true });
        }

        if (req.url === '/api/create-order') {
          if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
          const body = JSON.parse(raw);
          const email = cleanEmail(body.email);
          const username = cleanText(body.username);
          if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return send(res, 400, { error: 'Please enter a valid email address.' });
          }
          if (!username || username.length < 2) {
            return send(res, 400, { error: 'Please enter your name or username.' });
          }

          // Strictly prevent duplicate registrations/payments WITHOUT granting session or leaking WhatsApp link
          const alreadyPaid = findPaidByEmail.get(email);
          if (alreadyPaid) {
            return send(res, 409, {
              duplicate: true,
              status: 'paid',
              message:
                'This email is already registered and paid. Use "Already Registered? Check Payment Status" with your authorization details to access your link.',
            });
          }

          const order = await createRazorpayOrder({ email, username });
          const orderId = order?.id || null;
          const pending = findPendingByEmail.get(email);
          if (pending) {
            updatePendingByRow.run(username, orderId, pending.payment_id);
          } else {
            const tempId = 'pending_' + (orderId || crypto.randomBytes(8).toString('hex'));
            insertPending.run(tempId, email, username, orderId);
          }

          if (!orderId) {
            return send(res, 200, {
              ok: true,
              mode: 'payment_link',
              paymentLinkUrl: PAYMENT_LINK_URL,
            });
          }

          return send(res, 200, {
            ok: true,
            mode: 'checkout',
            keyId: KEY_ID,
            orderId,
            amount: WORKSHOP_AMOUNT,
            currency: 'INR',
            email,
            username,
            paymentLinkUrl: PAYMENT_LINK_URL,
          });
        }

        if (req.url === '/api/verify-payment') {
          if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
          if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
          if (!KEY_SECRET) return send(res, 503, { error: 'Payment verification key is not configured.' });

          const {
            razorpay_order_id: oid,
            razorpay_payment_id: pid,
            razorpay_signature: gotSig,
            email,
            username,
          } = JSON.parse(raw);
          const payId = normalizePaymentId(pid);
          if (!oid || !payId || !gotSig) {
            return send(res, 400, { error: 'Missing Razorpay payment verification details.' });
          }

          const expected = Buffer.from(
            crypto.createHmac('sha256', KEY_SECRET).update(`${oid}|${payId}`).digest('hex')
          );
          const got = Buffer.from(String(gotSig));
          if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) {
            markOrderStatus.run('failed', String(oid));
            return send(res, 400, { error: 'Invalid payment signature. Payment could not be verified.' });
          }

          const existing = getStatus.get(payId);
          if (existing?.status === 'refunded') {
            return send(res, 403, { error: 'This payment has been refunded.' });
          }

          let contact = '';
          let rzpEmail = cleanEmail(email);
          if (KEY_ID) {
            try {
              const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payId)}`, {
                headers: { Authorization: razorpayAuth() },
              });
              if (r.ok) {
                const p = await r.json();
                if (
                  p.amount !== WORKSHOP_AMOUNT ||
                  p.currency !== 'INR' ||
                  (p.status !== 'captured' && p.status !== 'authorized')
                ) {
                  return send(res, 400, { error: 'Payment amount or status did not match workshop registration.' });
                }
                if (p.amount_refunded >= p.amount) {
                  revoke.run(payId);
                  return send(res, 403, { error: 'This payment has been refunded.' });
                }
                contact = String(p.contact || '');
                rzpEmail = cleanEmail(p.email) || rzpEmail;
              }
            } catch {
              // Signature already verified
            }
          }

          savePaidPayment({
            paymentId: payId,
            email: rzpEmail,
            contact,
            username,
            orderId: String(oid),
          });
          setSession(req, res, payId);
          return send(res, 200, {
            ok: true,
            status: 'paid',
            paymentId: payId,
            email: rzpEmail,
            whatsappUrl: GROUP,
          });
        }

        if (req.url === '/api/check-status') {
          if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
          const body = JSON.parse(raw);
          const email = cleanEmail(body.email || body.query);
          const rawProofId = body.paymentId ? normalizePaymentId(body.paymentId) : '';
          if (!email) {
            return send(res, 400, { error: 'Please enter your registered email address.' });
          }

          let row = findLatestByEmail.get(email);
          if (!row) {
            return send(res, 200, { found: false, status: 'not_found' });
          }

          if (row.status === 'pending' && row.order_id) {
            const synced = await syncPendingOrderFromRazorpay(row.order_id, row.email, row.username);
            if (synced?.status === 'paid') {
              row = findLatestByEmail.get(email) || { ...row, status: 'paid', payment_id: synced.paymentId };
            } else if (synced?.status === 'failed') {
              row.status = 'failed';
            }
          }

          if (row.status === 'paid') {
            if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
            const sess = getSession(req);
            const hasSessionAuth = Boolean(sess && sess.payment_id === row.payment_id);
            const hasReceiptAuth = Boolean(rawProofId && rawProofId === row.payment_id);

            // Prevent unauthorized access by someone merely entering another student's email
            if (!hasSessionAuth && !hasReceiptAuth) {
              return send(res, 401, {
                found: true,
                status: 'verification_required',
                requiresProof: true,
                message:
                  'Registration found. Enter your Razorpay Payment ID from your receipt to verify ownership and unlock the WhatsApp group link.',
              });
            }

            setSession(req, res, row.payment_id);
            return send(res, 200, {
              found: true,
              status: 'paid',
              verified: true,
              paymentId: row.payment_id,
              whatsappUrl: GROUP,
            });
          }

          return send(res, 200, {
            found: true,
            status: row.status,
          });
        }

        if (req.url === '/api/verify') {
          if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
          if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
          const { id, email } = JSON.parse(raw);
          const payId = normalizePaymentId(id);
          const payEmail = cleanEmail(email);
          if (!payId || !payEmail) return send(res, 400, { error: 'Please enter both Payment ID and email.' });

          const existing = getStatus.get(payId);
          if (existing?.status === 'refunded' || existing?.status === 'failed') {
            return send(res, 404, {
              error: 'No verified payment found yet. Check both details, or wait a minute and try again.',
            });
          }

          let ok = Boolean(find.get(payId, payEmail));
          if (!ok && existing?.status === 'paid' && !cleanEmail(existing.email)) {
            claimEmail.run(payEmail, payId);
            ok = Boolean(find.get(payId, payEmail));
          }
          if (!ok && (!existing || existing.status === 'pending')) {
            ok = await fetchRazorpayPayment(payId, payEmail);
          }
          if (!ok) {
            return send(res, 404, {
              error: 'No verified payment found yet. Check both details, or wait a minute and try again.',
            });
          }
          setSession(req, res, payId);
          return send(res, 200, { ok: true, paymentId: payId, whatsappUrl: GROUP });
        }

        if (req.url === '/api/verify-callback') {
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
          } = JSON.parse(raw);
          if (!pid || !plid || status !== 'paid' || !gotSig || (LINK && plid !== LINK)) {
            return send(res, 400, { error: 'Invalid payment callback.' });
          }
          const expected = Buffer.from(
            crypto.createHmac('sha256', KEY_SECRET).update(`${plid}|${ref}|${status}|${pid}`).digest('hex')
          );
          const got = Buffer.from(String(gotSig));
          if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) {
            return send(res, 400, { error: 'Signature verification failed.' });
          }
          const cleanPid = normalizePaymentId(pid);
          const existing = getStatus.get(cleanPid);
          if (existing?.status === 'refunded') return send(res, 403, { error: 'This payment has been refunded.' });
          addCb.run(cleanPid);
          setSession(req, res, cleanPid);
          return send(res, 200, { ok: true, paymentId: cleanPid, whatsappUrl: GROUP });
        }

        send(res, 404, { error: 'Not found' });
      } catch {
        send(res, 400, { error: 'Invalid request' });
      }
    });
    return;
  }

  const name = req.url.split('?')[0];
  if (name === '/api/status') {
    const sess = getSession(req);
    return send(res, 200, sess ? { verified: true, paymentId: sess.payment_id } : { verified: false });
  }

  if (name === '/api/whatsapp-link') {
    const sess = getSession(req);
    if (!sess) {
      return send(res, 401, { error: 'Unauthorized. Payment verification required.' });
    }
    if (!GROUP) {
      return send(res, 503, { error: 'Group access is not configured yet.' });
    }
    return send(res, 200, { verified: true, paymentId: sess.payment_id, url: GROUP });
  }

  if (name === '/join') {
    const sess = getSession(req);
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

  if (name === '/confirmed') {
    const sess = getSession(req);
    if (!sess) {
      if (String(req.headers.accept || '').includes('text/html')) {
        res.writeHead(302, { Location: '/success.html', 'Cache-Control': 'no-store' });
        return res.end();
      }
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Unauthorized: Verified payment required.');
    }
    res.writeHead(200, { 'Content-Type': types['.html'], 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(path.join(__dirname, 'views', 'confirmed.html')));
  }

  const file = path.join(__dirname, 'public', path.basename(name === '/' ? 'index.html' : name));
  fs.readFile(file, (e, d) => {
    if (e) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(d);
  });
}).listen(PORT, () => console.log('http://localhost:' + PORT));
