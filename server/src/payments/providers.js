import crypto from 'crypto';

/**
 * Module isolé pour les prestataires de paiement (Wave et Orange Money).
 * Aucune simulation n'est effectuée : si les variables d'environnement requises
 * sont absentes, le prestataire est signalé comme non configuré.
 */

export class ProviderNotConfiguredError extends Error {
  constructor(provider) {
    super(`Le prestataire ${provider} n'est pas configuré sur le serveur.`);
    this.name = 'ProviderNotConfiguredError';
    this.code = 'PROVIDER_NOT_CONFIGURED';
  }
}

export function getProvidersStatus() {
  return {
    wave: Boolean(process.env.WAVE_API_KEY && process.env.WAVE_WEBHOOK_SECRET),
    orange_money: Boolean(
      process.env.ORANGE_MONEY_CLIENT_ID &&
      process.env.ORANGE_MONEY_CLIENT_SECRET &&
      process.env.ORANGE_MONEY_MERCHANT_KEY &&
      process.env.ORANGE_MONEY_WEBHOOK_SECRET
    )
  };
}

export async function initiateProviderPayment({ provider, amount, currency, paymentId, shareRequestId, description }) {
  const status = getProvidersStatus();
  const publicUrl = (process.env.APP_PUBLIC_URL || process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',')[0].trim();

  if (provider === 'wave') {
    if (!status.wave) throw new ProviderNotConfiguredError('Wave');
    const apiUrl = (process.env.WAVE_API_URL || 'https://api.wave.com/v1').replace(/\/$/, '');
    const res = await fetch(`${apiUrl}/checkout/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.WAVE_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: String(amount),
        currency,
        client_reference: paymentId,
        success_url: `${publicUrl}/?payment=success&ref=${paymentId}`,
        error_url: `${publicUrl}/?payment=error&ref=${paymentId}`,
        restrict_payer_mobile: undefined
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.wave_launch_url) {
      throw new Error(data.message || 'Impossible d’initier le paiement Wave.');
    }
    return {
      providerReference: data.id || paymentId,
      checkoutUrl: data.wave_launch_url,
      raw: { id: data.id, shareRequestId, description }
    };
  }

  if (provider === 'orange_money') {
    if (!status.orange_money) throw new ProviderNotConfiguredError('Orange Money');
    const apiUrl = (process.env.ORANGE_MONEY_API_URL || 'https://api.orange.com/orange-money-webpay/sn/v1').replace(/\/$/, '');
    const tokenRes = await fetch(process.env.ORANGE_MONEY_TOKEN_URL || 'https://api.orange.com/oauth/v3/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${process.env.ORANGE_MONEY_CLIENT_ID}:${process.env.ORANGE_MONEY_CLIENT_SECRET}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    });
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error('Authentification Orange Money impossible.');
    }
    const orderRes = await fetch(`${apiUrl}/webpayment`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        merchant_key: process.env.ORANGE_MONEY_MERCHANT_KEY,
        currency,
        order_id: paymentId,
        amount,
        return_url: `${publicUrl}/?payment=success&ref=${paymentId}`,
        cancel_url: `${publicUrl}/?payment=cancelled&ref=${paymentId}`,
        notif_url: `${process.env.SERVER_PUBLIC_URL || ''}/api/payments/webhook/orange_money`,
        lang: 'fr',
        reference: shareRequestId
      })
    });
    const orderData = await orderRes.json().catch(() => ({}));
    if (!orderRes.ok || !orderData.payment_url) {
      throw new Error(orderData.message || 'Impossible d’initier le paiement Orange Money.');
    }
    return {
      providerReference: orderData.pay_token || paymentId,
      checkoutUrl: orderData.payment_url,
      raw: { notif_token: orderData.notif_token }
    };
  }

  throw new Error('Moyen de paiement non supporté.');
}

function safeEqualHex(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Vérifie la signature HMAC-SHA256 d'un webhook entrant et normalise l'événement.
 */
export function verifyWebhookSignature({ provider, rawBody, headers }) {
  const secret = provider === 'wave'
    ? process.env.WAVE_WEBHOOK_SECRET
    : provider === 'orange_money'
      ? process.env.ORANGE_MONEY_WEBHOOK_SECRET
      : null;

  if (!secret) {
    throw new ProviderNotConfiguredError(provider);
  }

  const signatureHeader =
    headers['wave-signature'] ||
    headers['x-wave-signature'] ||
    headers['x-orange-signature'] ||
    headers['x-webhook-signature'] ||
    '';

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  // Wave peut envoyer "t=...,v1=..." ou un hex direct ; on gère les deux formats proprement.
  const provided = String(signatureHeader).includes('v1=')
    ? String(signatureHeader).split(',').find(p => p.trim().startsWith('v1='))?.split('=')[1]?.trim()
    : String(signatureHeader).trim();

  if (!safeEqualHex(expected, provided)) {
    const err = new Error('Signature webhook invalide.');
    err.statusCode = 401;
    throw err;
  }

  const payload = JSON.parse(rawBody.toString('utf8'));

  if (provider === 'wave') {
    const obj = payload?.data || payload;
    const rawStatus = String(obj?.payment_status || obj?.status || payload?.type || '').toLowerCase();
    const confirmed = ['succeeded', 'complete', 'completed', 'checkout.session.completed'].includes(rawStatus);
    const failed = ['failed', 'cancelled', 'expired', 'checkout.session.payment_failed'].includes(rawStatus);
    return {
      providerReference: obj?.id || obj?.client_reference,
      clientReference: obj?.client_reference,
      status: confirmed ? 'confirmed' : failed ? 'failed' : 'pending',
      eventId: payload?.id || obj?.id
    };
  }

  if (provider === 'orange_money') {
    const rawStatus = String(payload?.status || '').toUpperCase();
    const confirmed = rawStatus === 'SUCCESS' || rawStatus === 'CONFIRMED';
    const failed = rawStatus === 'FAILED' || rawStatus === 'CANCELLED' || rawStatus === 'EXPIRED';
    return {
      providerReference: payload?.pay_token || payload?.order_id,
      clientReference: payload?.order_id,
      status: confirmed ? 'confirmed' : failed ? 'failed' : 'pending',
      eventId: payload?.txnid || payload?.order_id
    };
  }

  throw new Error('Prestataire inconnu.');
}
