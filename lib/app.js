const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const WORKSHOP_AMOUNT = 19900;
const PAYMENT_LINK_URL = 'https://rzp.io/rzp/8pKfC5IY';
const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);

const {
  RAZORPAY_WEBHOOK_SECRET: SECRET,
  RAZORPAY_KEY_ID: KEY_ID,
  RAZORPAY_KEY_SECRET: KEY_SECRET,
  SESSION_SECRET,
  WHATSAPP_GROUP_URL: GROUP,
  PAYMENT_LINK_ID: LINK,
  DB_PATH,
} = process.env;

const RESOLVED_DB_PATH = DB_PATH || (IS_VERCEL ? '/tmp/registrations.db' : 'registrations.db');
const FALLBACK_JSON_PATH = IS_VERCEL ? '/tmp/registrations.json' : null;
const SIGNING_SECRET = SESSION_SECRET || KEY_SECRET || SECRET || crypto.randomBytes(32).toString('hex');

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.webp': 'image/webp',
  '.png': 'image/png',
};

const hits = new Map();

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

// Initialize SQLite locally; on Vercel serverless use /tmp JSON store + stateless HMAC + Razorpay API
function createStore() {
  try {
    if (IS_VERCEL) throw new Error('Serverless environment uses /tmp fallback store');
    const sqliteBuiltin = 'node:' + 'sqlite';
    const { DatabaseSync } = require(sqliteBuiltin);
    const db = new DatabaseSync(RESOLVED_DB_PATH);
    db.exec('CREATE TABLE IF NOT EXISTS reg(payment_id TEXT PRIMARY KEY,email TEXT,contact TEXT,status TEXT,at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(email,contact))');
    db.exec('CREATE TABLE IF NOT EXISTS session(token TEXT PRIMARY KEY,payment_id TEXT,expires INTEGER)');

    const regCols = new Set(db.prepare('PRAGMA table_info(reg)').all().map((c) => c.name));
    if (!regCols.has('username')) db.exec('ALTER TABLE reg ADD COLUMN username TEXT');
    if (!regCols.has('order_id')) db.exec('ALTER TABLE reg ADD COLUMN order_id TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_reg_email ON reg(LOWER(email))');
    db.exec('CREATE INDEX IF NOT EXISTS idx_reg_username ON reg(LOWER(username))');
    db.exec('CREATE INDEX IF NOT EXISTS idx_reg_order ON reg(order_id)');

    const stmts = {
      addS: db.prepare('INSERT OR REPLACE INTO session VALUES(?,?,?)'),
      findS: db.prepare("SELECT r.payment_id, r.email, r.username FROM session s JOIN reg r USING(payment_id) WHERE s.token=? AND s.expires>? AND r.status='paid'"),
      upsertPaid: db.prepare(`
        INSERT INTO reg(payment_id,email,contact,status,username,order_id)
        VALUES(?,?,?,'paid',?,?)
        ON CONFLICT(payment_id) DO UPDATE SET
          email=COALESCE(excluded.email, reg.email),
          contact=COALESCE(NULLIF(excluded.contact,''), reg.contact),
          username=COALESCE(excluded.username, reg.username),
          order_id=COALESCE(excluded.order_id, reg.order_id),
          status='paid'
      `),
      findPaidByEmail: db.prepare("SELECT payment_id, email, username, status, at FROM reg WHERE LOWER(email)=LOWER(?) AND status='paid' LIMIT 1"),
      findLatestByEmail: db.prepare(`
        SELECT payment_id, email, username, contact, status, order_id, at
        FROM reg
        WHERE LOWER(email)=LOWER(?)
        ORDER BY CASE status WHEN 'paid' THEN 0 WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, at DESC
        LIMIT 1
      `),
      findPendingByEmail: db.prepare("SELECT payment_id, email, username, order_id FROM reg WHERE LOWER(email)=LOWER(?) AND status!='paid' LIMIT 1"),
      findByOrderId: db.prepare('SELECT payment_id, email, username, status FROM reg WHERE order_id=? LIMIT 1'),
      insertPending: db.prepare("INSERT INTO reg(payment_id,email,contact,status,username,order_id) VALUES(?,?,'','pending',?,?)"),
      updatePendingByRow: db.prepare("UPDATE reg SET username=COALESCE(?, username), order_id=?, status='pending', at=CURRENT_TIMESTAMP WHERE payment_id=?"),
      markOrderPaid: db.prepare("UPDATE reg SET payment_id=?, email=COALESCE(?, email), contact=COALESCE(NULLIF(?,''), contact), username=COALESCE(?, username), status='paid', at=CURRENT_TIMESTAMP WHERE order_id=?"),
      markOrderStatus: db.prepare("UPDATE reg SET status=? WHERE order_id=? AND status!='paid'"),
      deletePendingEmail: db.prepare("DELETE FROM reg WHERE LOWER(email)=LOWER(?) AND status='pending'"),
      addCb: db.prepare("INSERT OR IGNORE INTO reg(payment_id,email,contact,status) VALUES(?,NULL,NULL,'paid')"),
      claimEmail: db.prepare("UPDATE reg SET email=? WHERE payment_id=? AND status='paid' AND (email IS NULL OR email='')"),
      getStatus: db.prepare('SELECT email,username,status,order_id FROM reg WHERE payment_id=?'),
      revoke: db.prepare("UPDATE reg SET status='refunded' WHERE payment_id=?"),
      find: db.prepare("SELECT 1 FROM reg WHERE payment_id=? AND LOWER(email)=LOWER(?) AND status='paid'"),
      updateRowById: db.prepare("UPDATE reg SET payment_id=?, contact=?, status='paid', username=COALESCE(?, username), order_id=COALESCE(?, order_id) WHERE payment_id=?"),
    };

    return {
      findPaidByEmail: (email) => stmts.findPaidByEmail.get(email),
      findLatestByEmail: (email) => stmts.findLatestByEmail.get(email),
      getStatus: (paymentId) => stmts.getStatus.get(paymentId),
      findPair: (paymentId, email) => Boolean(stmts.find.get(paymentId, email)),
      claimEmail: (email, paymentId) => stmts.claimEmail.run(email, paymentId),
      addCallbackPaid: (paymentId) => stmts.addCb.run(paymentId),
      revoke: (paymentId) => stmts.revoke.run(paymentId),
      markOrderStatus: (status, orderId) => stmts.markOrderStatus.run(status, orderId),
      upsertPending: ({ email, username, orderId }) => {
        const pending = stmts.findPendingByEmail.get(email);
        if (pending) {
          stmts.updatePendingByRow.run(username, orderId, pending.payment_id);
        } else {
          const tempId = 'pending_' + (orderId || crypto.randomBytes(8).toString('hex'));
          stmts.insertPending.run(tempId, email, username, orderId);
        }
      },
      savePaid: ({ paymentId, email, contact, username, orderId }) => {
        const em = cleanEmail(email);
        const existingOrder = orderId ? stmts.findByOrderId.get(orderId) : null;
        if (existingOrder) {
          stmts.markOrderPaid.run(paymentId, em, String(contact || ''), cleanText(username), orderId);
          return;
        }
        if (em) stmts.deletePendingEmail.run(em);
        try {
          stmts.upsertPaid.run(paymentId, em, String(contact || ''), cleanText(username), orderId || null);
        } catch {
          const existingByEmail = em ? stmts.findPendingByEmail.get(em) : null;
          if (existingByEmail) {
            stmts.updateRowById.run(paymentId, String(contact || ''), cleanText(username), orderId || null, existingByEmail.payment_id);
          }
        }
      },
      saveSession: (token, paymentId, expires) => stmts.addS.run(token, paymentId, expires),
      findSession: (token, now) => stmts.findS.get(token, now) || null,
    };
  } catch (err) {
    console.warn('SQLite unavailable, using fallback store:', err.message);
    const state = { reg: [], sessions: {} };
    if (FALLBACK_JSON_PATH) {
      try {
        if (fs.existsSync(FALLBACK_JSON_PATH)) {
          Object.assign(state, JSON.parse(fs.readFileSync(FALLBACK_JSON_PATH, 'utf8')));
        }
      } catch {}
    }
    const persist = () => {
      if (!FALLBACK_JSON_PATH) return;
      try {
        fs.writeFileSync(FALLBACK_JSON_PATH, JSON.stringify(state));
      } catch {}
    };
    const rank = { paid: 0, pending: 1, failed: 2, refunded: 3 };

    return {
      findPaidByEmail: (email) => state.reg.find((r) => r.email && r.email.toLowerCase() === email.toLowerCase() && r.status === 'paid') || null,
      findLatestByEmail: (email) => {
        const matches = state.reg.filter((r) => r.email && r.email.toLowerCase() === email.toLowerCase());
        matches.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
        return matches[0] || null;
      },
      getStatus: (paymentId) => state.reg.find((r) => r.payment_id === paymentId) || null,
      findPair: (paymentId, email) =>
        state.reg.some((r) => r.payment_id === paymentId && r.email && r.email.toLowerCase() === email.toLowerCase() && r.status === 'paid'),
      claimEmail: (email, paymentId) => {
        const r = state.reg.find((x) => x.payment_id === paymentId && x.status === 'paid' && !x.email);
        if (r) {
          r.email = email;
          persist();
        }
      },
      addCallbackPaid: (paymentId) => {
        if (!state.reg.some((r) => r.payment_id === paymentId)) {
          state.reg.push({ payment_id: paymentId, email: null, contact: '', status: 'paid', username: null, order_id: null, at: new Date().toISOString() });
          persist();
        }
      },
      revoke: (paymentId) => {
        const r = state.reg.find((x) => x.payment_id === paymentId);
        if (r) {
          r.status = 'refunded';
          persist();
        }
      },
      markOrderStatus: (status, orderId) => {
        const r = state.reg.find((x) => x.order_id === orderId && x.status !== 'paid');
        if (r) {
          r.status = status;
          persist();
        }
      },
      upsertPending: ({ email, username, orderId }) => {
        const p = state.reg.find((x) => x.email && x.email.toLowerCase() === email.toLowerCase() && x.status !== 'paid');
        if (p) {
          p.username = username || p.username;
          p.order_id = orderId;
          p.status = 'pending';
        } else {
          state.reg.push({
            payment_id: 'pending_' + (orderId || crypto.randomBytes(8).toString('hex')),
            email,
            contact: '',
            status: 'pending',
            username,
            order_id: orderId,
            at: new Date().toISOString(),
          });
        }
        persist();
      },
      savePaid: ({ paymentId, email, contact, username, orderId }) => {
        const em = cleanEmail(email);
        state.reg = state.reg.filter((x) => !(x.email && em && x.email.toLowerCase() === em && x.status === 'pending' && x.order_id !== orderId));
        let row = (orderId && state.reg.find((x) => x.order_id === orderId)) || state.reg.find((x) => x.payment_id === paymentId);
        if (row) {
          row.payment_id = paymentId;
          if (em) row.email = em;
          if (contact) row.contact = String(contact);
          if (username) row.username = cleanText(username);
          if (orderId) row.order_id = orderId;
          row.status = 'paid';
        } else {
          state.reg.push({
            payment_id: paymentId,
            email: em,
            contact: String(contact || ''),
            status: 'paid',
            username: cleanText(username),
            order_id: orderId || null,
            at: new Date().toISOString(),
          });
        }
        persist();
      },
      saveSession: (token, paymentId, expires) => {
        state.sessions[token] = { payment_id: paymentId, expires };
        persist();
      },
      findSession: (token, now) => {
        const s = state.sessions[token];
        if (!s || s.expires <= now) return null;
        const r = state.reg.find((x) => x.payment_id === s.payment_id && x.status === 'paid');
        return r ? { payment_id: r.payment_id, email: r.email, username: r.username } : null;
      },
    };
  }
}

