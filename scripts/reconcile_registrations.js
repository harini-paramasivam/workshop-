'use strict';

/**
 * Compare and migrate verified SQLite registrations (registrations.db) into Supabase PostgreSQL,
 * reconciling each payment directly against Razorpay's live API without duplicating records.
 *
 * Usage:
 *   node --env-file=.env scripts/reconcile_registrations.js
 */

const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { createStore, cleanEmail, cleanText } = require('../lib/store');

const WORKSHOP_AMOUNT = 19900;
const SQLITE_PATH = process.env.DB_PATH || 'registrations.db';
const KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const rzpAuth = () => 'Basic ' + Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64');

async function fetchRzpPayment(payId) {
  if (!KEY_ID || !KEY_SECRET || !payId) return null;
  const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payId)}`, {
    headers: { Authorization: rzpAuth() },
  });
  if (!r.ok) return null;
  return await r.json();
}

async function fetchSupabaseRows() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null;
  const base = SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1';
  const r = await fetch(`${base}/registrations?select=id,username,email,contact,order_id,payment_id,amount,currency,status&limit=500`, {
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    },
  });
  if (!r.ok) {
    throw new Error(`Supabase query failed (${r.status}): ${await r.text()}`);
  }
  return await r.json();
}

async function main() {
  if (!fs.existsSync(SQLITE_PATH)) {
    console.log(`SQLite file not found at ${SQLITE_PATH}; nothing to migrate.`);
    return;
  }

  const db = new DatabaseSync(SQLITE_PATH);
  const sqliteRows = db.prepare('SELECT payment_id, email, contact, status, username, order_id, at FROM reg').all();
  console.log(`SQLite rows found (${SQLITE_PATH}): ${sqliteRows.length}`);

  const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
  const supabaseStore = supabaseConfigured
    ? createStore({ isVercel: true, supabaseUrl: SUPABASE_URL, supabaseKey: SUPABASE_SERVICE_ROLE_KEY })
    : null;

  const existingSb = supabaseConfigured ? await fetchSupabaseRows() : [];
  if (supabaseConfigured) {
    console.log(`Supabase rows currently present: ${existingSb.length}`);
  } else {
    console.log('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — running SQLite + Razorpay reconciliation check only.');
  }

  let migrated = 0;
  let skipped = 0;

  for (const row of sqliteRows) {
    const payId = cleanText(row.payment_id);
    const email = cleanEmail(row.email);
    const rzp = payId ? await fetchRzpPayment(payId) : null;

    if (row.status === 'paid' && rzp) {
      const validRzp =
        rzp.status === 'captured' &&
        rzp.amount === WORKSHOP_AMOUNT &&
        rzp.currency === 'INR' &&
        !(rzp.amount_refunded > 0);
      if (!validRzp) {
        console.warn(`Skipping ${payId} (${email}): Razorpay status=${rzp.status}, amount=${rzp.amount}, refunded=${rzp.amount_refunded}`);
        skipped += 1;
        continue;
      }

      const resolvedOrderId = row.order_id || rzp.order_id || null;
      const resolvedUsername = cleanText(row.username) || cleanText(rzp.notes?.username) || null;
      const resolvedContact = String(row.contact || rzp.contact || '');

      if (resolvedOrderId && !row.order_id) {
        db.prepare('UPDATE reg SET order_id = COALESCE(order_id, ?) WHERE payment_id = ?').run(resolvedOrderId, payId);
        console.log(`Reconciled SQLite order_id=${resolvedOrderId} for ${payId}`);
      }

      if (supabaseStore) {
        const match = existingSb.find((s) => s.payment_id === payId || (email && s.email?.toLowerCase() === email));
        if (match) {
          console.log(`Already in Supabase: payment_id=${match.payment_id}, email=${match.email}, status=${match.status}`);
        } else {
          await supabaseStore.savePaid({
            paymentId: payId,
            email,
            contact: resolvedContact,
            username: resolvedUsername,
            orderId: resolvedOrderId,
          });
          migrated += 1;
          console.log(`Migrated verified payment to Supabase: ${payId} (${email})`);
        }
      }
    } else {
      console.log(`Non-paid or unverified SQLite row: payment_id=${payId}, email=${email}, status=${row.status}`);
      skipped += 1;
    }
  }

  db.close();
  console.log(`Done. Migrated to Supabase: ${migrated}, Skipped/unchanged: ${skipped}.`);
}

main().catch((err) => {
  console.error('Migration/reconciliation error:', err.message);
  process.exitCode = 1;
});
