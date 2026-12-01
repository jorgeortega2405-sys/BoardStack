import { appPool, centralPool } from '../config/database.config.js';
import { calculatePeriodEnd, getPriceAmount, PRO_PLAN } from '../config/subscription-plans.config.js';
import { config } from '../config/env.config.js';
import { ensureUserAppProfile, invalidateUserCache } from './user.service.js';
import { getRedisClient } from '../config/redis.config.js';
import { logger } from '../utils/logger.js';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { sendSubscriptionPaymentFailedEmail } from './mail.service.js';
import Stripe from 'stripe';

const stripe = new Stripe(config.stripe.secretKey || '', {
  apiVersion: '2025-02-24.acacia' as any,
});

interface SubscriptionInfo {
  billing_period?: string;
  billing_type?: string;
  is_active: boolean;
  period_end?: string | null;
  status: string;
  tier: string;
}

interface CreatePaymentIntentParams {
  billingPeriod: '1_month' | '6_months' | '12_months' | 'monthly' | 'yearly';
  billingType: 'one_time' | 'recurring';
  planId: 'pro';
}

interface InvoiceData {
  amount: string;
  billingPeriod?: string | null;
  billingType?: string | null;
  canvasName?: string | null;
  createdAt: string;
  currency: string;
  customerEmail: string;
  customerName: string;
  id: number | string;
  invoiceNumber: string;
  pixelCount?: number | null;
  placementTitle?: string | null;
  planId: string;
  receiptUrl: string | null;
  reference: string;
  status: string;
}

interface PaymentIntentResult {
  amount: number;
  billingPeriod: string;
  billingType: string;
  clientSecret: string;
  currency: string;
  paymentIntentId: string;
  planId: string;
  publishableKey: string;
}

async function getUserSubscriptionInfo(userId: number): Promise<SubscriptionInfo> {
  const [rows] = await appPool.query<RowDataPacket[]>(
    'SELECT subscription_tier, subscription_status, subscription_period_end FROM user_app_profiles WHERE user_id = ? LIMIT 1',
    [userId]
  );

  if (!rows || rows.length === 0) {
    return { is_active: false, status: 'inactive', tier: 'free' };
  }

  const profile = rows[0];
  const tier = profile.subscription_tier || 'free';
  const status = profile.subscription_status || 'inactive';
  const periodEnd = profile.subscription_period_end || null;

  const isActive = tier === 'pro' && status === 'active' && (!periodEnd || new Date(periodEnd).getTime() > Date.now());

  return {
    is_active: isActive,
    period_end: periodEnd,
    status: isActive ? 'active' : 'inactive',
    tier: isActive ? 'pro' : 'free',
  };
}

async function getOrCreateStripeCustomer(userId: number, email: string): Promise<string> {
  const [rows] = await appPool.query<RowDataPacket[]>(
    'SELECT stripe_customer_id FROM user_app_profiles WHERE user_id = ? LIMIT 1',
    [userId]
  );

  const existingId = rows[0]?.stripe_customer_id;
  if (existingId) {
    try {
      const customer = await stripe.customers.retrieve(existingId);
      if (!customer.deleted) {
        return customer.id;
      }
    } catch {}
  }

  const customer = await stripe.customers.create({
    email: email.toLowerCase().trim(),
    metadata: {
      userId: String(userId),
    },
  });

  if (rows.length === 0) {
    await ensureUserAppProfile(userId);
  }
  await appPool.query(
    'UPDATE user_app_profiles SET stripe_customer_id = ? WHERE user_id = ?',
    [customer.id, userId]
  );

  return customer.id;
}

