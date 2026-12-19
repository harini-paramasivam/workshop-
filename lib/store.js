const fs = require('fs');
const crypto = require('crypto');

const cleanEmail = (val) => {
  const s = String(val || '').trim().toLowerCase();
  return !s || s === 'void@razorpay.com' ? null : s;
};

const cleanText = (val) => {
  const s = String(val || '').trim();
  return s || null;
};

const statusRank = { paid: 0, pending: 1, failed: 2, refunded: 3 };
const pickBestRow = (rows) => {
  if (!rows || !rows.length) return null;
  const copy = [...rows];
  copy.sort((a, b) => (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9));
  return copy[0];
};

function createSupabaseStore({ url, serviceKey }) {
  const base = url.replace(/\/+$/, '') + '/rest/v1';
  const headers = (extra = {}) => ({
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
    ...extra,
  });

  const sb = async (path, init = {}) => {
    const r = await fetch(base + path, {
      ...init,
      headers: headers(init.headers),
    });
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { ok: r.ok, status: r.status, data: json, raw: text };
  };

  return {
    kind: 'supabase',
    async findPaidByEmail(email) {
      const em = cleanEmail(email);
      if (!em) return null;
      const r = await sb(`/registrations?email=ilike.${encodeURIComponent(em)}&status=eq.paid&limit=1`);
      return r.ok && Array.isArray(r.data) ? r.data[0] || null : null;
    },
    async findLatestByEmail(email) {
      const em = cleanEmail(email);
      if (!em) return null;
      const r = await sb(`/registrations?email=ilike.${encodeURIComponent(em)}&order=updated_at.desc&limit=10`);
      return r.ok && Array.isArray(r.data) ? pickBestRow(r.data) : null;
    },
    async createRegistration({ username, email, contact }) {
      const em = cleanEmail(email);
      const name = cleanText(username);
      const phone = String(contact || '').trim();
      if (!em || !name || !phone) throw new Error('INVALID_INPUT');

      const existing = await this.findLatestByEmail(em);
      if (existing) {
        return {
          duplicate: true,
          existing: {
            ...existing,
            registrationId: existing.id ? `REG-2027-${String(existing.id).padStart(5, '0')}` : null,
          },
        };
      }

      const r = await sb('/registrations', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({
          username: name,
          email: em,
          contact: phone,
          status: 'pending',
        }),
      });
      if (r.status === 409) {
        const dup = await this.findLatestByEmail(em);
        return {
          duplicate: true,
          existing: dup
            ? { ...dup, registrationId: dup.id ? `REG-2027-${String(dup.id).padStart(5, '0')}` : null }
            : null,
        };
      }
      if (!r.ok || !Array.isArray(r.data) || !r.data[0]) {
        throw new Error(`SUPABASE_INSERT_FAILED:${r.status}:${r.raw || ''}`);
      }
      const row = r.data[0];
      const registrationId = `REG-2027-${String(row.id).padStart(5, '0')}`;
      return {
        duplicate: false,
        registration: {
          id: row.id,
          registrationId,
          username: row.username || name,
          email: row.email || em,
          contact: row.contact || phone,
          status: row.status || 'pending',
          createdAt: row.created_at || new Date().toISOString(),
        },
      };
    },
    async findByOrderId(orderId) {
      if (!orderId) return null;
      const r = await sb(`/registrations?order_id=eq.${encodeURIComponent(orderId)}&limit=1`);
      return r.ok && Array.isArray(r.data) ? r.data[0] || null : null;
    },
    async findByPaymentId(paymentId) {
      if (!paymentId) return null;
      const r = await sb(`/registrations?payment_id=eq.${encodeURIComponent(paymentId)}&limit=1`);
      return r.ok && Array.isArray(r.data) ? r.data[0] || null : null;
    },
    async findPair(paymentId, email) {
      const em = cleanEmail(email);
      if (!paymentId || !em) return false;
      const r = await sb(
        `/registrations?payment_id=eq.${encodeURIComponent(paymentId)}&email=ilike.${encodeURIComponent(em)}&status=eq.paid&limit=1`
      );
      return Boolean(r.ok && Array.isArray(r.data) && r.data[0]);
    },
    async claimEmail(email, paymentId) {
      const em = cleanEmail(email);
      if (!em || !paymentId) return;
      await sb(`/registrations?payment_id=eq.${encodeURIComponent(paymentId)}&status=eq.paid&email=is.null`, {
        method: 'PATCH',
        body: JSON.stringify({ email: em, updated_at: new Date().toISOString() }),
      });
    },
    async upsertPending({ email, username, orderId }) {
      const em = cleanEmail(email);
      if (!em) return;
      const existing = await sb(`/registrations?email=ilike.${encodeURIComponent(em)}&status=neq.paid&order=updated_at.desc&limit=1`);
      const row = existing.ok && Array.isArray(existing.data) ? existing.data[0] : null;
      if (row) {
        await sb(`/registrations?id=eq.${row.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            username: cleanText(username) || row.username,
            order_id: orderId,
            status: 'pending',
            updated_at: new Date().toISOString(),
          }),
        });
      } else {
        await sb('/registrations', {
          method: 'POST',
          body: JSON.stringify({
            username: cleanText(username),
            email: em,
            order_id: orderId,
            status: 'pending',
          }),
        });
      }
    },
    async savePaid({ paymentId, email, contact, username, orderId }) {
      const em = cleanEmail(email);
      const byPid = await this.findByPaymentId(paymentId);
      if (byPid) {
        if (orderId && byPid.order_id && byPid.order_id !== orderId) {
          throw new Error('PAYMENT_ID_CONFLICT');
        }
        if (em && byPid.email && byPid.email.toLowerCase() !== em) {
          throw new Error('PAYMENT_ID_CONFLICT');
        }
        await sb(`/registrations?payment_id=eq.${encodeURIComponent(paymentId)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            status: 'paid',
            email: byPid.email || em,
            contact: String(contact || byPid.contact || ''),
            username: byPid.username || cleanText(username),
            order_id: byPid.order_id || orderId || null,
            updated_at: new Date().toISOString(),
          }),
        });
        return;
      }

      if (orderId) {
        const byOrder = await this.findByOrderId(orderId);
        if (byOrder) {
          await sb(`/registrations?order_id=eq.${encodeURIComponent(orderId)}`, {
            method: 'PATCH',
            body: JSON.stringify({
              payment_id: paymentId,
              email: em || byOrder.email,
              contact: String(contact || byOrder.contact || ''),
              username: cleanText(username) || byOrder.username,
              status: 'paid',
              updated_at: new Date().toISOString(),
            }),
          });
          return;
        }
      }

      if (em) {
        await sb(`/registrations?email=ilike.${encodeURIComponent(em)}&status=eq.pending`, { method: 'DELETE' });
      }

      await sb('/registrations', {
        method: 'POST',
        body: JSON.stringify({
          payment_id: paymentId,
          email: em,
          contact: String(contact || ''),
          username: cleanText(username),
          order_id: orderId || null,
          status: 'paid',
        }),
      });
    },
    async markOrderStatus(status, orderId) {
      if (!orderId) return;
      await sb(`/registrations?order_id=eq.${encodeURIComponent(orderId)}&status=neq.paid`, {
        method: 'PATCH',
        body: JSON.stringify({ status, updated_at: new Date().toISOString() }),
      });
    },
    async revoke(paymentId) {
      if (!paymentId) return;
      await sb(`/registrations?payment_id=eq.${encodeURIComponent(paymentId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'refunded', updated_at: new Date().toISOString() }),
      });
    },
    async recordWebhookEvent(eventKey, eventType, paymentId) {
      if (!eventKey) return true;
      const r = await sb('/webhook_events', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ event_key: eventKey, event_type: eventType, payment_id: paymentId || null }),
      });
      if (r.status === 409) return false;
      return true;
    },
    async saveOtp({ email, otpHash, expiresAt, requestedAt }) {
      const em = cleanEmail(email);
      await sb('/otp_challenges?on_conflict=email', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ email: em, otp_hash: otpHash, attempts: 0, expires_at: expiresAt, requested_at: requestedAt }),
      });
    },
    async getOtp(email) {
      const em = cleanEmail(email);
      if (!em) return null;
      const r = await sb(`/otp_challenges?email=eq.${encodeURIComponent(em)}&limit=1`);
      return r.ok && Array.isArray(r.data) ? r.data[0] || null : null;
    },
    async incrementOtpAttempts(email) {
      const cur = await this.getOtp(email);
      if (!cur) return 0;
      const next = Number(cur.attempts || 0) + 1;
      await sb(`/otp_challenges?email=eq.${encodeURIComponent(cleanEmail(email))}`, {
        method: 'PATCH',
        body: JSON.stringify({ attempts: next }),
      });
      return next;
    },
    async deleteOtp(email) {
      const em = cleanEmail(email);
      if (!em) return;
      await sb(`/otp_challenges?email=eq.${encodeURIComponent(em)}`, { method: 'DELETE' });
    },
  };
}

function createStore({ isVercel, dbPath, fallbackJsonPath, supabaseUrl, supabaseKey }) {
  if (supabaseUrl && supabaseKey) {
    return createSupabaseStore({ url: supabaseUrl, serviceKey: supabaseKey });
  }

  try {
    if (isVercel) throw new Error('Serverless uses /tmp JSON store when Supabase is not set');
    const sqliteBuiltin = 'node:' + 'sqlite';
    const { DatabaseSync } = require(sqliteBuiltin);
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE IF NOT EXISTS reg(payment_id TEXT PRIMARY KEY,email TEXT,contact TEXT,status TEXT,at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(email,contact))');
    db.exec('CREATE TABLE IF NOT EXISTS session(token TEXT PRIMARY KEY,payment_id TEXT,expires INTEGER)');
    db.exec('CREATE TABLE IF NOT EXISTS otp_challenges(email TEXT PRIMARY KEY,otp_hash TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,expires_at INTEGER NOT NULL,requested_at INTEGER NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS webhook_events(event_key TEXT PRIMARY KEY,event_type TEXT NOT NULL,payment_id TEXT,processed_at TEXT DEFAULT CURRENT_TIMESTAMP)');

    const regCols = new Set(db.prepare('PRAGMA table_info(reg)').all().map((c) => c.name));
    if (!regCols.has('username')) db.exec('ALTER TABLE reg ADD COLUMN username TEXT');
    if (!regCols.has('order_id')) db.exec('ALTER TABLE reg ADD COLUMN order_id TEXT');
    if (!regCols.has('registration_id')) db.exec('ALTER TABLE reg ADD COLUMN registration_id TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_reg_email ON reg(LOWER(email))');
    db.exec('CREATE INDEX IF NOT EXISTS idx_reg_order ON reg(order_id)');

    const stmts = {
      findPaidByEmail: db.prepare("SELECT rowid AS id, payment_id, email, username, contact, status, order_id, registration_id, at FROM reg WHERE LOWER(email)=LOWER(?) AND status='paid' LIMIT 1"),
      findLatestByEmail: db.prepare(`
        SELECT rowid AS id, payment_id, email, username, contact, status, order_id, registration_id, at
        FROM reg WHERE LOWER(email)=LOWER(?)
        ORDER BY CASE status WHEN 'paid' THEN 0 WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, at DESC LIMIT 1
      `),
      findByOrderId: db.prepare('SELECT payment_id, email, username, contact, status, order_id FROM reg WHERE order_id=? LIMIT 1'),
      findByPaymentId: db.prepare('SELECT payment_id, email, username, contact, status, order_id FROM reg WHERE payment_id=? LIMIT 1'),
      findPendingByEmail: db.prepare("SELECT payment_id, email, username, order_id FROM reg WHERE LOWER(email)=LOWER(?) AND status!='paid' LIMIT 1"),
      insertPending: db.prepare("INSERT INTO reg(payment_id,email,contact,status,username,order_id) VALUES(?,?,'','pending',?,?)"),
      insertStudentReg: db.prepare("INSERT INTO reg(payment_id,email,contact,status,username,order_id,registration_id) VALUES(?,?,?,'pending',?,NULL,?)"),
      setStudentRegId: db.prepare('UPDATE reg SET registration_id=? WHERE rowid=?'),
      updatePendingByRow: db.prepare("UPDATE reg SET username=COALESCE(?, username), order_id=?, status='pending', at=CURRENT_TIMESTAMP WHERE payment_id=?"),
      markOrderPaid: db.prepare("UPDATE reg SET payment_id=?, email=COALESCE(?, email), contact=COALESCE(NULLIF(?,''), contact), username=COALESCE(?, username), status='paid', at=CURRENT_TIMESTAMP WHERE order_id=?"),
      upsertPaid: db.prepare(`
        INSERT INTO reg(payment_id,email,contact,status,username,order_id) VALUES(?,?,?,'paid',?,?)
        ON CONFLICT(payment_id) DO UPDATE SET
          email=COALESCE(excluded.email, reg.email),
          contact=COALESCE(NULLIF(excluded.contact,''), reg.contact),
          username=COALESCE(excluded.username, reg.username),
          order_id=COALESCE(excluded.order_id, reg.order_id),
          status='paid'
      `),
      updateRowById: db.prepare("UPDATE reg SET payment_id=?, contact=?, status='paid', username=COALESCE(?, username), order_id=COALESCE(?, order_id) WHERE payment_id=?"),
      deletePendingEmail: db.prepare("DELETE FROM reg WHERE LOWER(email)=LOWER(?) AND status='pending'"),
      markOrderStatus: db.prepare("UPDATE reg SET status=? WHERE order_id=? AND status!='paid'"),
      revoke: db.prepare("UPDATE reg SET status='refunded' WHERE payment_id=?"),
      claimEmail: db.prepare("UPDATE reg SET email=? WHERE payment_id=? AND status='paid' AND (email IS NULL OR email='')"),
      findPair: db.prepare("SELECT 1 FROM reg WHERE payment_id=? AND LOWER(email)=LOWER(?) AND status='paid'"),
      insertWebhook: db.prepare('INSERT OR IGNORE INTO webhook_events(event_key,event_type,payment_id) VALUES(?,?,?)'),
      saveOtp: db.prepare('INSERT OR REPLACE INTO otp_challenges(email,otp_hash,attempts,expires_at,requested_at) VALUES(?,?,0,?,?)'),
      getOtp: db.prepare('SELECT email,otp_hash,attempts,expires_at,requested_at FROM otp_challenges WHERE LOWER(email)=LOWER(?)'),
      incOtp: db.prepare('UPDATE otp_challenges SET attempts=attempts+1 WHERE LOWER(email)=LOWER(?)'),
      delOtp: db.prepare('DELETE FROM otp_challenges WHERE LOWER(email)=LOWER(?)'),
    };

    return {
      kind: 'sqlite',
      async findPaidByEmail(email) { return stmts.findPaidByEmail.get(email) || null; },
      async findLatestByEmail(email) { return stmts.findLatestByEmail.get(email) || null; },
      async findByOrderId(orderId) { return orderId ? stmts.findByOrderId.get(orderId) || null : null; },
      async findByPaymentId(paymentId) { return paymentId ? stmts.findByPaymentId.get(paymentId) || null : null; },
      async findPair(paymentId, email) { return Boolean(stmts.findPair.get(paymentId, email)); },
      async claimEmail(email, paymentId) { stmts.claimEmail.run(email, paymentId); },
      async createRegistration({ username, email, contact }) {
        const em = cleanEmail(email);
        const name = cleanText(username);
        const phone = String(contact || '').trim();
        if (!em || !name || !phone) throw new Error('INVALID_INPUT');
        const existing = stmts.findLatestByEmail.get(em);
        if (existing) {
          return {
            duplicate: true,
            existing: {
              ...existing,
              registrationId:
                existing.registration_id ||
                (existing.id ? `REG-2027-${String(existing.id).padStart(5, '0')}` : null),
            },
          };
        }
        const tempPid = 'reg_' + crypto.randomBytes(8).toString('hex');
        const info = stmts.insertStudentReg.run(tempPid, em, phone, name, null);
        const registrationId = `REG-2027-${String(info.lastInsertRowid).padStart(5, '0')}`;
        stmts.setStudentRegId.run(registrationId, info.lastInsertRowid);
        return {
          duplicate: false,
          registration: {
            id: Number(info.lastInsertRowid),
            registrationId,
            username: name,
            email: em,
            contact: phone,
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
        };
      },
      async upsertPending({ email, username, orderId }) {
        const em = cleanEmail(email);
        const pending = stmts.findPendingByEmail.get(em);
        if (pending) {
          stmts.updatePendingByRow.run(cleanText(username), orderId, pending.payment_id);
        } else {
          const tempId = 'pending_' + (orderId || crypto.randomBytes(8).toString('hex'));
          stmts.insertPending.run(tempId, em, cleanText(username), orderId);
        }
      },
      async savePaid({ paymentId, email, contact, username, orderId }) {
        const em = cleanEmail(email);
        const byPid = stmts.findByPaymentId.get(paymentId);
        if (byPid) {
          if (orderId && byPid.order_id && byPid.order_id !== orderId) throw new Error('PAYMENT_ID_CONFLICT');
          if (em && byPid.email && byPid.email.toLowerCase() !== em) throw new Error('PAYMENT_ID_CONFLICT');
        }
        const byOrder = orderId ? stmts.findByOrderId.get(orderId) : null;
        if (byOrder) {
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
      async markOrderStatus(status, orderId) { if (orderId) stmts.markOrderStatus.run(status, orderId); },
      async revoke(paymentId) { if (paymentId) stmts.revoke.run(paymentId); },
      async recordWebhookEvent(eventKey, eventType, paymentId) {
        if (!eventKey) return true;
        const info = stmts.insertWebhook.run(eventKey, eventType, paymentId || null);
        return info.changes > 0;
      },
      async saveOtp({ email, otpHash, expiresAt, requestedAt }) { stmts.saveOtp.run(cleanEmail(email), otpHash, expiresAt, requestedAt); },
      async getOtp(email) { return stmts.getOtp.get(cleanEmail(email)) || null; },
      async incrementOtpAttempts(email) {
        stmts.incOtp.run(cleanEmail(email));
        const row = stmts.getOtp.get(cleanEmail(email));
        return row ? row.attempts : 0;
      },
      async deleteOtp(email) { stmts.delOtp.run(cleanEmail(email)); },
    };
  } catch (err) {
    console.warn('Using /tmp JSON fallback store:', err.message);
    const state = { reg: [], otp: {}, webhooks: {} };
    if (fallbackJsonPath) {
      try {
        if (fs.existsSync(fallbackJsonPath)) {
          Object.assign(state, JSON.parse(fs.readFileSync(fallbackJsonPath, 'utf8')));
        }
      } catch {}
    }
    const persist = () => {
      if (!fallbackJsonPath) return;
      try {
        fs.writeFileSync(fallbackJsonPath, JSON.stringify(state));
      } catch {}
    };

    return {
      kind: 'json',
      async findPaidByEmail(email) {
        const em = cleanEmail(email);
        return state.reg.find((r) => r.email && r.email.toLowerCase() === em && r.status === 'paid') || null;
      },
      async findLatestByEmail(email) {
        const em = cleanEmail(email);
        return pickBestRow(state.reg.filter((r) => r.email && r.email.toLowerCase() === em));
      },
      async findByOrderId(orderId) {
        return orderId ? state.reg.find((r) => r.order_id === orderId) || null : null;
      },
      async findByPaymentId(paymentId) {
        return paymentId ? state.reg.find((r) => r.payment_id === paymentId) || null : null;
      },
      async findPair(paymentId, email) {
        const em = cleanEmail(email);
        return state.reg.some((r) => r.payment_id === paymentId && r.email && r.email.toLowerCase() === em && r.status === 'paid');
      },
      async claimEmail(email, paymentId) {
        const r = state.reg.find((x) => x.payment_id === paymentId && x.status === 'paid' && !x.email);
        if (r) {
          r.email = cleanEmail(email);
          persist();
        }
      },
      async createRegistration({ username, email, contact }) {
        const em = cleanEmail(email);
        const name = cleanText(username);
        const phone = String(contact || '').trim();
        if (!em || !name || !phone) throw new Error('INVALID_INPUT');
        const existing = await this.findLatestByEmail(em);
        if (existing) {
          return {
            duplicate: true,
            existing: {
              ...existing,
              registrationId: existing.registration_id || null,
            },
          };
        }
        const seq = state.reg.length + 1;
        const registrationId = `REG-2027-${String(seq).padStart(5, '0')}`;
        const createdAt = new Date().toISOString();
        state.reg.push({
          payment_id: 'reg_' + crypto.randomBytes(8).toString('hex'),
          registration_id: registrationId,
          email: em,
          contact: phone,
          status: 'pending',
          username: name,
          order_id: null,
          at: createdAt,
        });
        persist();
        return {
          duplicate: false,
          registration: {
            id: seq,
            registrationId,
            username: name,
            email: em,
            contact: phone,
            status: 'pending',
            createdAt,
          },
        };
      },
      async upsertPending({ email, username, orderId }) {
        const em = cleanEmail(email);
        const p = state.reg.find((x) => x.email && x.email.toLowerCase() === em && x.status !== 'paid');
        if (p) {
          p.username = cleanText(username) || p.username;
          p.order_id = orderId;
          p.status = 'pending';
        } else {
          state.reg.push({
            payment_id: 'pending_' + (orderId || crypto.randomBytes(8).toString('hex')),
            email: em,
            contact: '',
            status: 'pending',
            username: cleanText(username),
            order_id: orderId,
            at: new Date().toISOString(),
          });
        }
        persist();
      },
      async savePaid({ paymentId, email, contact, username, orderId }) {
        const em = cleanEmail(email);
        const byPid = state.reg.find((x) => x.payment_id === paymentId);
        if (byPid) {
          if (orderId && byPid.order_id && byPid.order_id !== orderId) throw new Error('PAYMENT_ID_CONFLICT');
          if (em && byPid.email && byPid.email.toLowerCase() !== em) throw new Error('PAYMENT_ID_CONFLICT');
        }
        state.reg = state.reg.filter((x) => !(x.email && em && x.email.toLowerCase() === em && x.status === 'pending' && x.order_id !== orderId));
        let row = (orderId && state.reg.find((x) => x.order_id === orderId)) || byPid;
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
      async markOrderStatus(status, orderId) {
        const r = state.reg.find((x) => x.order_id === orderId && x.status !== 'paid');
        if (r) {
          r.status = status;
          persist();
        }
      },
      async revoke(paymentId) {
        const r = state.reg.find((x) => x.payment_id === paymentId);
        if (r) {
          r.status = 'refunded';
          persist();
        }
      },
      async recordWebhookEvent(eventKey) {
        if (!eventKey) return true;
        if (state.webhooks[eventKey]) return false;
        state.webhooks[eventKey] = Date.now();
        persist();
        return true;
      },
      async saveOtp({ email, otpHash, expiresAt, requestedAt }) {
        state.otp[cleanEmail(email)] = { email: cleanEmail(email), otp_hash: otpHash, attempts: 0, expires_at: expiresAt, requested_at: requestedAt };
        persist();
      },
      async getOtp(email) { return state.otp[cleanEmail(email)] || null; },
      async incrementOtpAttempts(email) {
        const row = state.otp[cleanEmail(email)];
        if (!row) return 0;
        row.attempts += 1;
        persist();
        return row.attempts;
      },
      async deleteOtp(email) {
        delete state.otp[cleanEmail(email)];
        persist();
      },
    };
  }
}

module.exports = { createStore, cleanEmail, cleanText };
