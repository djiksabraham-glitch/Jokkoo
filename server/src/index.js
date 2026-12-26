import 'dotenv/config';
import express from 'express';
import http from 'http';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { Server } from 'socket.io';
import crypto from 'crypto';
import pg from 'pg';
import {
  getProvidersStatus,
  initiateProviderPayment,
  verifyWebhookSignature,
  ProviderNotConfiguredError
} from './payments/providers.js';

const { Pool } = pg;
const app = express();
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
const server = http.createServer(app);
const PORT = Number(process.env.PORT || 4000);
const DATA_RETENTION_DAYS = Math.max(1, Number(process.env.DATA_RETENTION_DAYS || 30));
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('JWT_SECRET doit contenir au moins 32 caractères.');
const secret = JWT_SECRET;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL est obligatoire. Configure Supabase dans server/.env.');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: Number(process.env.PG_POOL_MAX || 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});
const allowedOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(v => v.trim());
app.use(helmet());
app.use(cors({ origin: allowedOrigins, credentials: true }));

// Webhook paiement : doit recevoir le corps brut avant express.json() pour vérifier la signature HMAC.
app.post('/api/payments/webhook/:provider', express.raw({ type: 'application/json', limit: '64kb' }), async (req, res) => {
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
    if (payment.status === 'confirmed') {
      return res.json({ ok: true, idempotent: true });
    }
    if (event.status === 'confirmed') {
      await query(
        "UPDATE payments SET status='confirmed', confirmed_at=NOW(), provider_reference=COALESCE(provider_reference,$2) WHERE id=$1 AND status<>'confirmed'",
        [payment.id, event.providerReference]
      );
      const reqRes = await query(
        `UPDATE contact_share_requests SET status='pending_consent', updated_at=NOW()
         WHERE payment_id=$1 AND status='awaiting_payment'
         RETURNING *`,
        [payment.id]
      );
      if (reqRes.rowCount) await emitShareRequestUpdate(reqRes.rows[0]);
      await logEvent('payment_confirmed', payment.payer_session_id, { paymentId: payment.id, provider, amount: payment.amount });
    } else if (event.status === 'failed') {
      await query("UPDATE payments SET status='failed' WHERE id=$1 AND status='pending'", [payment.id]);
      const reqRes = await query(
        `UPDATE contact_share_requests SET status='cancelled', updated_at=NOW()
         WHERE payment_id=$1 AND status='awaiting_payment'
         RETURNING *`,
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
app.use('/api', rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));
const io = new Server(server, { cors: { origin: allowedOrigins, methods: ['GET', 'POST'] }, pingInterval: 25000, pingTimeout: 20000 });

const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 15, standardHeaders: true, legacyHeaders: false, message: { error: 'Trop de tentatives. Réessaie dans quelques minutes.' } });
const sessionLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Trop de sessions créées. Réessaie plus tard.' } });

const socketBuckets = new Map();
function allowSocketAction(key, max, windowMs) {
  const now = Date.now();
  const entry = socketBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    socketBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count += 1;
  return true;
}
function cleanText(value, maxLen) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}
// La présence et la file d'attente restent en mémoire (temps réel). Les données métier sont persistées dans PostgreSQL.
const onlineSockets = new Map(); // sessionId -> socketId
const queue = [];
const conversations = new Map(); // roomId -> { participants, startedAt }
let price = Math.max(0, Number(process.env.CONTACT_PRICE_FCFA || 500));
let paymentsEnabled = false;
let adminPasswordHash;
const sign = (payload, expiresIn = '12h') => jwt.sign(payload, secret, { expiresIn });
const verify = token => jwt.verify(token, secret);
const query = (sql, params = []) => pool.query(sql, params);