async function createSubscriptionPaymentIntent(
  userId: number,
  email: string,
  params: CreatePaymentIntentParams
): Promise<PaymentIntentResult> {
  const [userRows] = await centralPool.query<RowDataPacket[]>(
    'SELECT id, email FROM users WHERE id = ?',
    [userId]
  );
  if (!userRows || userRows.length === 0) {
    throw new Error('User not found.');
  }

  const validPeriods = params.billingType === 'recurring'
    ? ['monthly', 'yearly']
    : ['1_month', '6_months', '12_months'];
  if (!validPeriods.includes(params.billingPeriod)) {
    throw new Error('Invalid billing period for selected billing type.');
  }

  const customerId = await getOrCreateStripeCustomer(userId, email);
  const amount = getPriceAmount(params.billingType, params.billingPeriod);
  const amountInCents = Math.round(amount * 100);

  const paymentIntent = await stripe.paymentIntents.create({
    amount: amountInCents,
    automatic_payment_methods: { enabled: true },
    currency: 'usd',
    customer: customerId,
    description: `BoardStack Pro - ${params.billingType === 'recurring' ? 'Subscription ' + params.billingPeriod : 'One-time payment ' + params.billingPeriod}`,
    metadata: {
      billingPeriod: params.billingPeriod,
      billingType: params.billingType,
      planId: params.planId,
      type: 'subscription',
      userId: String(userId),
    },
  });

  if (!paymentIntent.client_secret) {
    throw new Error('Unable to initialize payment intent.');
  }

  const now = new Date();
  const periodEnd = calculatePeriodEnd(now, params.billingType, params.billingPeriod);

  await appPool.query(
    `INSERT INTO subscriptions (user_id, plan_id, billing_type, billing_period, amount, currency, status, stripe_customer_id, stripe_payment_intent_id, current_period_start, current_period_end)
     VALUES (?, ?, ?, ?, ?, 'USD', 'pending', ?, ?, ?, ?)`,
    [
      userId,
      params.planId,
      params.billingType,
      params.billingPeriod,
      amount,
      customerId,
      paymentIntent.id,
      now,
      periodEnd,
    ]
  );

  return {
    amount,
    billingPeriod: params.billingPeriod,
    billingType: params.billingType,
    clientSecret: paymentIntent.client_secret,
    currency: 'USD',
    paymentIntentId: paymentIntent.id,
    planId: params.planId,
    publishableKey: config.stripe.publishableKey,
  };
}

async function confirmSubscriptionPayment(
  userId: number,
  paymentIntentId: string,
  verifiedIntent?: Stripe.PaymentIntent
): Promise<{ ok: boolean; periodEnd: Date; status: string; tier: string }> {
  const intent = verifiedIntent || await stripe.paymentIntents.retrieve(paymentIntentId);

  if (!intent.metadata?.userId || intent.metadata.userId !== String(userId)) {
    throw new Error('Payment intent does not belong to this user.');
  }

  if (
    intent.metadata?.type === 'canvas_placement' ||
    (intent.metadata?.type && intent.metadata.type !== 'subscription') ||
    intent.metadata?.planId !== 'pro'
  ) {
    throw new Error('Payment intent metadata mismatch.');
  }

  if (String(intent.currency || '').toLowerCase() !== 'usd') {
    throw new Error('Unsupported payment currency.');
  }

  if (intent.status !== 'succeeded') {
    throw new Error(`Payment has not yet succeeded (Current status: ${intent.status}).`);
  }

  await ensureUserAppProfile(userId);

  const conn = await appPool.getConnection();
  let rollbackHandled = false;
  try {
    await conn.beginTransaction();

    const [subRows] = await conn.query<RowDataPacket[]>(
      `SELECT id, plan_id, billing_type, billing_period, amount, status, current_period_end
       FROM subscriptions
       WHERE stripe_payment_intent_id = ? AND user_id = ?
       LIMIT 1
       FOR UPDATE`,
      [paymentIntentId, userId]
    );

    if (!subRows || subRows.length === 0) {
      await conn.rollback();
      rollbackHandled = true;
      throw new Error('Subscription payment record not found.');
    }

    const subRow = subRows[0];
    if (subRow.status === 'refunded') {
      await conn.rollback();
      rollbackHandled = true;
      throw new Error('Payment has been refunded.');
    }

    const expectedCents = Math.round(Number(subRow.amount || 0) * 100);
    if (!Number.isFinite(expectedCents) || expectedCents <= 0 || Number(intent.amount || 0) < expectedCents) {
      await conn.rollback();
      rollbackHandled = true;
      throw new Error('Payment amount mismatch.');
    }

    const billingType = subRow.billing_type === 'one_time' ? 'one_time' : 'recurring';
    const billingPeriod = String(subRow.billing_period || 'monthly') as any;
    const planId = subRow.plan_id === 'pro' ? 'pro' : 'pro';

    const [existingPurchases] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM purchases WHERE stripe_payment_intent_id = ? LIMIT 1 FOR UPDATE',
      [paymentIntentId]
    );

    if ((existingPurchases && existingPurchases.length > 0) || subRow.status === 'active') {
      const existingEnd = subRow.current_period_end ? new Date(subRow.current_period_end) : calculatePeriodEnd(new Date(), billingType, billingPeriod);
      await conn.commit();
      await invalidateUserCache(userId);
      return {
        ok: true,
        periodEnd: existingEnd,
        status: 'active',
        tier: planId,
      };
    }

    const now = new Date();
    const periodEnd = calculatePeriodEnd(now, billingType, billingPeriod);

    await conn.query(
      `UPDATE user_app_profiles
       SET subscription_tier = ?, subscription_status = 'active', subscription_period_end = ?
       WHERE user_id = ?`,
      [planId, periodEnd, userId]
    );

    await conn.query(
      `UPDATE subscriptions
       SET status = 'active', current_period_start = ?, current_period_end = ?
       WHERE id = ? AND user_id = ?`,
      [now, periodEnd, Number(subRow.id), userId]
    );

    const amountTotal = Number(subRow.amount || 0);
    await conn.query(
      `INSERT INTO purchases (user_id, plan_id, billing_type, billing_period, amount_total, currency, status, stripe_payment_intent_id, stripe_customer_id, created_at)
       VALUES (?, ?, ?, ?, ?, 'USD', 'completed', ?, ?, ?)
       ON DUPLICATE KEY UPDATE status = 'completed'`,
      [userId, planId, billingType, billingPeriod, amountTotal, paymentIntentId, intent.customer ? String(intent.customer) : null, now]
    );

    await conn.commit();
    await invalidateUserCache(userId);

    return {
      ok: true,
      periodEnd,
      status: 'active',
      tier: planId,
    };
  } catch (err) {
    if (!rollbackHandled) {
      try {
        await conn.rollback();
      } catch {}
    }
    throw err;
  } finally {
    conn.release();
  }
}

