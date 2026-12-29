import 'dotenv/config';
import express from 'express';
import serverless from 'serverless-http';
import cors from 'cors';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import pg from 'pg';
import {
  getProvidersStatus,
  initiateProviderPayment,
  verifyWebhookSignature,
  ProviderNotConfiguredError
} from '../../server/src/payments/providers.js';

const { Pool } = pg;

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET doit contenir au moins 32 caractères.');
}
if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL est obligatoire.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000
});

const query = (sql, params = []) => pool.query(sql, params);
const sign = (payload, expiresIn = '12h') => jwt.sign(payload, JWT_SECRET, { expiresIn });
const verify = token => jwt.verify(token, JWT_SECRET);

const DATA_RETENTION_DAYS = Math.max(1, Number(process.env.DATA_RETENTION_DAYS || 30));

let initialized = false;
let initPromise = null;
let price = Math.max(0, Number(process.env.CONTACT_PRICE_FCFA || 500));
let callPrice = Math.max(0, Number(process.env.CALL_EXTENSION_PRICE_FCFA || 500));
let paymentsEnabled = false;
let adminPasswordHash = null;

async function ensureInitialized() {
  if (initialized) return;
  if (!initPromise) {
    initPromise = (async () => {
      await query(`
        CREATE TABLE IF NOT EXISTS anonymous_sessions (
          id UUID PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          age_confirmed_at TIMESTAMPTZ, banned BOOLEAN NOT NULL DEFAULT FALSE, suspended_until TIMESTAMPTZ
        );
        ALTER TABLE anonymous_sessions ADD COLUMN IF NOT EXISTS age_confirmed_at TIMESTAMPTZ;
        ALTER TABLE anonymous_sessions ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;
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
        ALTER TABLE match_queue ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'general';
        ALTER TABLE match_queue ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'chat';
        CREATE TABLE IF NOT EXISTS conversations (
          id UUID PRIMARY KEY, participant_one UUID NOT NULL REFERENCES anonymous_sessions(id), participant_two UUID NOT NULL REFERENCES anonymous_sessions(id),
          theme TEXT NOT NULL DEFAULT 'general',
          mode TEXT NOT NULL DEFAULT 'chat',
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ended_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','interrupted'))
        );
        ALTER TABLE conversations ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'general';
        ALTER TABLE conversations ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'chat';
        CREATE INDEX IF NOT EXISTS conversations_started_at_idx ON conversations(started_at);
        CREATE TABLE IF NOT EXISTS chat_messages (
          id UUID PRIMARY KEY, conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          sender_session_id UUID NOT NULL REFERENCES anonymous_sessions(id), body TEXT NOT NULL CHECK (char_length(body) <= 1000), sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS chat_messages_conversation_idx ON chat_messages(conversation_id, sent_at);
        CREATE TABLE IF NOT EXISTS reports (
          id UUID PRIMARY KEY, conversation_id UUID NOT NULL REFERENCES conversations(id), reporter_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
          reason VARCHAR(120) NOT NULL, status TEXT NOT NULL DEFAULT 'new', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS payments (
          id UUID PRIMARY KEY, conversation_id UUID REFERENCES conversations(id), payer_session_id UUID REFERENCES anonymous_sessions(id),
          amount INTEGER NOT NULL CHECK (amount >= 0), currency CHAR(3) NOT NULL DEFAULT 'XOF', status TEXT NOT NULL DEFAULT 'pending',
          provider TEXT, provider_reference TEXT UNIQUE, idempotency_key TEXT UNIQUE,
          refund_status TEXT NOT NULL DEFAULT 'none' CHECK (refund_status IN ('none','credited','refund_pending','refunded')),
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), confirmed_at TIMESTAMPTZ
        );
        ALTER TABLE payments ADD COLUMN IF NOT EXISTS idempotency_key TEXT UNIQUE;
        ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_status TEXT NOT NULL DEFAULT 'none';
        ALTER TABLE payments ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
        CREATE TABLE IF NOT EXISTS contact_share_requests (
          id UUID PRIMARY KEY, conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          requester_session_id UUID NOT NULL REFERENCES anonymous_sessions(id), recipient_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
          applied_price INTEGER NOT NULL CHECK (applied_price >= 0), currency CHAR(3) NOT NULL DEFAULT 'XOF',
          payment_id UUID REFERENCES payments(id),
          status TEXT NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN ('awaiting_payment','pending_consent','accepted','declined','expired','cancelled')),
          requester_consent BOOLEAN NOT NULL DEFAULT FALSE, recipient_consent BOOLEAN NOT NULL DEFAULT FALSE,
          requester_contact VARCHAR(200), recipient_contact VARCHAR(200),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), completed_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS session_credits (
          session_id UUID PRIMARY KEY REFERENCES anonymous_sessions(id) ON DELETE CASCADE,
          balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS call_sessions (
          id UUID PRIMARY KEY,
          conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          initiator_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
          recipient_session_id UUID NOT NULL REFERENCES anonymous_sessions(id),
          status TEXT NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing','active','paused_payment','ended')),
          started_at TIMESTAMPTZ, free_until TIMESTAMPTZ,
          extended BOOLEAN NOT NULL DEFAULT FALSE,
          applied_price INTEGER NOT NULL DEFAULT 0 CHECK (applied_price >= 0),
          payment_id UUID REFERENCES payments(id),
          ended_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE IF NOT EXISTS price_history (id BIGSERIAL PRIMARY KEY, old_price INTEGER, new_price INTEGER NOT NULL CHECK (new_price >= 0), changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE IF NOT EXISTS analytics_events (id BIGSERIAL PRIMARY KEY, event_type TEXT NOT NULL, session_id UUID REFERENCES anonymous_sessions(id) ON DELETE SET NULL, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE INDEX IF NOT EXISTS analytics_events_created_at_idx ON analytics_events(created_at);
      `);
      const setting = await query("SELECT value FROM app_settings WHERE key='contact_price_fcfa'");
      if (setting.rowCount) price = Number(setting.rows[0].value);
      else await query("INSERT INTO app_settings(key,value) VALUES('contact_price_fcfa',$1) ON CONFLICT(key) DO NOTHING", [String(price)]);
      const callSetting = await query("SELECT value FROM app_settings WHERE key='call_extension_price_fcfa'");
      if (callSetting.rowCount) callPrice = Number(callSetting.rows[0].value);
      else await query("INSERT INTO app_settings(key,value) VALUES('call_extension_price_fcfa',$1) ON CONFLICT(key) DO NOTHING", [String(callPrice)]);
      const paySetting = await query("SELECT value FROM app_settings WHERE key='payments_enabled'");
      if (paySetting.rowCount) paymentsEnabled = paySetting.rows[0].value === 'true';
      else await query("INSERT INTO app_settings(key,value) VALUES('payments_enabled',$1) ON CONFLICT(key) DO NOTHING", [String(paymentsEnabled)]);
      const adminSetting = await query("SELECT value FROM app_settings WHERE key='admin_password_hash'");
      adminPasswordHash = adminSetting.rows[0]?.value || await bcrypt.hash(process.env.ADMIN_PASSWORD || 'change-this-admin-password', 12);
      if (!adminSetting.rowCount) await query("INSERT INTO app_settings(key,value) VALUES('admin_password_hash',$1) ON CONFLICT(key) DO NOTHING", [adminPasswordHash]);
      initialized = true;
    })().catch(err => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function refreshSettings() {
  const r = await query("SELECT key, value FROM app_settings WHERE key IN ('contact_price_fcfa','call_extension_price_fcfa','payments_enabled','admin_password_hash')");
  for (const row of r.rows) {
    if (row.key === 'contact_price_fcfa') price = Number(row.value);
    if (row.key === 'call_extension_price_fcfa') callPrice = Number(row.value);
    if (row.key === 'payments_enabled') paymentsEnabled = row.value === 'true';
    if (row.key === 'admin_password_hash') adminPasswordHash = row.value;
  }
}

async function broadcastRealtime(topic, event, payload) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return;
  try {
    await fetch(`${url.replace(/\/$/, '')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messages: [{ topic, event, payload }]
      })
    });
  } catch (e) {
    console.error('broadcastRealtime error:', e);
  }
}

async function logEvent(type, sessionId = null, metadata = {}) {
  await query('INSERT INTO analytics_events(event_type,session_id,metadata) VALUES($1,$2,$3)', [type, sessionId, JSON.stringify(metadata)]);
}

function cleanText(value, maxLen) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function containsContactInfo(text) {
  const emailRegex = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
  const phoneRegex = /(?:\+?\d[\d\s().-]{6,}\d)/;
  const urlRegex = /(?:https?:\/\/|www\.)\S+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|sn|fr|io|me|co|app|dev|info|biz|xyz)\b(?:\/\S*)?/i;
  const handleRegex = /(?:^|\s)@[a-z0-9._]{3,}/i;
  return emailRegex.test(text) || phoneRegex.test(text) || urlRegex.test(text) || handleRegex.test(text);
}

function sanitizeShareRequestFor(row, viewerSessionId) {
  const isRequester = row.requester_session_id === viewerSessionId;
  const bothAccepted = row.status === 'accepted' && row.requester_consent && row.recipient_consent;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    status: row.status,
    appliedPrice: row.applied_price,
    currency: row.currency,
    isRequester,
    myConsent: isRequester ? row.requester_consent : row.recipient_consent,
    partnerConsent: isRequester ? row.recipient_consent : row.requester_consent,
    partnerContact: bothAccepted ? (isRequester ? row.recipient_contact : row.requester_contact) : null,
    myContact: bothAccepted ? (isRequester ? row.requester_contact : row.recipient_contact) : null
  };
}

async function emitShareRequestUpdate(row) {
  await Promise.all([
    broadcastRealtime(`jokkoo:user:${row.requester_session_id}`, 'contacts:update', sanitizeShareRequestFor(row, row.requester_session_id)),
    broadcastRealtime(`jokkoo:user:${row.recipient_session_id}`, 'contacts:update', sanitizeShareRequestFor(row, row.recipient_session_id))
  ]);
}

async function getActiveConversation(sessionId) {
  const r = await query(
    `SELECT * FROM conversations WHERE status='active' AND (participant_one=$1 OR participant_two=$1) ORDER BY started_at DESC LIMIT 1`,
    [sessionId]
  );
  return r.rows[0] || null;
}

async function endActiveConversation(sessionId, reason = 'ended', initiatorReason = null) {
  const conv = await getActiveConversation(sessionId);
  if (!conv) return null;
  await query("UPDATE conversations SET status='ended', ended_at=NOW() WHERE id=$1 AND status='active'", [conv.id]);
  await query("UPDATE call_sessions SET status='ended', ended_at=NOW() WHERE conversation_id=$1 AND status <> 'ended'", [conv.id]);
  const partnerId = conv.participant_one === sessionId ? conv.participant_two : conv.participant_one;
  await Promise.all([
    broadcastRealtime(`jokkoo:user:${sessionId}`, 'chat:ended', { roomId: conv.id, reason: initiatorReason || reason }),
    broadcastRealtime(`jokkoo:user:${partnerId}`, 'chat:ended', { roomId: conv.id, reason })
  ]);
  return conv;
}

const ALLOWED_THEMES = new Set(['general', 'manga', 'religion', 'confidence', 'tech', 'love', 'culture', 'business']);
const normalizeTheme = raw => {
  const t = String(raw || 'general').toLowerCase().trim();
  return ALLOWED_THEMES.has(t) ? t : 'general';
};

async function findOrQueueMatch(sessionId, rawTheme = 'general') {
  const theme = normalizeTheme(rawTheme);
  await query('UPDATE anonymous_sessions SET last_seen=NOW() WHERE id=$1', [sessionId]);
  // Terminer toute conversation résiduelle avant de lancer une nouvelle recherche
  await endActiveConversation(sessionId, 'ended');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Nettoyer la file des sessions inactives (> 20s sans heartbeat)
    await client.query("DELETE FROM match_queue WHERE queued_at < NOW() - INTERVAL '20 seconds'");
    await client.query('DELETE FROM match_queue WHERE session_id=$1', [sessionId]);

    const candidate = await client.query(
      `SELECT q.session_id
       FROM match_queue q
       JOIN anonymous_sessions s ON s.id = q.session_id
       WHERE q.session_id <> $1
         AND q.mode = 'chat'
         AND q.theme = $2
         AND s.banned = FALSE
         AND (s.suspended_until IS NULL OR s.suspended_until <= NOW())
         AND NOT EXISTS (
           SELECT 1 FROM conversations c
           WHERE c.status='active' AND (c.participant_one=q.session_id OR c.participant_two=q.session_id)
         )
         AND NOT EXISTS (
           SELECT 1 FROM session_blocks b
           WHERE (b.blocker_session_id=$1 AND b.blocked_session_id=q.session_id)
              OR (b.blocker_session_id=q.session_id AND b.blocked_session_id=$1)
         )
       ORDER BY q.queued_at ASC
       LIMIT 1
       FOR UPDATE OF q SKIP LOCKED`,
      [sessionId, theme]
    );

    if (!candidate.rowCount) {
      await client.query(
        `INSERT INTO match_queue(session_id, theme, mode, queued_at) VALUES($1, $2, 'chat', NOW())
         ON CONFLICT(session_id) DO UPDATE SET theme=EXCLUDED.theme, mode='chat', queued_at=NOW()`,
        [sessionId, theme]
      );
      await client.query('COMMIT');
      return { status: 'waiting', theme };
    }

    const partnerId = candidate.rows[0].session_id;
    await client.query('DELETE FROM match_queue WHERE session_id = ANY($1::uuid[])', [[sessionId, partnerId]]);
    const roomId = crypto.randomUUID();
    await client.query(
      `INSERT INTO conversations(id, participant_one, participant_two, theme, mode) VALUES($1,$2,$3,$4,'chat')`,
      [roomId, sessionId, partnerId, theme]
    );
    await client.query('COMMIT');

    await Promise.all([
      logEvent('conversation_started', sessionId, { conversationId: roomId, theme }),
      logEvent('conversation_started', partnerId, { conversationId: roomId, theme }),
      broadcastRealtime(`jokkoo:user:${partnerId}`, 'match:found', { roomId, theme, partnerAlias: 'Anonyme' })
    ]);
    return { status: 'chatting', roomId, theme, partnerAlias: 'Anonyme' };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

const app = express();
const allowedOrigins = (process.env.CLIENT_ORIGIN || '*').split(',').map(v => v.trim());
app.use(helmet());
app.use(cors({ origin: allowedOrigins.includes('*') ? true : allowedOrigins, credentials: true }));

// Normaliser les préfixes Netlify (/.netlify/functions/api)
app.use((req, _res, next) => {
  if (req.url.startsWith('/.netlify/functions/api')) {
    req.url = req.url.slice('/.netlify/functions/api'.length) || '/';
  }
  next();
});

// Webhook paiement avant express.json() pour vérifier la signature HMAC sur le corps brut
app.post(['/api/payments/webhook/:provider', '/payments/webhook/:provider'], express.raw({ type: 'application/json', limit: '64kb' }), async (req, res) => {
  await ensureInitialized();
  const provider = String(req.params.provider || '').toLowerCase();
  if (!['wave', 'orange_money'].includes(provider)) {
    return res.status(400).json({ error: 'Prestataire inconnu.' });
  }
  try {
    const event = verifyWebhookSignature({ provider, rawBody: req.body, headers: req.headers });
    const payRes = await query(
      `SELECT id, status, conversation_id, payer_session_id, amount
       FROM payments WHERE provider_reference=$1 OR id::text=$2 LIMIT 1`,
      [event.providerReference || '', event.clientReference || '']
    );
    if (!payRes.rowCount) return res.status(404).json({ error: 'Transaction introuvable.' });
    const payment = payRes.rows[0];
    if (payment.status === 'confirmed') return res.json({ ok: true, idempotent: true });

    if (event.status === 'confirmed') {
      await query(
        "UPDATE payments SET status='confirmed', confirmed_at=NOW(), provider_reference=COALESCE(provider_reference,$2) WHERE id=$1 AND status<>'confirmed'",
        [payment.id, event.providerReference]
      );
      const reqRes = await query(
        `UPDATE contact_share_requests SET status='pending_consent', updated_at=NOW()
         WHERE payment_id=$1 AND status='awaiting_payment' RETURNING *`,
        [payment.id]
      );
      if (reqRes.rowCount) await emitShareRequestUpdate(reqRes.rows[0]);
      const callRes = await query(
        `UPDATE call_sessions SET extended=TRUE, status='active'
         WHERE payment_id=$1 AND status <> 'ended' RETURNING *`,
        [payment.id]
      );
      if (callRes.rowCount) {
        const c = callRes.rows[0];
        await Promise.all([
          broadcastRealtime(`jokkoo:user:${c.initiator_session_id}`, 'call:extended', { callId: c.id }),
          broadcastRealtime(`jokkoo:user:${c.recipient_session_id}`, 'call:extended', { callId: c.id })
        ]);
      }
      await logEvent('payment_confirmed', payment.payer_session_id, { paymentId: payment.id, provider, amount: payment.amount });
    } else if (event.status === 'failed') {
      await query("UPDATE payments SET status='failed' WHERE id=$1 AND status='pending'", [payment.id]);
      const reqRes = await query(
        `UPDATE contact_share_requests SET status='cancelled', updated_at=NOW()
         WHERE payment_id=$1 AND status='awaiting_payment' RETURNING *`,
        [payment.id]
      );
      if (reqRes.rowCount) await emitShareRequestUpdate(reqRes.rows[0]);
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('webhook error:', error);
    const code = error.statusCode || (error instanceof ProviderNotConfiguredError ? 503 : 400);
    res.status(code).json({ error: error.message || 'Webhook invalide.' });
  }
});

app.use(express.json({ limit: '20kb' }));
app.use(async (_req, _res, next) => {
  await ensureInitialized();
  next();
});

const requireAdmin = (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const payload = verify(token);
    if (payload.type !== 'admin') throw new Error('forbidden');
    req.admin = payload;
    next();
  } catch { res.status(401).json({ error: 'Accès administrateur refusé.' }); }
};

const requireSession = async (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const payload = verify(token);
    if (payload.type !== 'anonymous' || !payload.sessionId) throw new Error('forbidden');
    const r = await query('SELECT banned, suspended_until FROM anonymous_sessions WHERE id=$1', [payload.sessionId]);
    const row = r.rows[0];
    if (!r.rowCount || row.banned || (row.suspended_until && new Date(row.suspended_until) > new Date())) {
      throw new Error('unavailable');
    }
    req.sessionId = payload.sessionId;
    next();
  } catch { res.status(401).json({ error: 'Session invalide ou expirée.' }); }
};

const router = express.Router();

router.get('/health', async (_req, res) => {
  try { await query('SELECT 1'); res.json({ ok: true, database: 'connected', name: 'Jokkoo API (Netlify)' }); }
  catch { res.status(503).json({ ok: false, database: 'unavailable' }); }
});

router.get('/public/stats', async (_req, res) => {
  try {
    const [onlineRes, waitingRes, themeRes] = await Promise.all([
      query("SELECT COUNT(*)::int AS count FROM anonymous_sessions WHERE banned=FALSE AND last_seen >= NOW() - INTERVAL '2 minutes'"),
      query("SELECT COUNT(*)::int AS count FROM match_queue WHERE queued_at >= NOW() - INTERVAL '20 seconds'"),
      query("SELECT theme, COUNT(*)::int AS count FROM match_queue WHERE mode='chat' AND queued_at >= NOW() - INTERVAL '20 seconds' GROUP BY theme")
    ]);
    const waitingByTheme = Object.fromEntries(themeRes.rows.map(r => [r.theme, r.count]));
    res.json({ online: onlineRes.rows[0].count, waiting: waitingRes.rows[0].count, waitingByTheme });
  } catch { res.json({ online: 0, waiting: 0, waitingByTheme: {} }); }
});

router.post('/session', async (req, res) => {
  if (req.body?.ageConfirmed !== true) {
    return res.status(400).json({ error: 'Tu dois confirmer avoir 18 ans ou plus et accepter les conditions.' });
  }
  try {
    const sessionId = crypto.randomUUID();
    await query('INSERT INTO anonymous_sessions(id, age_confirmed_at) VALUES($1, NOW())', [sessionId]);
    await logEvent('session_created', sessionId);
    res.json({ token: sign({ type: 'anonymous', sessionId }), sessionId });
  } catch (error) { console.error('session creation:', error); res.status(500).json({ error: 'Impossible de créer une session.' }); }
});

router.post('/match/find', requireSession, async (req, res) => {
  try { res.json(await findOrQueueMatch(req.sessionId, req.body?.theme)); }
  catch (e) { console.error('match/find:', e); res.status(500).json({ error: 'Erreur de recherche.' }); }
});

router.get('/match/status', requireSession, async (req, res) => {
  try {
    await query('UPDATE anonymous_sessions SET last_seen=NOW() WHERE id=$1', [req.sessionId]);
    const active = await getActiveConversation(req.sessionId);
    if (active) {
      const msgs = await query(
        'SELECT id, sender_session_id AS sender, body AS text, sent_at AS "sentAt" FROM chat_messages WHERE conversation_id=$1 ORDER BY sent_at ASC LIMIT 100',
        [active.id]
      );
      return res.json({ status: 'chatting', roomId: active.id, theme: active.theme || 'general', messages: msgs.rows });
    }
    const q = await query("SELECT theme FROM match_queue WHERE session_id=$1 AND queued_at >= NOW() - INTERVAL '20 seconds'", [req.sessionId]);
    if (q.rowCount) {
      await query('UPDATE match_queue SET queued_at=NOW() WHERE session_id=$1', [req.sessionId]);
      return res.json({ status: 'waiting', theme: q.rows[0].theme || 'general' });
    }
    res.json({ status: 'idle' });
  } catch (e) { console.error('match/status:', e); res.status(500).json({ error: 'Erreur de statut.' }); }
});

router.post('/chat/message', requireSession, async (req, res) => {
  const conv = await getActiveConversation(req.sessionId);
  if (!conv) return res.status(400).json({ error: 'Aucune conversation active.' });
  const body = cleanText(req.body?.text, 1000);
  if (!body) return res.status(400).json({ error: 'Message vide.' });
  if (containsContactInfo(body)) {
    return res.status(422).json({
      blocked: true,
      error: 'Les coordonnées et liens sont masqués dans le chat gratuit. Utilise la demande d’échange de contacts.'
    });
  }
  const message = { id: crypto.randomUUID(), text: body, sender: req.sessionId, sentAt: Date.now() };
  try {
    await query('INSERT INTO chat_messages(id,conversation_id,sender_session_id,body) VALUES($1,$2,$3,$4)', [message.id, conv.id, req.sessionId, body]);
    await broadcastRealtime(`jokkoo:room:${conv.id}`, 'chat:message', message);
    res.json({ message });
  } catch (e) { console.error('message persistence:', e); res.status(500).json({ error: 'Message non envoyé.' }); }
});

router.post('/chat/next', requireSession, async (req, res) => {
  try {
    await endActiveConversation(req.sessionId, 'next');
    const result = await findOrQueueMatch(req.sessionId, req.body?.theme);
    res.json(result);
  } catch (e) { console.error('chat/next:', e); res.status(500).json({ error: 'Impossible de passer au suivant.' }); }
});

router.post('/chat/leave', requireSession, async (req, res) => {
  try {
    await query('DELETE FROM match_queue WHERE session_id=$1', [req.sessionId]);
    await endActiveConversation(req.sessionId, 'left');
    res.json({ ok: true });
  } catch (e) { console.error('chat/leave:', e); res.status(500).json({ error: 'Erreur lors de la sortie.' }); }
});

router.post('/chat/report', requireSession, async (req, res) => {
  const conv = await getActiveConversation(req.sessionId);
  if (!conv) return res.status(400).json({ error: 'Aucune conversation active.' });
  try {
    await query('INSERT INTO reports(id,conversation_id,reporter_session_id,reason) VALUES($1,$2,$3,$4)', [
      crypto.randomUUID(), conv.id, req.sessionId, cleanText(req.body?.reason || 'Autre', 120) || 'Autre'
    ]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Le signalement n’a pas pu être enregistré.' }); }
});

router.post('/chat/block', requireSession, async (req, res) => {
  const conv = await getActiveConversation(req.sessionId);
  if (!conv) return res.status(400).json({ error: 'Aucune conversation active.' });
  const partnerId = conv.participant_one === req.sessionId ? conv.participant_two : conv.participant_one;
  try {
    await query('INSERT INTO session_blocks(blocker_session_id, blocked_session_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [req.sessionId, partnerId]);
    await logEvent('session_blocked', req.sessionId, { conversationId: conv.id });
    await endActiveConversation(req.sessionId, 'ended', 'blocked');
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Impossible de bloquer cet interlocuteur.' }); }
});

router.get('/payments/config', async (_req, res) => {
  await refreshSettings();
  res.json({ paymentsEnabled, price, callPrice, currency: 'XOF', providers: getProvidersStatus() });
});

router.post('/call/match', requireSession, async (req, res) => {
  await refreshSettings();
  await query('UPDATE anonymous_sessions SET last_seen=NOW() WHERE id=$1', [req.sessionId]);
  await endActiveConversation(req.sessionId, 'ended');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("DELETE FROM match_queue WHERE queued_at < NOW() - INTERVAL '20 seconds'");
    await client.query('DELETE FROM match_queue WHERE session_id=$1', [req.sessionId]);

    const candidate = await client.query(
      `SELECT q.session_id
       FROM match_queue q
       JOIN anonymous_sessions s ON s.id = q.session_id
       WHERE q.session_id <> $1
         AND q.mode = 'call'
         AND s.banned = FALSE
         AND (s.suspended_until IS NULL OR s.suspended_until <= NOW())
         AND NOT EXISTS (
           SELECT 1 FROM conversations c
           WHERE c.status='active' AND (c.participant_one=q.session_id OR c.participant_two=q.session_id)
         )
         AND NOT EXISTS (
           SELECT 1 FROM session_blocks b
           WHERE (b.blocker_session_id=$1 AND b.blocked_session_id=q.session_id)
              OR (b.blocker_session_id=q.session_id AND b.blocked_session_id=$1)
         )
       ORDER BY q.queued_at ASC
       LIMIT 1
       FOR UPDATE OF q SKIP LOCKED`,
      [req.sessionId]
    );

    if (!candidate.rowCount) {
      await client.query(
        `INSERT INTO match_queue(session_id, theme, mode, queued_at) VALUES($1, 'call', 'call', NOW())
         ON CONFLICT(session_id) DO UPDATE SET theme='call', mode='call', queued_at=NOW()`,
        [req.sessionId]
      );
      await client.query('COMMIT');
      return res.json({ status: 'waiting' });
    }

    const partnerId = candidate.rows[0].session_id;
    await client.query('DELETE FROM match_queue WHERE session_id = ANY($1::uuid[])', [[req.sessionId, partnerId]]);
    const roomId = crypto.randomUUID();
    const callId = crypto.randomUUID();
    await client.query(
      `INSERT INTO conversations(id, participant_one, participant_two, theme, mode) VALUES($1,$2,$3,'call','call')`,
      [roomId, req.sessionId, partnerId]
    );
    const insertedCall = await client.query(
      `INSERT INTO call_sessions(id, conversation_id, initiator_session_id, recipient_session_id, status, started_at, free_until, applied_price)
       VALUES($1,$2,$3,$4,'active',NOW(),NOW() + INTERVAL '2 minutes',$5) RETURNING *`,
      [callId, roomId, req.sessionId, partnerId, callPrice]
    );
    await client.query('COMMIT');

    const callRow = insertedCall.rows[0];
    await Promise.all([
      logEvent('call_started', req.sessionId, { conversationId: roomId, callId }),
      logEvent('call_started', partnerId, { conversationId: roomId, callId }),
      broadcastRealtime(`jokkoo:user:${partnerId}`, 'call:matched', {
        roomId, callId, freeUntil: callRow.free_until, extended: false, isInitiator: false
      })
    ]);
    return res.json({
      status: 'active',
      roomId,
      callId,
      freeUntil: callRow.free_until,
      extended: false,
      isInitiator: true
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('call/match:', err);
    res.status(500).json({ error: 'Impossible de rejoindre le salon d’appel.' });
  } finally {
    client.release();
  }
});

router.get('/call/status', requireSession, async (req, res) => {
  try {
    await query('UPDATE anonymous_sessions SET last_seen=NOW() WHERE id=$1', [req.sessionId]);
    const r = await query(
      `SELECT cs.*, c.status AS conv_status
       FROM call_sessions cs
       JOIN conversations c ON c.id = cs.conversation_id
       WHERE (cs.initiator_session_id=$1 OR cs.recipient_session_id=$1)
         AND cs.status IN ('active','paused_payment')
         AND c.status = 'active'
       ORDER BY cs.created_at DESC LIMIT 1`,
      [req.sessionId]
    );
    if (r.rowCount) {
      const c = r.rows[0];
      return res.json({
        status: c.status,
        roomId: c.conversation_id,
        callId: c.id,
        freeUntil: c.free_until,
        extended: c.extended,
        isInitiator: c.initiator_session_id === req.sessionId
      });
    }
    const q = await query("SELECT 1 FROM match_queue WHERE session_id=$1 AND mode='call' AND queued_at >= NOW() - INTERVAL '20 seconds'", [req.sessionId]);
    if (q.rowCount) {
      await query('UPDATE match_queue SET queued_at=NOW() WHERE session_id=$1', [req.sessionId]);
      return res.json({ status: 'waiting' });
    }
    res.json({ status: 'idle' });
  } catch (e) { console.error('call/status:', e); res.status(500).json({ error: 'Erreur statut appel.' }); }
});

router.post('/call/end', requireSession, async (req, res) => {
  const callId = String(req.body?.callId || '');
  try {
    await query('DELETE FROM match_queue WHERE session_id=$1', [req.sessionId]);
    const r = callId
      ? await query(
          "UPDATE call_sessions SET status='ended', ended_at=NOW() WHERE id=$1 AND (initiator_session_id=$2 OR recipient_session_id=$2) AND status <> 'ended' RETURNING *",
          [callId, req.sessionId]
        )
      : await query(
          "UPDATE call_sessions SET status='ended', ended_at=NOW() WHERE (initiator_session_id=$1 OR recipient_session_id=$1) AND status <> 'ended' RETURNING *",
          [req.sessionId]
        );
    if (r.rowCount) {
      const c = r.rows[0];
      await query("UPDATE conversations SET status='ended', ended_at=NOW() WHERE id=$1 AND status='active'", [c.conversation_id]);
      const partnerId = c.initiator_session_id === req.sessionId ? c.recipient_session_id : c.initiator_session_id;
      await Promise.all([
        broadcastRealtime(`jokkoo:user:${req.sessionId}`, 'call:ended', { callId: c.id, self: true }),
        broadcastRealtime(`jokkoo:user:${partnerId}`, 'call:ended', { callId: c.id, reason: 'partner_left' })
      ]);
    }
    res.json({ ok: true });
  } catch (e) { console.error('call/end:', e); res.status(500).json({ error: 'Erreur fin d’appel.' }); }
});

router.post('/call/extend', requireSession, async (req, res) => {
  await refreshSettings();
  const callId = String(req.body?.callId || '');
  const provider = String(req.body?.provider || '').toLowerCase();
  if (!callId) return res.status(400).json({ error: 'Appel invalide.' });
  if (!paymentsEnabled) {
    return res.status(503).json({ error: 'Les paiements sont actuellement désactivés par l’administrateur.' });
  }
  try {
    const r = await query(
      "SELECT * FROM call_sessions WHERE id=$1 AND (initiator_session_id=$2 OR recipient_session_id=$2) AND status <> 'ended'",
      [callId, req.sessionId]
    );
    if (!r.rowCount) return res.status(404).json({ error: 'Appel introuvable ou terminé.' });
    const call = r.rows[0];
    if (call.extended) return res.json({ extended: true, call });

    const appliedPrice = callPrice;
    const creditRes = await query('SELECT balance FROM session_credits WHERE session_id=$1', [req.sessionId]);
    const creditBalance = creditRes.rows[0]?.balance || 0;

    if (appliedPrice === 0 || creditBalance >= appliedPrice) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        if (appliedPrice > 0) {
          const debited = await client.query(
            'UPDATE session_credits SET balance = balance - $1, updated_at=NOW() WHERE session_id=$2 AND balance >= $1 RETURNING balance',
            [appliedPrice, req.sessionId]
          );
          if (!debited.rowCount) throw new Error('Crédit insuffisant.');
        }
        const updated = await client.query(
          "UPDATE call_sessions SET extended=TRUE, status='active', applied_price=$2 WHERE id=$1 RETURNING *",
          [call.id, appliedPrice]
        );
        await client.query('COMMIT');
        await Promise.all([
          broadcastRealtime(`jokkoo:user:${call.initiator_session_id}`, 'call:extended', { callId: call.id }),
          broadcastRealtime(`jokkoo:user:${call.recipient_session_id}`, 'call:extended', { callId: call.id })
        ]);
        return res.json({ extended: true, call: updated.rows[0], usedCredit: appliedPrice > 0 });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally { client.release(); }
    }

    if (!['wave', 'orange_money'].includes(provider)) {
      return res.status(400).json({ error: 'Choisis un moyen de paiement valide (Wave ou Orange Money).' });
    }
    const paymentId = crypto.randomUUID();
    await query(
      `INSERT INTO payments(id, conversation_id, payer_session_id, amount, currency, status, provider, idempotency_key, metadata)
       VALUES($1,$2,$3,$4,'XOF','pending',$5,$6,$7)`,
      [paymentId, call.conversation_id, req.sessionId, appliedPrice, provider, crypto.randomUUID(), JSON.stringify({ type: 'call_extension', callId: call.id })]
    );
    try {
      const initResult = await initiateProviderPayment({
        provider, amount: appliedPrice, currency: 'XOF', paymentId, shareRequestId: call.id, description: 'Jokkoo - Prolongation appel audio'
      });
      await query('UPDATE payments SET provider_reference=$1 WHERE id=$2', [initResult.providerReference, paymentId]);
      await query("UPDATE call_sessions SET payment_id=$1, applied_price=$2, status='paused_payment' WHERE id=$3", [paymentId, appliedPrice, call.id]);
      return res.json({ paymentId, checkoutUrl: initResult.checkoutUrl });
    } catch (providerErr) {
      await query("UPDATE payments SET status='failed', metadata=$2 WHERE id=$1", [paymentId, JSON.stringify({ error: providerErr.message })]);
      const code = providerErr instanceof ProviderNotConfiguredError ? 503 : 502;
      return res.status(code).json({ error: providerErr.message });
    }
  } catch (e) { console.error('call/extend:', e); res.status(500).json({ error: 'Impossible de prolonger l’appel.' }); }
});

router.get('/session/credit', requireSession, async (req, res) => {
  try {
    const r = await query('SELECT balance FROM session_credits WHERE session_id=$1', [req.sessionId]);
    res.json({ balance: r.rows[0]?.balance || 0, currency: 'XOF' });
  } catch { res.status(500).json({ error: 'Impossible de lire le crédit.' }); }
});

router.post('/contacts/request', requireSession, async (req, res) => {
  await refreshSettings();
  const conv = await getActiveConversation(req.sessionId);
  if (!conv) return res.status(400).json({ error: 'Aucune conversation active.' });
  if (!paymentsEnabled) {
    return res.status(503).json({ error: 'L’échange payant de contacts est actuellement désactivé par l’administrateur.' });
  }
  const recipientId = conv.participant_one === req.sessionId ? conv.participant_two : conv.participant_one;
  const provider = String(req.body?.provider || '').toLowerCase();
  const idempotencyKey = String(req.body?.idempotencyKey || crypto.randomUUID()).slice(0, 100);

  try {
    const existing = await query(
      `SELECT * FROM contact_share_requests WHERE conversation_id=$1 AND status IN ('awaiting_payment','pending_consent') ORDER BY created_at DESC LIMIT 1`,
      [conv.id]
    );
    if (existing.rowCount) {
      return res.status(409).json({ error: 'Une demande d’échange de contacts est déjà en cours pour cette conversation.' });
    }
    const appliedPrice = price;
    const shareRequestId = crypto.randomUUID();
    const creditRes = await query('SELECT balance FROM session_credits WHERE session_id=$1', [req.sessionId]);
    const creditBalance = creditRes.rows[0]?.balance || 0;

    if (appliedPrice === 0 || creditBalance >= appliedPrice) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        if (appliedPrice > 0) {
          const debited = await client.query(
            'UPDATE session_credits SET balance = balance - $1, updated_at=NOW() WHERE session_id=$2 AND balance >= $1 RETURNING balance',
            [appliedPrice, req.sessionId]
          );
          if (!debited.rowCount) throw new Error('Crédit insuffisant.');
        }
        const inserted = await client.query(
          `INSERT INTO contact_share_requests(id, conversation_id, requester_session_id, recipient_session_id, applied_price, currency, status)
           VALUES($1,$2,$3,$4,$5,'XOF','pending_consent') RETURNING *`,
          [shareRequestId, conv.id, req.sessionId, recipientId, appliedPrice]
        );
        await client.query('COMMIT');
        await emitShareRequestUpdate(inserted.rows[0]);
        return res.json({ shareRequest: sanitizeShareRequestFor(inserted.rows[0], req.sessionId), usedCredit: appliedPrice > 0 });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally { client.release(); }
    }

    if (!['wave', 'orange_money'].includes(provider)) {
      return res.status(400).json({ error: 'Choisis un moyen de paiement valide (Wave ou Orange Money).' });
    }
    const paymentId = crypto.randomUUID();
    await query(
      `INSERT INTO payments(id, conversation_id, payer_session_id, amount, currency, status, provider, idempotency_key)
       VALUES($1,$2,$3,$4,'XOF','pending',$5,$6)`,
      [paymentId, conv.id, req.sessionId, appliedPrice, provider, idempotencyKey]
    );
    try {
      const initResult = await initiateProviderPayment({
        provider, amount: appliedPrice, currency: 'XOF', paymentId, shareRequestId, description: 'Jokkoo - Échange de contacts'
      });
      await query('UPDATE payments SET provider_reference=$1 WHERE id=$2', [initResult.providerReference, paymentId]);
      const reqInsert = await query(
        `INSERT INTO contact_share_requests(id, conversation_id, requester_session_id, recipient_session_id, applied_price, currency, payment_id, status)
         VALUES($1,$2,$3,$4,$5,'XOF',$6,'awaiting_payment') RETURNING *`,
        [shareRequestId, conv.id, req.sessionId, recipientId, appliedPrice, paymentId]
      );
      await emitShareRequestUpdate(reqInsert.rows[0]);
      return res.json({ shareRequest: sanitizeShareRequestFor(reqInsert.rows[0], req.sessionId), paymentId, checkoutUrl: initResult.checkoutUrl });
    } catch (providerErr) {
      await query("UPDATE payments SET status='failed', metadata=$2 WHERE id=$1", [paymentId, JSON.stringify({ error: providerErr.message })]);
      const code = providerErr instanceof ProviderNotConfiguredError ? 503 : 502;
      return res.status(code).json({ error: providerErr.message });
    }
  } catch (e) { console.error('contacts/request:', e); res.status(500).json({ error: 'Impossible de créer la demande.' }); }
});

router.post('/contacts/respond', requireSession, async (req, res) => {
  const shareRequestId = String(req.body?.shareRequestId || '');
  const accept = Boolean(req.body?.accept);
  const contact = cleanText(req.body?.contact, 160);
  if (!shareRequestId) return res.status(400).json({ error: 'Demande invalide.' });
  try {
    const r = await query('SELECT * FROM contact_share_requests WHERE id=$1', [shareRequestId]);
    if (!r.rowCount) return res.status(404).json({ error: 'Demande introuvable.' });
    const reqRow = r.rows[0];
    if (![reqRow.requester_session_id, reqRow.recipient_session_id].includes(req.sessionId)) {
      return res.status(403).json({ error: 'Accès refusé.' });
    }
    if (reqRow.status !== 'pending_consent') {
      return res.status(400).json({ error: 'Cette demande ne peut plus être modifiée.' });
    }
    if (!accept) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const declined = await client.query(
          "UPDATE contact_share_requests SET status='declined', updated_at=NOW(), completed_at=NOW() WHERE id=$1 AND status='pending_consent' RETURNING *",
          [shareRequestId]
        );
        if (declined.rowCount && reqRow.payment_id) {
          const pay = await client.query('SELECT id, amount, payer_session_id, status, refund_status FROM payments WHERE id=$1', [reqRow.payment_id]);
          const p = pay.rows[0];
          if (p && p.status === 'confirmed' && p.amount > 0 && p.refund_status === 'none') {
            await client.query(
              `INSERT INTO session_credits(session_id, balance, updated_at) VALUES($1,$2,NOW())
               ON CONFLICT(session_id) DO UPDATE SET balance = session_credits.balance + EXCLUDED.balance, updated_at=NOW()`,
              [p.payer_session_id, p.amount]
            );
            await client.query("UPDATE payments SET refund_status='credited' WHERE id=$1", [p.id]);
          }
        }
        await client.query('COMMIT');
        if (declined.rowCount) {
          await emitShareRequestUpdate(declined.rows[0]);
          return res.json({ shareRequest: sanitizeShareRequestFor(declined.rows[0], req.sessionId) });
        }
      } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
      return res.json({ ok: true });
    }

    if (contact.length < 3) return res.status(400).json({ error: 'Saisis une coordonnée valide (3 à 160 caractères).' });
    const isRequester = reqRow.requester_session_id === req.sessionId;
    const updated = await query(
      isRequester
        ? `UPDATE contact_share_requests
           SET requester_consent=TRUE, requester_contact=$2,
               status=CASE WHEN recipient_consent THEN 'accepted' ELSE 'pending_consent' END,
               completed_at=CASE WHEN recipient_consent THEN NOW() ELSE completed_at END, updated_at=NOW()
           WHERE id=$1 AND status='pending_consent' RETURNING *`
        : `UPDATE contact_share_requests
           SET recipient_consent=TRUE, recipient_contact=$2,
               status=CASE WHEN requester_consent THEN 'accepted' ELSE 'pending_consent' END,
               completed_at=CASE WHEN requester_consent THEN NOW() ELSE completed_at END, updated_at=NOW()
           WHERE id=$1 AND status='pending_consent' RETURNING *`,
      [shareRequestId, contact]
    );
    if (updated.rowCount) {
      await emitShareRequestUpdate(updated.rows[0]);
      return res.json({ shareRequest: sanitizeShareRequestFor(updated.rows[0], req.sessionId) });
    }
    res.json({ ok: true });
  } catch (e) { console.error('contacts/respond:', e); res.status(500).json({ error: 'Impossible d’enregistrer ta réponse.' }); }
});

// Administration
router.post('/admin/login', async (req, res) => {
  await refreshSettings();
  const password = String(req.body?.password || '');
  if (!await bcrypt.compare(password, adminPasswordHash)) return res.status(401).json({ error: 'Identifiants incorrects.' });
  res.json({ token: sign({ type: 'admin' }, '4h') });
});

router.get('/admin/stats', requireAdmin, async (_req, res) => {
  await refreshSettings();
  try {
    const [onlineRes, waitingRes, activeConv, counts, revenue, reportCount, paymentCount, analytics, bans, conv] = await Promise.all([
      query("SELECT COUNT(*)::int AS count FROM anonymous_sessions WHERE banned=FALSE AND last_seen >= NOW() - INTERVAL '2 minutes'"),
      query("SELECT COUNT(*)::int AS count FROM match_queue WHERE queued_at >= NOW() - INTERVAL '20 seconds'"),
      query("SELECT COUNT(*)::int AS count FROM conversations WHERE status='active'"),
      query("SELECT COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours')::int AS conversations_today FROM conversations"),
      query("SELECT COALESCE(SUM(amount),0)::int AS revenue FROM payments WHERE status='confirmed'"),
      query("SELECT COUNT(*)::int AS count FROM reports WHERE status='new'"),
      query('SELECT COUNT(*)::int AS count FROM payments'),
      query(`SELECT COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS visitors_today,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS visitors_week,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS visitors_month FROM analytics_events WHERE event_type='session_created'`),
      query("SELECT COUNT(*)::int AS count FROM anonymous_sessions WHERE banned=TRUE OR (suspended_until IS NOT NULL AND suspended_until > NOW())"),
      query('SELECT COUNT(*)::int AS total FROM conversations')
    ]);
    res.json({
      online: onlineRes.rows[0].count, waiting: waitingRes.rows[0].count, chatting: activeConv.rows[0].count * 2,
      conversations: conv.rows[0].total, conversationsToday: counts.rows[0].conversations_today,
      reports: reportCount.rows[0].count, payments: paymentCount.rows[0].count, revenue: revenue.rows[0].revenue,
      price, callPrice, paymentsEnabled, activeBans: bans.rows[0].count,
      visitorsToday: analytics.rows[0].visitors_today, visitorsWeek: analytics.rows[0].visitors_week, visitorsMonth: analytics.rows[0].visitors_month
    });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Erreur de lecture des statistiques.' }); }
});

router.get('/admin/reports', requireAdmin, async (_req, res) => {
  try {
    const r = await query(
      `SELECT r.id, r.conversation_id AS "conversationId", r.reporter_session_id AS reporter,
              CASE WHEN c.participant_one = r.reporter_session_id THEN c.participant_two ELSE c.participant_one END AS "reportedSessionId",
              s.banned AS "reportedBanned", s.suspended_until AS "reportedSuspendedUntil",
              r.reason, r.status, r.created_at AS "createdAt"
       FROM reports r JOIN conversations c ON c.id = r.conversation_id
       LEFT JOIN anonymous_sessions s ON s.id = (CASE WHEN c.participant_one = r.reporter_session_id THEN c.participant_two ELSE c.participant_one END)
       ORDER BY r.created_at DESC LIMIT 100`
    );
    res.json(r.rows);
  } catch { res.status(500).json({ error: 'Impossible de charger les signalements.' }); }
});

router.post('/admin/reports/:id/action', requireAdmin, async (req, res) => {
  const reportId = req.params.id;
  const action = String(req.body?.action || '');
  if (!['dismiss', 'suspend', 'ban'].includes(action)) return res.status(400).json({ error: 'Action invalide.' });
  try {
    const r = await query(
      `SELECT r.id, r.reporter_session_id, c.participant_one, c.participant_two
       FROM reports r JOIN conversations c ON c.id = r.conversation_id WHERE r.id=$1`,
      [reportId]
    );
    if (!r.rowCount) return res.status(404).json({ error: 'Signalement introuvable.' });
    const row = r.rows[0];
    const targetSessionId = row.participant_one === row.reporter_session_id ? row.participant_two : row.participant_one;
    if (action === 'dismiss') {
      await query("UPDATE reports SET status='dismissed' WHERE id=$1", [reportId]);
      return res.json({ ok: true, status: 'dismissed' });
    }
    if (action === 'suspend') {
      await query("UPDATE anonymous_sessions SET suspended_until = NOW() + INTERVAL '24 hours' WHERE id=$1", [targetSessionId]);
      await query("UPDATE reports SET status='resolved' WHERE id=$1", [reportId]);
    } else if (action === 'ban') {
      await query('UPDATE anonymous_sessions SET banned=TRUE WHERE id=$1', [targetSessionId]);
      await query("UPDATE reports SET status='resolved' WHERE id=$1", [reportId]);
    }
    await query('DELETE FROM match_queue WHERE session_id=$1', [targetSessionId]);
    await endActiveConversation(targetSessionId, 'disconnected');
    await broadcastRealtime(`jokkoo:user:${targetSessionId}`, 'session:banned', { action });
    res.json({ ok: true, status: 'resolved', action });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Impossible d’appliquer la sanction.' }); }
});

router.get('/admin/conversations', requireAdmin, async (_req, res) => {
  try {
    const r = await query(
      `SELECT c.id, c.started_at AS "startedAt", c.ended_at AS "endedAt", c.status, COUNT(m.id)::int AS "messageCount"
       FROM conversations c LEFT JOIN chat_messages m ON m.conversation_id = c.id
       GROUP BY c.id ORDER BY c.started_at DESC LIMIT 100`
    );
    res.json(r.rows);
  } catch { res.status(500).json({ error: 'Impossible de charger les conversations.' }); }
});

router.get('/admin/payments', requireAdmin, async (_req, res) => {
  try {
    const r = await query(`SELECT id, conversation_id AS "conversationId", payer_session_id AS payer, amount, currency, status, provider, provider_reference AS "providerReference", created_at AS "createdAt", confirmed_at AS "confirmedAt" FROM payments ORDER BY created_at DESC LIMIT 100`);
    res.json(r.rows);
  } catch { res.status(500).json({ error: 'Impossible de charger les paiements.' }); }
});

router.get('/admin/payments/export.csv', requireAdmin, async (_req, res) => {
  try {
    const r = await query(`SELECT id, conversation_id, payer_session_id, amount, currency, status, provider, provider_reference, created_at, confirmed_at FROM payments ORDER BY created_at DESC`);
    const escapeCsv = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = 'id,conversation_id,payer_session_id,amount,currency,status,provider,provider_reference,created_at,confirmed_at';
    const lines = r.rows.map(row => [
      row.id, row.conversation_id, row.payer_session_id, row.amount, row.currency,
      row.status, row.provider, row.provider_reference, row.created_at?.toISOString?.() || row.created_at, row.confirmed_at?.toISOString?.() || row.confirmed_at
    ].map(escapeCsv).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="jokkoo-transactions.csv"');
    res.send([header, ...lines].join('\n'));
  } catch { res.status(500).json({ error: 'Impossible d’exporter les transactions.' }); }
});

router.get('/admin/pricing-history', requireAdmin, async (_req, res) => {
  try {
    const r = await query('SELECT id, old_price AS "oldPrice", new_price AS "newPrice", changed_at AS "changedAt" FROM price_history ORDER BY changed_at DESC LIMIT 50');
    res.json(r.rows);
  } catch { res.status(500).json({ error: 'Impossible de charger l’historique des prix.' }); }
});

router.put('/admin/pricing', requireAdmin, async (req, res) => {
  await refreshSettings();
  const next = req.body?.price !== undefined ? Number(req.body.price) : price;
  const nextCall = req.body?.callPrice !== undefined ? Number(req.body.callPrice) : callPrice;
  if (!Number.isInteger(next) || next < 0 || next > 1000000 || !Number.isInteger(nextCall) || nextCall < 0 || nextCall > 1000000) {
    return res.status(400).json({ error: 'Prix invalide.' });
  }
  try {
    const previous = price;
    await query("INSERT INTO app_settings(key,value) VALUES('contact_price_fcfa',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()", [String(next)]);
    await query("INSERT INTO app_settings(key,value) VALUES('call_extension_price_fcfa',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()", [String(nextCall)]);
    if (previous !== next) await query('INSERT INTO price_history(old_price, new_price) VALUES($1,$2)', [previous, next]);
    price = next;
    callPrice = nextCall;
    res.json({ price, callPrice });
  } catch { res.status(500).json({ error: 'Impossible de sauvegarder le prix.' }); }
});

router.put('/admin/payments-toggle', requireAdmin, async (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  try {
    await query("INSERT INTO app_settings(key,value) VALUES('payments_enabled',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()", [String(enabled)]);
    paymentsEnabled = enabled;
    res.json({ paymentsEnabled });
  } catch { res.status(500).json({ error: 'Impossible de modifier le statut des paiements.' }); }
});

router.post('/admin/password', requireAdmin, async (req, res) => {
  const next = String(req.body?.newPassword || '');
  if (next.length < 12) return res.status(400).json({ error: 'Utilise au moins 12 caractères.' });
  try {
    adminPasswordHash = await bcrypt.hash(next, 12);
    await query("INSERT INTO app_settings(key,value) VALUES('admin_password_hash',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()", [adminPasswordHash]);
    res.json({ ok: true, message: 'Mot de passe administrateur sauvegardé.' });
  } catch { res.status(500).json({ error: 'Impossible de sauvegarder le mot de passe.' }); }
});

router.post('/admin/purge', requireAdmin, async (_req, res) => {
  try {
    await query('DELETE FROM analytics_events WHERE created_at < NOW() - make_interval(days => $1)', [DATA_RETENTION_DAYS]);
    await query(
      `DELETE FROM conversations c WHERE c.status <> 'active' AND COALESCE(c.ended_at, c.started_at) < NOW() - make_interval(days => $1)
       AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.conversation_id = c.id)
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.conversation_id = c.id)`,
      [DATA_RETENTION_DAYS]
    );
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Erreur lors de la purge.' }); }
});

app.use('/api', router);
app.use('/', router);

export const handler = serverless(app);
