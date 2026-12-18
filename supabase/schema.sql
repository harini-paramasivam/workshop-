-- Run this in Supabase Dashboard -> SQL Editor to create the tables for AI POWER UP 2027.

CREATE TABLE IF NOT EXISTS public.registrations (
  id BIGSERIAL PRIMARY KEY,
  username TEXT,
  email TEXT NOT NULL,
  contact TEXT DEFAULT '',
  order_id TEXT UNIQUE,
  payment_id TEXT UNIQUE,
  amount INTEGER NOT NULL DEFAULT 19900,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_registrations_email_lower
  ON public.registrations (LOWER(email));

-- Prevent duplicate verified PAID registrations for the same email address
CREATE UNIQUE INDEX IF NOT EXISTS uniq_registrations_paid_email
  ON public.registrations (LOWER(email))
  WHERE status = 'paid';

CREATE TABLE IF NOT EXISTS public.otp_challenges (
  email TEXT PRIMARY KEY,
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at BIGINT NOT NULL,
  requested_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.webhook_events (
  event_key TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payment_id TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