const store = createStore();

const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

const isRateLimited = (req) => {
  const now = Date.now();
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const entry = hits.get(ip);
  if (!entry || entry.resetAt <= now) {
    hits.set(ip, { count: 1, resetAt: now + 600000 });
    return false;
  }
  entry.count += 1;
  return entry.count > 60;
};

// Stateless HMAC-signed token (works across Vercel serverless instances) + local store check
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
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.pid || !parsed.exp || parsed.exp <= Date.now()) return null;
    const row = store.getStatus(parsed.pid);
    if (row && row.status === 'refunded') return null;
    return { payment_id: parsed.pid, email: parsed.em || row?.email || null };
  } catch {
    return null;
  }
};

const getSession = (req) => {
  const cookieHeader = String(req.headers.cookie || '');
  const signedMatch = /(?:^|; )session=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/.exec(cookieHeader)?.[1];
  if (signedMatch) {
    const verified = verifySignedToken(signedMatch);
    if (verified) return verified;
  }
  const hexMatch = /(?:^|; )session=([a-f0-9]{64})/.exec(cookieHeader)?.[1];
  if (hexMatch) return store.findSession(hexMatch, Date.now());
  return null;
};

const setSession = (req, res, paymentId, email = null) => {
  const exp = Date.now() + 86400000;
  const token = signToken({ pid: paymentId, em: cleanEmail(email), exp });
  try {
    store.saveSession(crypto.createHash('sha256').update(token).digest('hex'), paymentId, exp);
  } catch {}
  const isHttps = Boolean(req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https');
  res.setHeader(
    'Set-Cookie',
    `session=${token}; HttpOnly;${isHttps ? ' Secure;' : ''} SameSite=Lax; Path=/; Max-Age=86400`
  );
};

const razorpayAuth = () => 'Basic ' + Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64');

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
      store.revoke(p.id);
      return false;
    }
    const rzpEmail = cleanEmail(p.email) || cleanEmail(p.notes?.email);
    if (rzpEmail && rzpEmail !== payEmail) return false;
    store.savePaid({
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

// Look up recent captured ₹199 payments by email from Razorpay API (survives Vercel serverless cold starts)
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
      if (p.amount_refunded >= p.amount) return false;
      const pe = cleanEmail(p.email);
      const ne = cleanEmail(p.notes?.email);
      return pe === target || ne === target;
    });
    if (!match) return null;
    store.savePaid({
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
        !(p.amount_refunded >= p.amount)
    );
    if (captured) {
      const em = cleanEmail(captured.email) || cleanEmail(captured.notes?.email) || cleanEmail(fallbackEmail);
      store.savePaid({
        paymentId: captured.id,
        email: em,
        contact: captured.contact,
        username: fallbackUsername,
        orderId,
      });
      return { status: 'paid', paymentId: captured.id, email: em };
    }
    if (items.some((p) => p.status === 'failed')) {
      store.markOrderStatus('failed', orderId);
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

// Supports both raw Node http streams and Vercel pre-parsed req.body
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

      if (pathname === '/api/webhook') {
        if (!SECRET) return send(res, 503, { error: 'Webhook not configured' });
        const sig = Buffer.from(crypto.createHmac('sha256', SECRET).update(raw).digest('hex'));
        const got = Buffer.from(String(req.headers['x-razorpay-signature'] || ''));
        if (sig.length !== got.length || !crypto.timingSafeEqual(sig, got)) {
          return send(res, 400, { error: 'Bad signature' });
        }
        const { event, payload } = getJson();
        const p = payload?.payment?.entity;
        if (
          (event === 'payment.captured' || event === 'payment_link.paid') &&
          p?.status === 'captured' &&
          p.amount === WORKSHOP_AMOUNT &&
          p.currency === 'INR' &&
          (!LINK || payload.payment_link?.entity?.id === LINK)
        ) {
          store.savePaid({
            paymentId: p.id,
            email: p.email || p.notes?.email,
            contact: p.contact,
            username: p.notes?.username,
            orderId: p.order_id,
          });
        }
        if (event === 'payment.failed' && p?.order_id) {
          store.markOrderStatus('failed', p.order_id);
        }
        if (event === 'refund.processed' && p && p.amount_refunded >= p.amount) {
          store.revoke(p.id);
        }
        return send(res, 200, { ok: true });
      }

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

        let alreadyPaid = store.findPaidByEmail(email);
        if (!alreadyPaid) {
          alreadyPaid = await findRazorpayPaymentByEmail(email);
        }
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
        store.upsertPending({ email, username, orderId });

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

      if (pathname === '/api/verify-payment') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
        if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
        if (!KEY_SECRET) return send(res, 503, { error: 'Payment verification key is not configured.' });

        const {
          razorpay_order_id: oid,
          razorpay_payment_id: pid,
          razorpay_signature: gotSig,
          email,
          username,
        } = getJson();
        const payId = normalizePaymentId(pid);
        if (!oid || !payId || !gotSig) {
          return send(res, 400, { error: 'Missing Razorpay payment verification details.' });
        }

        const expected = Buffer.from(
          crypto.createHmac('sha256', KEY_SECRET).update(`${oid}|${payId}`).digest('hex')
        );
        const got = Buffer.from(String(gotSig));
        if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) {
          store.markOrderStatus('failed', String(oid));
          return send(res, 400, { error: 'Invalid payment signature. Payment could not be verified.' });
        }

        const existing = store.getStatus(payId);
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
                store.revoke(payId);
                return send(res, 403, { error: 'This payment has been refunded.' });
              }
              contact = String(p.contact || '');
              rzpEmail = cleanEmail(p.email) || cleanEmail(p.notes?.email) || rzpEmail;
            }
          } catch {}
        }

        store.savePaid({
          paymentId: payId,
          email: rzpEmail,
          contact,
          username,
          orderId: String(oid),
        });
        setSession(req, res, payId, rzpEmail);
        return send(res, 200, {
          ok: true,
          status: 'paid',
          paymentId: payId,
          email: rzpEmail,
          whatsappUrl: GROUP,
        });
      }

      if (pathname === '/api/check-status') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
        const body = getJson();
        const email = cleanEmail(body.email || body.query);
        const rawProofId = body.paymentId ? normalizePaymentId(body.paymentId) : '';
        if (!email) {
          return send(res, 400, { error: 'Please enter your registered email address.' });
        }

        let row = store.findLatestByEmail(email);
        if (!row) {
          row = await findRazorpayPaymentByEmail(email);
        }
        if (!row && rawProofId) {
          const verifiedById = await fetchRazorpayPayment(rawProofId, email);
          if (verifiedById) row = store.findLatestByEmail(email);
        }
        if (!row) {
          return send(res, 200, { found: false, status: 'not_found' });
        }

        if (row.status === 'pending' && row.order_id) {
          const synced = await syncPendingOrderFromRazorpay(row.order_id, row.email, row.username);
          if (synced?.status === 'paid') {
            row = store.findLatestByEmail(email) || { ...row, status: 'paid', payment_id: synced.paymentId };
          } else if (synced?.status === 'failed') {
            row.status = 'failed';
          }
        }

        if (row.status === 'paid') {
          if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
          const sess = getSession(req);
          const hasSessionAuth = Boolean(sess && sess.payment_id === row.payment_id);
          const hasReceiptAuth = Boolean(rawProofId && rawProofId === row.payment_id);

          if (!hasSessionAuth && !hasReceiptAuth) {
            return send(res, 401, {
              found: true,
              status: 'verification_required',
              requiresProof: true,
              message:
                'Registration found. Enter your Razorpay Payment ID from your receipt to verify ownership and unlock the WhatsApp group link.',
            });
          }

          setSession(req, res, row.payment_id, row.email);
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

      if (pathname === '/api/verify') {
        if (isRateLimited(req)) return send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' });
        if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
        const { id, email } = getJson();
        const payId = normalizePaymentId(id);
        const payEmail = cleanEmail(email);
        if (!payId || !payEmail) return send(res, 400, { error: 'Please enter both Payment ID and email.' });

        const existing = store.getStatus(payId);
        if (existing?.status === 'refunded' || existing?.status === 'failed') {
          return send(res, 404, {
            error: 'No verified payment found yet. Check both details, or wait a minute and try again.',
          });
        }

        let ok = store.findPair(payId, payEmail);
        if (!ok && existing?.status === 'paid' && !cleanEmail(existing.email)) {
          store.claimEmail(payEmail, payId);
          ok = store.findPair(payId, payEmail);
        }
        if (!ok && (!existing || existing.status === 'pending')) {
          ok = await fetchRazorpayPayment(payId, payEmail);
        }
        if (!ok) {
          return send(res, 404, {
            error: 'No verified payment found yet. Check both details, or wait a minute and try again.',
          });
        }
        setSession(req, res, payId, payEmail);
        return send(res, 200, { ok: true, paymentId: payId, whatsappUrl: GROUP });
      }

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
        const existing = store.getStatus(cleanPid);
        if (existing?.status === 'refunded') return send(res, 403, { error: 'This payment has been refunded.' });
        store.addCallbackPaid(cleanPid);
        setSession(req, res, cleanPid);
        return send(res, 200, { ok: true, paymentId: cleanPid, whatsappUrl: GROUP });
      }

      return send(res, 404, { error: 'Not found' });
    }

    if (pathname === '/api/status') {
      const sess = getSession(req);
      return send(res, 200, sess ? { verified: true, paymentId: sess.payment_id } : { verified: false });
    }

    if (pathname === '/api/whatsapp-link') {
      const sess = getSession(req);
      if (!sess) return send(res, 401, { error: 'Unauthorized. Payment verification required.' });
      if (!GROUP) return send(res, 503, { error: 'Group access is not configured yet.' });
      return send(res, 200, { verified: true, paymentId: sess.payment_id, url: GROUP });
    }

    if (pathname === '/join') {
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

    if (pathname === '/confirmed') {
      const sess = getSession(req);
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