async function migrate() {
  await query(`CREATE TABLE IF NOT EXISTS anonymous_sessions (
    id UUID PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(), age_confirmed_at TIMESTAMPTZ, banned BOOLEAN NOT NULL DEFAULT FALSE, suspended_until TIMESTAMPTZ
  );
  ALTER TABLE anonymous_sessions ADD COLUMN IF NOT EXISTS age_confirmed_at TIMESTAMPTZ;
  ALTER TABLE anonymous_sessions ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;
  CREATE TABLE IF NOT EXISTS session_blocks (
    blocker_session_id UUID NOT NULL REFERENCES anonymous_sessions(id) ON DELETE CASCADE,
    blocked_session_id UUID NOT NULL REFERENCES anonymous_sessions(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (blocker_session_id, blocked_session_id)
  );
  CREATE TABLE IF NOT EXISTS conversations (
    id UUID PRIMARY KEY, participant_one UUID NOT NULL REFERENCES anonymous_sessions(id), participant_two UUID NOT NULL REFERENCES anonymous_sessions(id),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ended_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','interrupted'))
  );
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
  CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
  CREATE TABLE IF NOT EXISTS price_history (id BIGSERIAL PRIMARY KEY, old_price INTEGER, new_price INTEGER NOT NULL CHECK (new_price >= 0), changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
  CREATE TABLE IF NOT EXISTS analytics_events (id BIGSERIAL PRIMARY KEY, event_type TEXT NOT NULL, session_id UUID REFERENCES anonymous_sessions(id) ON DELETE SET NULL, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
  CREATE INDEX IF NOT EXISTS analytics_events_created_at_idx ON analytics_events(created_at);`);
  await query(`UPDATE conversations SET status='interrupted', ended_at=NOW() WHERE status='active'`);
  const setting = await query("SELECT value FROM app_settings WHERE key='contact_price_fcfa'");
  if (setting.rowCount) price = Number(setting.rows[0].value);
  else await query("INSERT INTO app_settings(key,value) VALUES('contact_price_fcfa',$1) ON CONFLICT(key) DO NOTHING", [String(price)]);
  const paySetting = await query("SELECT value FROM app_settings WHERE key='payments_enabled'");
  if (paySetting.rowCount) paymentsEnabled = paySetting.rows[0].value === 'true';
  else await query("INSERT INTO app_settings(key,value) VALUES('payments_enabled',$1) ON CONFLICT(key) DO NOTHING", [String(paymentsEnabled)]);
  const adminSetting = await query("SELECT value FROM app_settings WHERE key='admin_password_hash'");
  adminPasswordHash = adminSetting.rows[0]?.value || await bcrypt.hash(process.env.ADMIN_PASSWORD || 'change-this-admin-password', 12);
  if (!adminSetting.rowCount) await query("INSERT INTO app_settings(key,value) VALUES('admin_password_hash',$1) ON CONFLICT(key) DO NOTHING", [adminPasswordHash]);
}
async function logEvent(type, sessionId = null, metadata = {}) {
  await query('INSERT INTO analytics_events(event_type,session_id,metadata) VALUES($1,$2,$3)', [type, sessionId, JSON.stringify(metadata)]);
}
function cleanQueue() {
  for (let i = queue.length - 1; i >= 0; i--) if (!onlineSockets.has(queue[i]) || activeConversationFor(queue[i])) queue.splice(i, 1);
}
function removeFromQueue(id) { const i = queue.indexOf(id); if (i !== -1) queue.splice(i, 1); }
function activeConversationFor(sessionId) {
  for (const [roomId, c] of conversations) if (c.participants.includes(sessionId)) return [roomId, c];
  return null;
}
const onlineCount = () => onlineSockets.size;
const waitingCount = () => { cleanQueue(); return queue.length; };
const broadcastStats = () => io.emit('public:stats', { online: onlineCount(), waiting: waitingCount() });
async function getStats() {
  const [counts, revenue, reportCount, paymentCount, analytics, bans] = await Promise.all([
    query(`SELECT COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '24 hours')::int AS conversations_today FROM conversations`),
    query("SELECT COALESCE(SUM(amount),0)::int AS revenue FROM payments WHERE status='confirmed'"),
    query("SELECT COUNT(*)::int AS count FROM reports WHERE status='new'"),
    query('SELECT COUNT(*)::int AS count FROM payments'),
    query(`SELECT COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS visitors_today,
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS visitors_week,
      COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS visitors_month FROM analytics_events WHERE event_type='session_created'`),
    query(`SELECT COUNT(*)::int AS count FROM anonymous_sessions WHERE banned=TRUE OR (suspended_until IS NOT NULL AND suspended_until > NOW())`)
  ]);
  const conv = await query("SELECT COUNT(*)::int AS total FROM conversations");
  return { online: onlineCount(), waiting: waitingCount(), chatting: conversations.size * 2, conversations: conv.rows[0].total,
    conversationsToday: counts.rows[0].conversations_today, reports: reportCount.rows[0].count, payments: paymentCount.rows[0].count,
    revenue: revenue.rows[0].revenue, price, paymentsEnabled, activeBans: bans.rows[0].count,
    visitorsToday: analytics.rows[0].visitors_today, visitorsWeek: analytics.rows[0].visitors_week, visitorsMonth: analytics.rows[0].visitors_month };
}