async function getBillingDetails(userId: number): Promise<any> {
  const [[profileRows], [subRows]] = await Promise.all([
    appPool.query<RowDataPacket[]>(
      `SELECT subscription_tier, subscription_status, subscription_period_end,
              stripe_customer_id, stripe_subscription_id, cancel_at_period_end
       FROM user_app_profiles WHERE user_id = ? LIMIT 1`,
      [userId]
    ),
    appPool.query<RowDataPacket[]>(
      `SELECT amount, billing_period, billing_type, cancel_at_period_end,
              currency, current_period_end
       FROM subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
      [userId]
    ),
  ]);

  if (!profileRows || profileRows.length === 0) {
    return {
      amount: 0,
      billing_period: null,
      billing_type: null,
      cancel_at_period_end: false,
      current_period_end: null,
      hasSubscription: false,
      is_one_time: false,
      ok: true,
      status: 'inactive',
      success: true,
      tier: 'free',
    };
  }

  const profile = profileRows[0];
  const latestSub = subRows[0] || null;

  const isPro = profile.subscription_tier === 'pro';
  const resolvedPeriodEnd = profile.subscription_period_end || latestSub?.current_period_end || null;
  const isNotExpired = !resolvedPeriodEnd || new Date(resolvedPeriodEnd).getTime() > Date.now();
  const isActive = isPro && (profile.subscription_status === 'active' || profile.subscription_status === 'trialing') && isNotExpired;

  const billingType = latestSub?.billing_type || (profile.stripe_subscription_id ? 'recurring' : 'one_time');
  const billingPeriod = latestSub?.billing_period || 'monthly';
  const isOneTime = billingType === 'one_time';
  const cancelAtPeriodEnd = Boolean(profile.cancel_at_period_end || latestSub?.cancel_at_period_end);

  return {
    amount: latestSub ? Number(latestSub.amount) : (isActive ? 9.99 : 0),
    billing_period: billingPeriod,
    billing_type: billingType,
    cancel_at_period_end: cancelAtPeriodEnd,
    current_period_end: resolvedPeriodEnd,
    currency: latestSub?.currency || 'USD',
    hasSubscription: isActive,
    is_one_time: isOneTime,
    ok: true,
    status: isActive ? 'active' : 'inactive',
    stripe_subscription_id: profile.stripe_subscription_id || null,
    success: true,
    tier: isActive ? 'pro' : 'free',
  };
}

async function updateSubscriptionRenewal(
  userId: number,
  cancelAtPeriodEnd: boolean
): Promise<{ cancel_at_period_end: boolean; current_period_end: string | null; success: boolean }> {
  const [profileRows] = await appPool.query<RowDataPacket[]>(
    'SELECT stripe_subscription_id, subscription_period_end FROM user_app_profiles WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (profileRows.length === 0) {
    await ensureUserAppProfile(userId);
  }
  const profile = profileRows[0];

  const conn = await appPool.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query(
      'UPDATE user_app_profiles SET cancel_at_period_end = ? WHERE user_id = ?',
      [cancelAtPeriodEnd ? 1 : 0, userId]
    );

    await conn.query(
      'UPDATE subscriptions SET cancel_at_period_end = ? WHERE user_id = ? AND status = "active"',
      [cancelAtPeriodEnd ? 1 : 0, userId]
    );

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  await invalidateUserCache(userId);

  if (profile?.stripe_subscription_id) {
    try {
      await stripe.subscriptions.update(profile.stripe_subscription_id, {
        cancel_at_period_end: cancelAtPeriodEnd,
      });
    } catch (err) {
      logger.system.warn('[Subscription] Stripe update warning:', err);
    }
  }

  return {
    cancel_at_period_end: cancelAtPeriodEnd,
    current_period_end: profile?.subscription_period_end || null,
    success: true,
  };
}

async function getUserPurchases(userId: number): Promise<any[]> {
  const [purchaseRows] = await appPool.query<RowDataPacket[]>(
    `SELECT p.id, p.plan_id, p.billing_type, p.billing_period, p.amount_total,
            p.currency, p.status, p.stripe_payment_intent_id, p.stripe_session_id,
            p.stripe_subscription_id, p.created_at,
            cp.title AS placement_title, cp.pixel_count, c.name AS canvas_name
     FROM purchases p
     LEFT JOIN canvas_placements cp ON cp.stripe_payment_intent_id = p.stripe_payment_intent_id
     LEFT JOIN canvases c ON c.id = cp.canvas_id
     WHERE p.user_id = ?
     ORDER BY p.created_at DESC
     LIMIT 100`,
    [userId]
  );

  if (purchaseRows.length > 0) {
    return purchaseRows;
  }

  const [subRows] = await appPool.query<RowDataPacket[]>(
    `SELECT id, plan_id, billing_type, billing_period, amount AS amount_total,
            currency, status, stripe_payment_intent_id, stripe_subscription_id,
            created_at
     FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 100`,
    [userId]
  );

  return subRows;
}

async function getPurchaseInvoice(userId: number, purchaseId: number | string): Promise<InvoiceData | null> {
  const [purchaseRows] = await appPool.query<RowDataPacket[]>(
    `SELECT p.*, cp.title AS placement_title, cp.pixel_count, c.name AS canvas_name
     FROM purchases p
     LEFT JOIN canvas_placements cp ON cp.stripe_payment_intent_id = p.stripe_payment_intent_id
     LEFT JOIN canvases c ON c.id = cp.canvas_id
     WHERE p.id = ? AND p.user_id = ?
     LIMIT 1`,
    [purchaseId, userId]
  );

  let record = purchaseRows[0] || null;

  if (!record) {
    const [subRows] = await appPool.query<RowDataPacket[]>(
      `SELECT id, plan_id, billing_type, billing_period, amount AS amount_total,
              currency, status, stripe_payment_intent_id, stripe_subscription_id,
              created_at
       FROM subscriptions WHERE id = ? AND user_id = ? LIMIT 1`,
      [purchaseId, userId]
    );
    record = subRows[0] || null;
  }

  if (!record) {
    return null;
  }

  const [userRows] = await centralPool.query<RowDataPacket[]>(
    'SELECT username, email FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  const user = userRows[0] || {};

  let receiptUrl: string | null = null;
  const paymentIntentId = record.stripe_payment_intent_id;
  if (paymentIntentId && config.stripe.secretKey && !config.stripe.secretKey.includes('placeholder')) {
    const receiptCacheKey = `stripe:receipt:${paymentIntentId}`;
    let foundInCache = false;
    try {
      const redis = getRedisClient();
      const cachedUrl = await redis.get(receiptCacheKey);
      if (cachedUrl) {
        receiptUrl = cachedUrl;
        foundInCache = true;
      }
    } catch {}

    if (!foundInCache) {
      try {
        const intent = await stripe.paymentIntents.retrieve(paymentIntentId, {
          expand: ['latest_charge'],
        });
        if (intent.latest_charge && typeof intent.latest_charge !== 'string') {
          receiptUrl = (intent.latest_charge as any).receipt_url || null;
          if (receiptUrl) {
            try {
              const redis = getRedisClient();
              await redis.set(receiptCacheKey, receiptUrl, 'EX', 86400);
            } catch {}
          }
        }
      } catch (stripeErr) {
        logger.app.warn('[Subscription] Could not retrieve Stripe receipt URL:', stripeErr);
      }
    }
  }

  const createdDate = record.created_at ? new Date(record.created_at) : new Date();
  const year = createdDate.getFullYear();
  const paddedId = String(record.id).padStart(6, '0');

  return {
    amount: Number(record.amount_total || record.amount || 0).toFixed(2),
    billingPeriod: record.billing_period || null,
    billingType: record.billing_type || null,
    canvasName: record.canvas_name ? String(record.canvas_name) : null,
    createdAt: createdDate.toISOString(),
    currency: (record.currency || 'USD').toUpperCase(),
    customerEmail: user.email || '',
    customerName: user.username || 'Customer',
    id: record.id,
    invoiceNumber: `INV-${year}-${paddedId}`,
    pixelCount: record.pixel_count ? Number(record.pixel_count) : null,
    placementTitle: record.placement_title ? String(record.placement_title) : null,
    planId: record.plan_id || 'pro',
    receiptUrl,
    reference: record.stripe_payment_intent_id || record.stripe_subscription_id || `#${record.id}`,
    status: record.status || 'completed',
  };
}

async function findSubscriptionUserIdByPaymentIntent(paymentIntentId: string): Promise<number | null> {
  const [rows] = await appPool.query<RowDataPacket[]>(
    'SELECT user_id FROM subscriptions WHERE stripe_payment_intent_id = ? LIMIT 1',
    [paymentIntentId]
  );

  if (!rows || rows.length === 0) {
    return null;
  }

  return Number(rows[0].user_id) || null;
}

async function handleSubscriptionFailedOrCancelledByPaymentIntent(
  paymentIntentId: string,
  nextStatus: 'cancelled' | 'failed'
): Promise<boolean> {
  const [result] = await appPool.query<ResultSetHeader>(
    'UPDATE subscriptions SET status = ? WHERE stripe_payment_intent_id = ? AND status = ?',
    [nextStatus, paymentIntentId, 'pending']
  );

  return Number(result.affectedRows || 0) > 0;
}

async function handleSubscriptionRefundByPaymentIntent(
  paymentIntentId: string,
  isFullRefund: boolean
): Promise<boolean> {
  const conn = await appPool.getConnection();
  let rollbackHandled = false;
  let downgradedUserId: number | null = null;
  let updatedAny = false;

  try {
    await conn.beginTransaction();

    const [purchaseRes] = await conn.query<ResultSetHeader>(
      'UPDATE purchases SET status = ? WHERE stripe_payment_intent_id = ?',
      [isFullRefund ? 'refunded' : 'partially_refunded', paymentIntentId]
    );
    if (Number(purchaseRes.affectedRows || 0) > 0) {
      updatedAny = true;
    }

    const [subRows] = await conn.query<RowDataPacket[]>(
      'SELECT id, user_id, status FROM subscriptions WHERE stripe_payment_intent_id = ? LIMIT 1 FOR UPDATE',
      [paymentIntentId]
    );

    if (subRows.length > 0) {
      updatedAny = true;
      const sub = subRows[0];
      const subId = Number(sub.id);
      const userId = Number(sub.user_id);

      if (isFullRefund) {
        if (sub.status !== 'refunded') {
          await conn.query('UPDATE subscriptions SET status = ? WHERE id = ?', ['refunded', subId]);
        }

        const [otherActive] = await conn.query<RowDataPacket[]>(
          'SELECT id FROM subscriptions WHERE user_id = ? AND status = ? AND current_period_end > NOW() AND id != ? LIMIT 1',
          [userId, 'active', subId]
        );

        if (otherActive.length === 0) {
          await conn.query(
            `UPDATE user_app_profiles
             SET subscription_tier = 'free', subscription_status = 'inactive', subscription_period_end = NULL, cancel_at_period_end = FALSE
             WHERE user_id = ?`,
            [userId]
          );
          downgradedUserId = userId;
        }
      }
    }

    await conn.commit();

    if (downgradedUserId !== null) {
      await invalidateUserCache(downgradedUserId);
    }

    return updatedAny;
  } catch (err) {
    if (!rollbackHandled) {
      try {
        await conn.rollback();
      } catch {}
    }
    throw err;
  } finally {
    conn.release();
  }
}

async function handleStripeSubscriptionStatusSync(stripeSub: Stripe.Subscription): Promise<boolean> {
  const subscriptionId = stripeSub.id;
  if (!subscriptionId) {
    return false;
  }

  let userId: number | null = null;
  const [profileRows] = await appPool.query<RowDataPacket[]>(
    'SELECT user_id FROM user_app_profiles WHERE stripe_subscription_id = ? LIMIT 1',
    [subscriptionId]
  );
  if (profileRows.length > 0) {
    userId = Number(profileRows[0].user_id) || null;
  }

  if (userId === null) {
    const [subRows] = await appPool.query<RowDataPacket[]>(
      'SELECT user_id FROM subscriptions WHERE stripe_subscription_id = ? LIMIT 1',
      [subscriptionId]
    );
    if (subRows.length > 0) {
      userId = Number(subRows[0].user_id) || null;
    }
  }

  if (userId === null && stripeSub.metadata?.userId) {
    const metaUserId = Number(stripeSub.metadata.userId);
    if (Number.isInteger(metaUserId) && metaUserId > 0) {
      userId = metaUserId;
    }
  }

  if (userId === null) {
    return false;
  }

  const rawStatus = stripeSub.status;
  let localStatus = 'inactive';
  let localTier = 'free';
  if (rawStatus === 'active' || rawStatus === 'trialing') {
    localStatus = 'active';
    localTier = 'pro';
  } else if (rawStatus === 'past_due') {
    localStatus = 'past_due';
    localTier = 'pro';
  }

  const cancelAtPeriodEnd = Boolean(stripeSub.cancel_at_period_end);
  const periodEndUnix = Number((stripeSub as any).current_period_end || stripeSub.items?.data?.[0]?.current_period_end || 0);
  const periodEndDate = periodEndUnix > 0 ? new Date(periodEndUnix * 1000) : null;

  await appPool.query(
    `UPDATE subscriptions
     SET status = ?, cancel_at_period_end = ?, current_period_end = COALESCE(?, current_period_end)
     WHERE stripe_subscription_id = ? AND user_id = ?`,
    [localStatus, cancelAtPeriodEnd ? 1 : 0, periodEndDate, subscriptionId, userId]
  );

  await appPool.query(
    `UPDATE user_app_profiles
     SET subscription_tier = ?, subscription_status = ?, cancel_at_period_end = ?, subscription_period_end = CASE WHEN ? = 'inactive' THEN NULL ELSE COALESCE(?, subscription_period_end) END
     WHERE user_id = ?`,
    [localTier, localStatus, cancelAtPeriodEnd ? 1 : 0, localStatus, periodEndDate, userId]
  );

  await invalidateUserCache(userId);
  return true;
}

async function resolveUserIdForBillingRefs(params: {
  customerId?: string;
  subscriptionId?: string;
}): Promise<number | null> {
  if (params.subscriptionId) {
    const [profileRows] = await appPool.query<RowDataPacket[]>(
      'SELECT user_id FROM user_app_profiles WHERE stripe_subscription_id = ? LIMIT 1',
      [params.subscriptionId]
    );
    if (profileRows.length > 0 && Number(profileRows[0].user_id) > 0) {
      return Number(profileRows[0].user_id);
    }

    const [subRows] = await appPool.query<RowDataPacket[]>(
      'SELECT user_id FROM subscriptions WHERE stripe_subscription_id = ? LIMIT 1',
      [params.subscriptionId]
    );
    if (subRows.length > 0 && Number(subRows[0].user_id) > 0) {
      return Number(subRows[0].user_id);
    }
  }

  if (params.customerId) {
    const [custRows] = await appPool.query<RowDataPacket[]>(
      'SELECT user_id FROM user_app_profiles WHERE stripe_customer_id = ? LIMIT 1',
      [params.customerId]
    );
    if (custRows.length > 0 && Number(custRows[0].user_id) > 0) {
      return Number(custRows[0].user_id);
    }
  }

  return null;
}

async function handleSubscriptionDisputeByPaymentIntent(
  paymentIntentId: string,
  outcome: 'lost' | 'opened' | 'won'
): Promise<boolean> {
  const conn = await appPool.getConnection();
  let rollbackHandled = false;
  let updatedAny = false;
  let cacheUserId: number | null = null;

  try {
    await conn.beginTransaction();

    if (outcome === 'opened' || outcome === 'lost') {
      const targetStatus = outcome === 'lost' ? 'disputed_lost' : 'disputed';
      const [purchaseRes] = await conn.query<ResultSetHeader>(
        'UPDATE purchases SET status = ? WHERE stripe_payment_intent_id = ?',
        [targetStatus, paymentIntentId]
      );
      if (Number(purchaseRes.affectedRows || 0) > 0) {
        updatedAny = true;
      }

      const [subRows] = await conn.query<RowDataPacket[]>(
        'SELECT id, user_id, status FROM subscriptions WHERE stripe_payment_intent_id = ? LIMIT 1 FOR UPDATE',
        [paymentIntentId]
      );

      if (subRows.length > 0) {
        updatedAny = true;
        const sub = subRows[0];
        const subId = Number(sub.id);
        const userId = Number(sub.user_id);

        if (sub.status !== targetStatus) {
          await conn.query('UPDATE subscriptions SET status = ? WHERE id = ?', [targetStatus, subId]);
        }

        const [otherActive] = await conn.query<RowDataPacket[]>(
          'SELECT id FROM subscriptions WHERE user_id = ? AND status = ? AND current_period_end > NOW() AND id != ? LIMIT 1',
          [userId, 'active', subId]
        );

        if (otherActive.length === 0) {
          await conn.query(
            `UPDATE user_app_profiles
             SET subscription_tier = 'free', subscription_status = 'inactive', subscription_period_end = NULL, cancel_at_period_end = FALSE
             WHERE user_id = ?`,
            [userId]
          );
          cacheUserId = userId;
        }
      }
    } else {
      const [purchaseRes] = await conn.query<ResultSetHeader>(
        'UPDATE purchases SET status = ? WHERE stripe_payment_intent_id = ? AND status = ?',
        ['completed', paymentIntentId, 'disputed']
      );
      if (Number(purchaseRes.affectedRows || 0) > 0) {
        updatedAny = true;
      }

      const [subRows] = await conn.query<RowDataPacket[]>(
        'SELECT id, user_id, status, current_period_end FROM subscriptions WHERE stripe_payment_intent_id = ? LIMIT 1 FOR UPDATE',
        [paymentIntentId]
      );

      if (subRows.length > 0 && subRows[0].status === 'disputed') {
        updatedAny = true;
        const sub = subRows[0];
        const subId = Number(sub.id);
        const userId = Number(sub.user_id);
        const periodEnd = sub.current_period_end ? new Date(String(sub.current_period_end)) : null;

        if (periodEnd && periodEnd.getTime() > Date.now()) {
          await conn.query('UPDATE subscriptions SET status = ? WHERE id = ?', ['active', subId]);
          await conn.query(
            `UPDATE user_app_profiles
             SET subscription_tier = 'pro', subscription_status = 'active', subscription_period_end = ?
             WHERE user_id = ?`,
            [periodEnd, userId]
          );
          cacheUserId = userId;
        }
      }
    }

    await conn.commit();

    if (cacheUserId !== null) {
      await invalidateUserCache(cacheUserId);
    }

    return updatedAny;
  } catch (err) {
    if (!rollbackHandled) {
      try {
        await conn.rollback();
      } catch {}
    }
    throw err;
  } finally {
    conn.release();
  }
}

async function handleStripeInvoicePaymentFailed(params: {
  customerId?: string;
  subscriptionId?: string;
}): Promise<boolean> {
  const userId = await resolveUserIdForBillingRefs(params);
  if (userId === null) {
    return false;
  }

  if (params.subscriptionId) {
    await appPool.query(
      'UPDATE subscriptions SET status = ? WHERE stripe_subscription_id = ? AND user_id = ?',
      ['past_due', params.subscriptionId, userId]
    );
  }

  await appPool.query(
    `UPDATE user_app_profiles
     SET subscription_status = 'past_due',
         subscription_tier = CASE
           WHEN subscription_period_end IS NOT NULL AND subscription_period_end <= NOW() THEN 'free'
           ELSE subscription_tier
         END
     WHERE user_id = ?`,
    [userId]
  );

  await invalidateUserCache(userId);

  try {
    const [userRows] = await centralPool.execute<RowDataPacket[]>(
      'SELECT email, username FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    if (userRows.length > 0 && userRows[0].email) {
      const baseUrl = (config.appUrl || '').replace(/\/+$/, '');
      await sendSubscriptionPaymentFailedEmail({
        billingUrl: baseUrl ? `${baseUrl}/settings/billing` : '',
        toEmail: String(userRows[0].email),
        username: String(userRows[0].username || 'Customer'),
      });
    }
  } catch (mailErr) {
    logger.system.warn('[Subscription] Failed to send payment failure notice email:', mailErr);
  }

  return true;
}

async function handleStripeInvoicePaid(params: {
  amountPaidCents?: number;
  currency?: string;
  customerId?: string;
  paymentIntentId?: string;
  periodEndUnix?: number;
  subscriptionId?: string;
}): Promise<boolean> {
  const userId = await resolveUserIdForBillingRefs(params);
  if (userId === null) {
    return false;
  }

  const periodEndDate = params.periodEndUnix && params.periodEndUnix > 0
    ? new Date(params.periodEndUnix * 1000)
    : null;

  if (params.subscriptionId) {
    await appPool.query(
      `UPDATE subscriptions
       SET status = 'active', current_period_end = COALESCE(?, current_period_end)
       WHERE stripe_subscription_id = ? AND user_id = ?`,
      [periodEndDate, params.subscriptionId, userId]
    );
  }

  await appPool.query(
    `UPDATE user_app_profiles
     SET subscription_tier = 'pro',
         subscription_status = 'active',
         subscription_period_end = COALESCE(?, subscription_period_end)
     WHERE user_id = ?`,
    [periodEndDate, userId]
  );

  if (params.paymentIntentId && params.amountPaidCents && params.amountPaidCents > 0) {
    const amountDollars = (params.amountPaidCents / 100).toFixed(2);
    const currency = (params.currency || 'USD').toUpperCase();
    await appPool.query(
      `INSERT IGNORE INTO purchases
       (user_id, plan_id, billing_type, billing_period, amount_total, currency, status, stripe_payment_intent_id, stripe_subscription_id)
       VALUES (?, 'pro', 'subscription', 'recurring', ?, ?, 'completed', ?, ?)`,
      [userId, amountDollars, currency, params.paymentIntentId, params.subscriptionId || null]
    );
  }

  await invalidateUserCache(userId);
  return true;
}

export {
  confirmSubscriptionPayment,
  createSubscriptionPaymentIntent,
  findSubscriptionUserIdByPaymentIntent,
  getBillingDetails,
  getOrCreateStripeCustomer,
  getPurchaseInvoice,
  getUserPurchases,
  getUserSubscriptionInfo,
  handleStripeInvoicePaid,
  handleStripeInvoicePaymentFailed,
  handleStripeSubscriptionStatusSync,
  handleSubscriptionDisputeByPaymentIntent,
  handleSubscriptionFailedOrCancelledByPaymentIntent,
  handleSubscriptionRefundByPaymentIntent,
  updateSubscriptionRenewal
};

export type {
  CreatePaymentIntentParams,
  InvoiceData,
  PaymentIntentResult,
  SubscriptionInfo
};
