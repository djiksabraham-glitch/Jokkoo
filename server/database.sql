-- Jokkoo Phase 2 — schéma PostgreSQL / Supabase
-- Le serveur exécute également ces créations automatiquement au démarrage.
CREATE TABLE IF NOT EXISTS anonymous_sessions (
  id UUID PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  age_confirmed_at TIMESTAMPTZ,
  banned BOOLEAN NOT NULL DEFAULT FALSE,
  suspended_until TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS session_blocks (
  blocker_session_id UUID NOT NULL REFERENCES anonymous_sessions(id) ON DELETE CASCADE,
  blocked_session_id UUID NOT NULL REFERENCES anonymous_sessions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (blocker_session_id, blocked_session_id)
);
CREATE TABLE IF NOT EXISTS match_queue (
  session_id UUID PRIMARY KEY REFERENCES anonymous_sessions(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'general',
  mode TEXT NOT NULL DEFAULT 'chat',
  queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY,
  participant_one UUID NOT NULL REFERENCES anonymous_sessions(id),
  participant_two UUID NOT NULL REFERENCES anonymous_sessions(id),
  theme TEXT NOT NULL DEFAULT 'general',
  mode TEXT NOT NULL DEFAULT 'chat',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','interrupted'))
);
CREATE INDEX IF NOT EXISTS conversations_started_at_idx ON conversations(started_at);
CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
  body TEXT NOT NULL CHECK (char_length(body) <= 1000),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_messages_conversation_idx ON chat_messages(conversation_id, sent_at);
CREATE TABLE IF NOT EXISTS reports (
  id UUID PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES conversations(id),
  reporter_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
  reason VARCHAR(120) NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  conversation_id UUID REFERENCES conversations(id),
  payer_session_id UUID REFERENCES anonymous_sessions(id),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'XOF',
  status TEXT NOT NULL DEFAULT 'pending',
  provider TEXT,
  provider_reference TEXT UNIQUE,
  idempotency_key TEXT UNIQUE,
  refund_status TEXT NOT NULL DEFAULT 'none' CHECK (refund_status IN ('none','credited','refund_pending','refunded')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS contact_share_requests (
  id UUID PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  requester_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
  recipient_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
  applied_price INTEGER NOT NULL CHECK (applied_price >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'XOF',
  payment_id UUID REFERENCES payments(id),
  status TEXT NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN ('awaiting_payment','pending_consent','accepted','declined','expired','cancelled')),
  requester_consent BOOLEAN NOT NULL DEFAULT FALSE,
  recipient_consent BOOLEAN NOT NULL DEFAULT FALSE,
  requester_contact VARCHAR(200),
  recipient_contact VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS session_credits (
  session_id UUID PRIMARY KEY REFERENCES anonymous_sessions(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS call_sessions (
  id UUID PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  initiator_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
  recipient_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
  status TEXT NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing','active','paused_payment','ended')),
  started_at TIMESTAMPTZ,
  free_until TIMESTAMPTZ,
  extended BOOLEAN NOT NULL DEFAULT FALSE,
  applied_price INTEGER NOT NULL DEFAULT 0 CHECK (applied_price >= 0),
  payment_id UUID REFERENCES payments(id),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS price_history (
  id BIGSERIAL PRIMARY KEY,
  old_price INTEGER,
  new_price INTEGER NOT NULL CHECK (new_price >= 0),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS analytics_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  session_id UUID REFERENCES anonymous_sessions(id) ON DELETE SET NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS analytics_events_created_at_idx ON analytics_events(created_at);