app.get('/api/health', async (_req, res) => {
  try { await query('SELECT 1'); res.json({ ok: true, database: 'connected', name: 'Jokkoo API' }); }
  catch { res.status(503).json({ ok: false, database: 'unavailable' }); }
});
app.post('/api/session', sessionLimiter, async (req, res) => {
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
app.post('/api/admin/login', authLimiter, async (req, res) => {
  const password = String(req.body?.password || '');
  if (!await bcrypt.compare(password, adminPasswordHash)) return res.status(401).json({ error: 'Identifiants incorrects.' });
  res.json({ token: sign({ type: 'admin' }, '4h') });
});
const requireAdmin = (req, res, next) => {
  try { const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); const payload = verify(token); if (payload.type !== 'admin') throw new Error('forbidden'); req.admin = payload; next(); }
  catch { res.status(401).json({ error: 'Accès administrateur refusé.' }); }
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
  for (const participant of [row.requester_session_id, row.recipient_session_id]) {
    const sockId = onlineSockets.get(participant);
    if (sockId) {
      io.to(sockId).emit('contacts:update', sanitizeShareRequestFor(row, participant));
    }
  }
}

app.get('/api/public/stats', (_req, res) => res.json({ online: onlineCount(), waiting: waitingCount() }));
app.get('/api/payments/config', (_req, res) => {
  res.json({ paymentsEnabled, price, currency: 'XOF', providers: getProvidersStatus() });
});
app.get('/api/session/credit', requireSession, async (req, res) => {
  try {
    const r = await query('SELECT balance FROM session_credits WHERE session_id=$1', [req.sessionId]);
    res.json({ balance: r.rows[0]?.balance || 0, currency: 'XOF' });
  } catch { res.status(500).json({ error: 'Impossible de lire le crédit.' }); }
});
app.post('/api/contacts/request', requireSession, async (req, res) => {
  const found = activeConversationFor(req.sessionId);
  if (!found) return res.status(400).json({ error: 'Aucune conversation active.' });
  if (!paymentsEnabled) {
    return res.status(503).json({ error: 'L’échange payant de contacts est actuellement désactivé par l’administrateur.' });
  }
  const [conversationId, conv] = found;
  const recipientId = conv.participants.find(p => p !== req.sessionId);
  if (!recipientId) return res.status(400).json({ error: 'Interlocuteur introuvable.' });

  const provider = String(req.body?.provider || '').toLowerCase();
  const idempotencyKey = String(req.body?.idempotencyKey || crypto.randomUUID()).slice(0, 100);

  try {
    const existing = await query(
      `SELECT * FROM contact_share_requests
       WHERE conversation_id=$1 AND status IN ('awaiting_payment','pending_consent')
       ORDER BY created_at DESC LIMIT 1`,
      [conversationId]
    );
    if (existing.rowCount) {
      return res.status(409).json({ error: 'Une demande d’échange de contacts est déjà en cours pour cette conversation.' });
    }

    const appliedPrice = price;
    const shareRequestId = crypto.randomUUID();

    // Vérifier si gratuit (0 FCFA) ou couvert par un crédit existant de la session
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
          [shareRequestId, conversationId, req.sessionId, recipientId, appliedPrice]
        );
        await client.query('COMMIT');
        await emitShareRequestUpdate(inserted.rows[0]);
        return res.json({ shareRequest: sanitizeShareRequestFor(inserted.rows[0], req.sessionId), usedCredit: appliedPrice > 0 });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    if (!['wave', 'orange_money'].includes(provider)) {
      return res.status(400).json({ error: 'Choisis un moyen de paiement valide (Wave ou Orange Money).' });
    }

    const paymentId = crypto.randomUUID();
    await query(
      `INSERT INTO payments(id, conversation_id, payer_session_id, amount, currency, status, provider, idempotency_key)
       VALUES($1,$2,$3,$4,'XOF','pending',$5,$6)`,
      [paymentId, conversationId, req.sessionId, appliedPrice, provider, idempotencyKey]
    );

    try {
      const initResult = await initiateProviderPayment({
        provider,
        amount: appliedPrice,
        currency: 'XOF',
        paymentId,
        shareRequestId,
        description: 'Jokkoo - Échange de contacts'
      });
      await query('UPDATE payments SET provider_reference=$1 WHERE id=$2', [initResult.providerReference, paymentId]);
      const reqInsert = await query(
        `INSERT INTO contact_share_requests(id, conversation_id, requester_session_id, recipient_session_id, applied_price, currency, payment_id, status)
         VALUES($1,$2,$3,$4,$5,'XOF',$6,'awaiting_payment') RETURNING *`,
        [shareRequestId, conversationId, req.sessionId, recipientId, appliedPrice, paymentId]
      );
      await emitShareRequestUpdate(reqInsert.rows[0]);
      return res.json({
        shareRequest: sanitizeShareRequestFor(reqInsert.rows[0], req.sessionId),
        paymentId,
        checkoutUrl: initResult.checkoutUrl
      });
    } catch (providerErr) {
      await query("UPDATE payments SET status='failed', metadata=$2 WHERE id=$1", [paymentId, JSON.stringify({ error: providerErr.message })]);
      const code = providerErr instanceof ProviderNotConfiguredError ? 503 : 502;
      return res.status(code).json({ error: providerErr.message });
    }
  } catch (e) {
    console.error('contacts/request error:', e);
    res.status(500).json({ error: 'Impossible de créer la demande d’échange.' });
  }
});
app.get('/api/admin/stats', requireAdmin, async (_req, res) => { try { res.json(await getStats()); } catch (e) { console.error(e); res.status(500).json({ error: 'Erreur de lecture des statistiques.' }); } });
app.get('/api/admin/reports', requireAdmin, async (_req, res) => {
  try {
    const r = await query(
      `SELECT r.id, r.conversation_id AS "conversationId", r.reporter_session_id AS reporter,
              CASE WHEN c.participant_one = r.reporter_session_id THEN c.participant_two ELSE c.participant_one END AS "reportedSessionId",
              s.banned AS "reportedBanned", s.suspended_until AS "reportedSuspendedUntil",
              r.reason, r.status, r.created_at AS "createdAt"
       FROM reports r
       JOIN conversations c ON c.id = r.conversation_id
       LEFT JOIN anonymous_sessions s ON s.id = (CASE WHEN c.participant_one = r.reporter_session_id THEN c.participant_two ELSE c.participant_one END)
       ORDER BY r.created_at DESC LIMIT 100`
    );
    res.json(r.rows);
  } catch { res.status(500).json({ error: 'Impossible de charger les signalements.' }); }
});
app.post('/api/admin/reports/:id/action', requireAdmin, async (req, res) => {
  const reportId = req.params.id;
  const action = String(req.body?.action || '');
  if (!['dismiss', 'suspend', 'ban'].includes(action)) {
    return res.status(400).json({ error: 'Action invalide.' });
  }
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
    const targetSockId = onlineSockets.get(targetSessionId);
    if (targetSockId) {
      await endConversation(targetSessionId, 'disconnected');
      io.sockets.sockets.get(targetSockId)?.disconnect(true);
    }
    res.json({ ok: true, status: 'resolved', action });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Impossible d’appliquer la sanction.' }); }
});
app.get('/api/admin/conversations', requireAdmin, async (_req, res) => {
  try {
    const r = await query(
      `SELECT c.id, c.started_at AS "startedAt", c.ended_at AS "endedAt", c.status,
              COUNT(m.id)::int AS "messageCount"
       FROM conversations c
       LEFT JOIN chat_messages m ON m.conversation_id = c.id
       GROUP BY c.id
       ORDER BY c.started_at DESC LIMIT 100`
    );
    res.json(r.rows);
  } catch { res.status(500).json({ error: 'Impossible de charger les conversations.' }); }
});
app.get('/api/admin/payments', requireAdmin, async (_req, res) => {
  try { const r = await query(`SELECT id, conversation_id AS "conversationId", payer_session_id AS payer, amount, currency, status, provider, provider_reference AS "providerReference", created_at AS "createdAt", confirmed_at AS "confirmedAt" FROM payments ORDER BY created_at DESC LIMIT 100`); res.json(r.rows); }
  catch { res.status(500).json({ error: 'Impossible de charger les paiements.' }); }
});
app.get('/api/admin/payments/export.csv', requireAdmin, async (_req, res) => {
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
app.get('/api/admin/pricing-history', requireAdmin, async (_req, res) => {
  try {
    const r = await query('SELECT id, old_price AS "oldPrice", new_price AS "newPrice", changed_at AS "changedAt" FROM price_history ORDER BY changed_at DESC LIMIT 50');
    res.json(r.rows);
  } catch { res.status(500).json({ error: 'Impossible de charger l’historique des prix.' }); }
});
app.put('/api/admin/pricing', requireAdmin, async (req, res) => {
  const next = Number(req.body?.price);
  if (!Number.isInteger(next) || next < 0 || next > 1000000) return res.status(400).json({ error: 'Prix invalide.' });
  try {
    const previous = price;
    await query("INSERT INTO app_settings(key,value) VALUES('contact_price_fcfa',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()", [String(next)]);
    if (previous !== next) {
      await query('INSERT INTO price_history(old_price, new_price) VALUES($1,$2)', [previous, next]);
    }
    price = next;
    res.json({ price });
  } catch { res.status(500).json({ error: 'Impossible de sauvegarder le prix.' }); }
});
app.put('/api/admin/payments-toggle', requireAdmin, async (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  try {
    await query("INSERT INTO app_settings(key,value) VALUES('payments_enabled',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()", [String(enabled)]);
    paymentsEnabled = enabled;
    res.json({ paymentsEnabled });
  } catch { res.status(500).json({ error: 'Impossible de modifier le statut des paiements.' }); }
});
app.post('/api/admin/password', requireAdmin, async (req, res) => {
  const next = String(req.body?.newPassword || '');
  if (next.length < 12) return res.status(400).json({ error: 'Utilise au moins 12 caractères.' });
  try { adminPasswordHash = await bcrypt.hash(next, 12); await query("INSERT INTO app_settings(key,value) VALUES('admin_password_hash',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()", [adminPasswordHash]); res.json({ ok: true, message: 'Mot de passe administrateur sauvegardé.' }); }
  catch { res.status(500).json({ error: 'Impossible de sauvegarder le mot de passe.' }); }
});

io.use(async (socket, next) => {
  try {
    const payload = verify(socket.handshake.auth?.token || '');
    if (payload.type !== 'anonymous' || socket.handshake.auth?.sessionId !== payload.sessionId) throw new Error('invalid');
    const result = await query('SELECT banned, suspended_until FROM anonymous_sessions WHERE id=$1', [payload.sessionId]);
    const row = result.rows[0];
    if (!result.rowCount || row.banned || (row.suspended_until && new Date(row.suspended_until) > new Date())) {
      throw new Error('session unavailable');
    }
    socket.data.sessionId = payload.sessionId; next();
  } catch { next(new Error('Session invalide. Recharge la page.')); }
});
function containsContactInfo(text) {
  const emailRegex = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
  const phoneRegex = /(?:\+?\d[\d\s().-]{6,}\d)/;
  const urlRegex = /(?:https?:\/\/|www\.)\S+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|sn|fr|io|me|co|app|dev|info|biz|xyz)\b(?:\/\S*)?/i;
  const handleRegex = /(?:^|\s)@[a-z0-9._]{3,}/i;
  return emailRegex.test(text) || phoneRegex.test(text) || urlRegex.test(text) || handleRegex.test(text);
}

async function isBlockedBetween(sessionA, sessionB) {
  const r = await query(
    `SELECT 1 FROM session_blocks
     WHERE (blocker_session_id=$1 AND blocked_session_id=$2)
        OR (blocker_session_id=$2 AND blocked_session_id=$1)
     LIMIT 1`,
    [sessionA, sessionB]
  );
  return r.rowCount > 0;
}

async function endConversation(sessionId, reason = 'ended', initiatorReason = null) {
  const found = activeConversationFor(sessionId); if (!found) return;
  const [roomId, conversation] = found; conversations.delete(roomId);
  await query("UPDATE conversations SET status='ended',ended_at=NOW() WHERE id=$1 AND status='active'", [roomId]);
  for (const participant of conversation.participants) {
    const target = onlineSockets.get(participant);
    if (target) {
      const emitReason = participant === sessionId && initiatorReason ? initiatorReason : reason;
      io.to(target).emit('chat:ended', { reason: emitReason });
    }
  }
  broadcastStats();
}
async function findMatch(sessionId) {
  cleanQueue(); removeFromQueue(sessionId);
  if (!onlineSockets.has(sessionId) || activeConversationFor(sessionId)) return;
  let partnerIndex = -1;
  for (let i = 0; i < queue.length; i++) {
    const candidateId = queue[i];
    if (candidateId === sessionId || !onlineSockets.has(candidateId) || activeConversationFor(candidateId)) continue;
    if (await isBlockedBetween(sessionId, candidateId)) continue;
    partnerIndex = i;
    break;
  }
  if (partnerIndex === -1) { queue.push(sessionId); io.to(onlineSockets.get(sessionId)).emit('match:waiting'); broadcastStats(); return; }
  const partnerId = queue.splice(partnerIndex, 1)[0];
  const roomId = crypto.randomUUID(); const participants = [sessionId, partnerId];
  await query('INSERT INTO conversations(id,participant_one,participant_two) VALUES($1,$2,$3)', [roomId, sessionId, partnerId]);
  conversations.set(roomId, { participants, startedAt: Date.now() });
  await Promise.all(participants.map(id => logEvent('conversation_started', id, { conversationId: roomId })));
  const room = `room:${roomId}`;
  for (const id of participants) { const sock = io.sockets.sockets.get(onlineSockets.get(id)); sock?.join(room); sock?.emit('match:found', { roomId, partnerAlias: 'Anonyme' }); }
  broadcastStats();
}

io.on('connection', async socket => {
  const id = socket.data.sessionId;
  const previous = onlineSockets.get(id);
  if (previous && previous !== socket.id) io.sockets.sockets.get(previous)?.disconnect(true);
  onlineSockets.set(id, socket.id);
  await query('UPDATE anonymous_sessions SET last_seen=NOW() WHERE id=$1', [id]);
  await logEvent('session_connected', id);
  socket.emit('public:stats', { online: onlineCount(), waiting: waitingCount() }); broadcastStats();
  socket.on('match:find', () => {
    if (!allowSocketAction(`match:${id}`, 6, 20_000)) {
      socket.emit('chat:error', { message: 'Trop de recherches rapides. Patiente quelques secondes.' });
      return;
    }
    findMatch(id).catch(console.error);
  });
  socket.on('chat:message', async payload => {
    if (!allowSocketAction(`msg:${id}`, 15, 10_000)) {
      socket.emit('chat:error', { message: 'Tu envoies des messages trop rapidement. Ralentis un peu.' });
      return;
    }
    const found = activeConversationFor(id); if (!found) return;
    const body = cleanText(payload?.text, 1000); if (!body) return;
    if (containsContactInfo(body)) { socket.emit('chat:blocked', { message: 'Les coordonnées et liens sont masqués dans le chat gratuit. Utilise la demande d’échange de contacts.' }); return; }
    const message = { id: crypto.randomUUID(), text: body, sender: id, sentAt: Date.now() };
    try { await query('INSERT INTO chat_messages(id,conversation_id,sender_session_id,body) VALUES($1,$2,$3,$4)', [message.id, found[0], id, body]); io.to(`room:${found[0]}`).emit('chat:message', message); }
    catch (e) { console.error('message persistence:', e); socket.emit('chat:error', { message: 'Message non envoyé. Réessaie.' }); }
  });
  socket.on('chat:typing', () => { const found = activeConversationFor(id); if (!found) return; const partner = found[1].participants.find(p => p !== id); const target = onlineSockets.get(partner); if (target) io.to(target).emit('chat:typing'); });
  socket.on('chat:next', async () => {
    if (!allowSocketAction(`match:${id}`, 6, 20_000)) {
      socket.emit('chat:error', { message: 'Patiente quelques secondes avant de changer encore.' });
      return;
    }
    try { await endConversation(id, 'next'); await findMatch(id); } catch (e) { console.error(e); }
  });
  socket.on('chat:leave', async () => { try { await endConversation(id, 'left'); removeFromQueue(id); } catch (e) { console.error(e); } });
  socket.on('chat:report', async payload => {
    if (!allowSocketAction(`report:${id}`, 5, 60_000)) return;
    const found = activeConversationFor(id); if (!found) return;
    try { await query('INSERT INTO reports(id,conversation_id,reporter_session_id,reason) VALUES($1,$2,$3,$4)', [crypto.randomUUID(), found[0], id, cleanText(payload?.reason || 'Autre', 120) || 'Autre']); socket.emit('chat:reported', { ok: true }); }
    catch (e) { console.error(e); socket.emit('chat:error', { message: 'Le signalement n’a pas pu être enregistré.' }); }
  });
  socket.on('chat:block', async () => {
    const found = activeConversationFor(id); if (!found) return;
    const partnerId = found[1].participants.find(p => p !== id);
    if (!partnerId) return;
    try {
      await query('INSERT INTO session_blocks(blocker_session_id, blocked_session_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, partnerId]);
      await logEvent('session_blocked', id, { conversationId: found[0] });
      await endConversation(id, 'ended', 'blocked');
    } catch (e) { console.error(e); socket.emit('chat:error', { message: 'Impossible de bloquer cet interlocuteur.' }); }
  });
  socket.on('contacts:request', () => {
    const found = activeConversationFor(id); if (!found) return;
    socket.emit('contacts:payment-required', {
      amount: price,
      currency: 'XOF',
      paymentsEnabled,
      providers: getProvidersStatus()
    });
  });
  socket.on('contacts:respond', async payload => {
    const shareRequestId = String(payload?.shareRequestId || '');
    const accept = Boolean(payload?.accept);
    const contact = String(payload?.contact || '').trim();
    if (!shareRequestId) return;
    try {
      const r = await query('SELECT * FROM contact_share_requests WHERE id=$1', [shareRequestId]);
      if (!r.rowCount) return;
      const reqRow = r.rows[0];
      if (![reqRow.requester_session_id, reqRow.recipient_session_id].includes(id)) return;
      if (reqRow.status !== 'pending_consent') {
        socket.emit('chat:error', { message: 'Cette demande ne peut plus être modifiée.' });
        return;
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
            const pay = await client.query(
              "SELECT id, amount, payer_session_id, status, refund_status FROM payments WHERE id=$1",
              [reqRow.payment_id]
            );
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
          if (declined.rowCount) await emitShareRequestUpdate(declined.rows[0]);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
        return;
      }

      if (contact.length < 3 || contact.length > 160) {
        socket.emit('chat:error', { message: 'Saisis une coordonnée valide (3 à 160 caractères).' });
        return;
      }

      const isRequester = reqRow.requester_session_id === id;
      const updated = await query(
        isRequester
          ? `UPDATE contact_share_requests
             SET requester_consent=TRUE, requester_contact=$2,
                 status=CASE WHEN recipient_consent THEN 'accepted' ELSE 'pending_consent' END,
                 completed_at=CASE WHEN recipient_consent THEN NOW() ELSE completed_at END,
                 updated_at=NOW()
             WHERE id=$1 AND status='pending_consent' RETURNING *`
          : `UPDATE contact_share_requests
             SET recipient_consent=TRUE, recipient_contact=$2,
                 status=CASE WHEN requester_consent THEN 'accepted' ELSE 'pending_consent' END,
                 completed_at=CASE WHEN requester_consent THEN NOW() ELSE completed_at END,
                 updated_at=NOW()
             WHERE id=$1 AND status='pending_consent' RETURNING *`,
        [shareRequestId, contact]
      );
      if (updated.rowCount) await emitShareRequestUpdate(updated.rows[0]);
    } catch (e) {
      console.error('contacts:respond error:', e);
      socket.emit('chat:error', { message: 'Impossible d’enregistrer ta réponse.' });
    }
  });
  socket.on('disconnect', async () => {
    if (onlineSockets.get(id) === socket.id) onlineSockets.delete(id);
    removeFromQueue(id);
    try { await query('UPDATE anonymous_sessions SET last_seen=NOW() WHERE id=$1', [id]); await endConversation(id, 'disconnected'); await logEvent('session_disconnected', id); } catch (e) { console.error(e); }
    broadcastStats();
  });
});

async function purgeExpiredData() {
  try {
    await query(
      `DELETE FROM analytics_events WHERE created_at < NOW() - make_interval(days => $1)`,
      [DATA_RETENTION_DAYS]
    );
    await query(
      `DELETE FROM conversations c
       WHERE c.status <> 'active'
         AND COALESCE(c.ended_at, c.started_at) < NOW() - make_interval(days => $1)
         AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.conversation_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.conversation_id = c.id)`,
      [DATA_RETENTION_DAYS]
    );
    await query(
      `DELETE FROM anonymous_sessions s
       WHERE s.banned = FALSE
         AND s.last_seen < NOW() - make_interval(days => $1)
         AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.participant_one = s.id OR c.participant_two = s.id)
         AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.payer_session_id = s.id)
         AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.reporter_session_id = s.id)`,
      [DATA_RETENTION_DAYS]
    );
  } catch (e) {
    console.error('data retention purge:', e);
  }
}

async function start() {
  await migrate();
  await purgeExpiredData();
  setInterval(purgeExpiredData, 6 * 60 * 60 * 1000).unref();
  server.listen(PORT, () => console.log(`Jokkoo API listening on ${PORT}`));
}
start().catch(error => { console.error('Jokkoo startup failed:', error); process.exit(1); });
