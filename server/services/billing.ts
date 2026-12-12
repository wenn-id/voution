import { PLAN_QUOTAS, UNLIMITED_BRAND_LIMIT } from '../workspaceTemplate.js';
import { fetchWithTimeout } from '../security/authGuard.js';
import { hmacSha256Hex, randomToken, sha512Hex, timingSafeEqualStr } from '../security/crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import type {
  EdgeEnv,
  PaymentOrderRow,
  PlatformRepository,
  UserAccountRow,
  UserProfile
} from '../types.js';

export interface CreateCheckoutResult {
  order: PaymentOrderRow;
  activatedImmediately: boolean;
}

async function syncCouponRedemptionCount(
  repo: PlatformRepository,
  couponCode: string | null,
  knownCount?: number
): Promise<void> {
  if (!couponCode) return;
  const count =
    typeof knownCount === 'number' ? knownCount : await repo.countCouponRedemptions(couponCode);
  const meta = await repo.getGlobalMeta();
  const cpn = meta.coupons.find((c) => c.code === couponCode);
  if (cpn && cpn.redemptions !== count) {
    cpn.redemptions = count;
    await repo.saveGlobalMeta(meta);
  }
}

export async function createSubscriptionCheckout(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  user: UserAccountRow;
  targetPlan: UserProfile['plan'];
  provider: 'midtrans' | 'stripe';
  couponCode?: string;
  origin: string;
}): Promise<CreateCheckoutResult | { error: string }> {
  const spec = PLAN_QUOTAS[params.targetPlan];
  if (!spec || params.targetPlan === 'FREE' || !Object.hasOwn(PLAN_QUOTAS, params.targetPlan)) {
    return { error: 'Choose a paid subscription plan.' };
  }

  let discountPct = 0;
  let appliedCoupon: string | null = null;
  let couponMaxRedemptions = 0;
  const meta = await params.repo.getGlobalMeta();

  if (params.couponCode?.trim()) {
    const code = params.couponCode.trim().toUpperCase();
    const coupon = meta.coupons.find((c) => c.code === code && c.active);
    if (!coupon) {
      return { error: `Coupon code ${code} is invalid or inactive.` };
    }
    const targetPlanRequired = (coupon.planTarget || '').trim().toUpperCase();
    if (
      targetPlanRequired &&
      targetPlanRequired !== 'ALL' &&
      targetPlanRequired !== 'ANY' &&
      targetPlanRequired !== params.targetPlan.toUpperCase()
    ) {
      return {
        error: `Coupon code ${code} is only eligible for the ${targetPlanRequired} plan and cannot be applied to ${params.targetPlan}.`
      };
    }
    // The reservation transaction expires abandoned holds before checking capacity.
    discountPct = coupon.discountPct;
    appliedCoupon = coupon.code;
    couponMaxRedemptions = coupon.maxRedemptions;
  }

  const factor = Math.max(0, (100 - discountPct) / 100);
  const amountIdr = Math.round(spec.priceIdr * factor);
  const amountUsd = Number((spec.priceUsd * factor).toFixed(2));
  const nowIso = new Date().toISOString();
  const orderId = `BM-${params.user.userId}-${Date.now()}-${randomToken('', 4)}`;

  // Validate payment provider credentials before reserving limited coupons
  if (amountIdr > 0) {
    if (params.provider === 'midtrans' && !params.env?.MIDTRANS_SERVER_KEY) {
      return {
        error: 'IDR checkout is temporarily unavailable. Please try again later or contact support.'
      };
    }
    if (params.provider === 'stripe' && !params.env?.STRIPE_SECRET_KEY) {
      return {
        error: 'Card checkout is temporarily unavailable. Please try again later or contact support.'
      };
    }
  }

  if (appliedCoupon) {
    const reservation = await params.repo.reserveCouponRedemption({
      code: appliedCoupon,
      orderId,
      userId: params.user.userId,
      maxRedemptions: couponMaxRedemptions
    });
    if (!reservation.reserved) {
      return { error: `Coupon code ${appliedCoupon} has reached its redemption limit.` };
    }
    await syncCouponRedemptionCount(params.repo, appliedCoupon, reservation.count);
  }

  const releaseOnFailure = async () => {
    if (appliedCoupon) {
      await params.repo.releaseCouponRedemption(orderId);
      await syncCouponRedemptionCount(params.repo, appliedCoupon);
    }
  };

  if (amountIdr === 0) {
    const freeOrder: PaymentOrderRow = {
      orderId,
      userId: params.user.userId,
      plan: params.targetPlan,
      amountIdr: 0,
      amountUsd: 0,
      provider: 'coupon_100',
      providerRef: 'instant',
      checkoutUrl: null,
      status: 'PENDING',
      couponCode: appliedCoupon,
      createdAt: nowIso,
      paidAt: null
    };
    await params.repo.savePaymentOrder(freeOrder);
    const fulfilled = await fulfillPaidOrder(params.repo, freeOrder);
    if (!fulfilled.ok) {
      await releaseOnFailure();
      return { error: fulfilled.error || 'Unable to activate subscription.' };
    }
    const updatedOrder = (await params.repo.getPaymentOrder(orderId)) ?? {
      ...freeOrder,
      status: 'PAID' as const,
      paidAt: nowIso
    };
    return { order: updatedOrder, activatedImmediately: true };
  }

  const baseOrigin = params.origin.replace(/\/+$/, '');

  if (params.provider === 'midtrans') {
    const isProd = params.env?.MIDTRANS_IS_PRODUCTION === 'true';
    const snapEndpoint = isProd
      ? 'https://app.midtrans.com/snap/v1/transactions'
      : 'https://app.sandbox.midtrans.com/snap/v1/transactions';
    const authHeader = btoa(`${params.env!.MIDTRANS_SERVER_KEY}:`);

    try {
      const res = await fetchWithTimeout(snapEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          transaction_details: {
            order_id: orderId,
            gross_amount: amountIdr
          },
          item_details: [
            {
              id: params.targetPlan,
              price: amountIdr,
              quantity: 1,
              name: `Voution ${spec.label} Monthly`
            }
          ],
          customer_details: {
            first_name: params.user.name,
            email: params.user.email
          },
          callbacks: {
            finish: `${baseOrigin}/user-settings/plan?payment=finish&order_id=${orderId}`
          }
        })
      });

      const rawText = await res.text().catch(() => '');
      let data: { token?: string; redirect_url?: string; error_messages?: string[] } = {};
      if (rawText) {
        try {
          data = JSON.parse(rawText) as typeof data;
        } catch {
          data = {};
        }
      }

      if (!res.ok || !data.redirect_url) {
        await releaseOnFailure();
        return {
          error:
            data.error_messages?.join(', ') ||
            `Midtrans returned HTTP ${res.status}${!rawText.trim().startsWith('{') && rawText.trim() ? `: ${rawText.trim().slice(0, 120)}` : ''}`
        };
      }

      const order: PaymentOrderRow = {
        orderId,
        userId: params.user.userId,
        plan: params.targetPlan,
        amountIdr,
        amountUsd,
        provider: 'midtrans',
        providerRef: data.token || null,
        checkoutUrl: data.redirect_url,
        status: 'PENDING',
        couponCode: appliedCoupon,
        createdAt: nowIso,
        paidAt: null
      };
      await params.repo.savePaymentOrder(order);
      return { order, activatedImmediately: false };
    } catch (err) {
      await releaseOnFailure();
      return {
        error: err instanceof Error ? err.message : 'Unable to complete Midtrans checkout request.'
      };
    }
  }

  // Stripe Checkout (with durable Idempotency-Key so retries/uncertain responses remain deduplicated)
  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('client_reference_id', orderId);
  form.set('customer_email', params.user.email);
  form.set('success_url', `${baseOrigin}/user-settings/plan?payment=success&order_id=${orderId}`);
  form.set('cancel_url', `${baseOrigin}/user-settings/plan?payment=cancelled`);
  form.set('line_items[0][price_data][currency]', 'usd');
  form.set('line_items[0][price_data][unit_amount]', String(Math.round(amountUsd * 100)));
  form.set('line_items[0][price_data][product_data][name]', `Voution ${spec.label} Plan`);
  form.set('line_items[0][quantity]', '1');
  form.set('metadata[order_id]', orderId);

  try {
    const res = await fetchWithTimeout('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.env!.STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': orderId
      },
      body: form
    });

    const rawText = await res.text().catch(() => '');
    let data: { id?: string; url?: string; error?: { message?: string } } = {};
    if (rawText) {
      try {
        data = JSON.parse(rawText) as typeof data;
      } catch {
        data = {};
      }
    }

    if (!res.ok || !data.url) {
      await releaseOnFailure();
      return {
        error:
          data.error?.message ||
          `Stripe returned HTTP ${res.status}${!rawText.trim().startsWith('{') && rawText.trim() ? `: ${rawText.trim().slice(0, 120)}` : ''}`
      };
    }

    const order: PaymentOrderRow = {
      orderId,
      userId: params.user.userId,
      plan: params.targetPlan,
      amountIdr,
      amountUsd,
      provider: 'stripe',
      providerRef: data.id || null,
      checkoutUrl: data.url,
      status: 'PENDING',
      couponCode: appliedCoupon,
      createdAt: nowIso,
      paidAt: null
    };
    await params.repo.savePaymentOrder(order);
    return { order, activatedImmediately: false };
  } catch (err) {
    await releaseOnFailure();
    return {
      error: err instanceof Error ? err.message : 'Unable to complete Stripe checkout request.'
    };
  }
}

export async function activatePaidPlan(
  repo: PlatformRepository,
  userId: number,
  plan: UserProfile['plan'],
  amountUsd: number,
  couponCode: string | null,
  orderId?: string
): Promise<void> {
  const spec = PLAN_QUOTAS[plan];
  const nowMs = Date.now();
  const paidAtIso = new Date(nowMs).toISOString();
  const periodMs = 31 * 86400000;

  const updated = await runAtomicUserMutation(repo, userId, (user) => {
    const creditedIds = Array.isArray(user.workspace.user.creditedOrderIds)
      ? user.workspace.user.creditedOrderIds
      : [];
    // Idempotency guard: if a webhook retries after saveUser succeeded before order completion,
    // never double-credit the same orderId.
    if (orderId && creditedIds.includes(orderId)) {
      return { save: false, value: user.email };
    }

    const isAdmin = user.role === 'ADMIN';
    const existingValidMs = user.workspace.user.validUntil
      ? Date.parse(user.workspace.user.validUntil)
      : Number.NaN;
    const hasActivePaidTerm =
      !isAdmin &&
      user.plan !== 'FREE' &&
      user.plan === plan &&
      !user.workspace.user.trialActive &&
      Number.isFinite(existingValidMs) &&
      existingValidMs > nowMs;
    const baseMs = hasActivePaidTerm ? existingValidMs : nowMs;
    const validUntilIso = new Date(baseMs + periodMs).toISOString();

    user.plan = isAdmin ? 'ENTERPRISE_CUSTOM' : plan;
    user.workspace.user.plan = user.plan;
    user.workspace.user.trialActive = false;
    user.workspace.user.trialEndsAt = null;
    user.workspace.user.trialDaysRemaining = 0;
    user.workspace.user.brandLimit = isAdmin ? UNLIMITED_BRAND_LIMIT : spec.brandLimit;
    user.workspace.user.validUntil = isAdmin ? '2099-12-31T23:59:59.000Z' : validUntilIso;
    if (orderId) {
      user.workspace.user.creditedOrderIds = [...creditedIds, orderId].slice(-200);
    }
    return { save: true, value: user.email };
  });

  if (!updated) return;

  const invoiceId = orderId ? `INV-${orderId}` : randomToken('inv', 4).toUpperCase();
  await repo.recordInvoice({
    id: invoiceId,
    orderId: orderId ?? null,
    userId,
    date: paidAtIso.slice(0, 10),
    customerEmail: updated.value,
    plan,
    amountUsd,
    status: 'PAID',
    createdAt: paidAtIso
  });

  if (couponCode) {
    await syncCouponRedemptionCount(repo, couponCode);
  }
}

export async function fulfillPaidOrder(
  repo: PlatformRepository,
  order: PaymentOrderRow
): Promise<{ ok: boolean; alreadyPaid?: boolean; error?: string }> {
  const claimToken = randomToken('clm', 12);
  const claim = await repo.claimPaymentOrderFulfillment(order.orderId, 60, claimToken);
  if (claim === 'not_found') {
    return { ok: false, error: 'Order not found.' };
  }
  if (claim === 'already_paid') {
    return { ok: true, alreadyPaid: true };
  }
  if (claim === 'in_progress') {
    return { ok: false, error: 'Order fulfillment is already in progress. Retry shortly.' };
  }

  try {
    // A late payment may arrive after its hold expired. Never apply a second
    // discount automatically if the slot was reassigned in the meantime.
    if (order.couponCode) {
      const code = order.couponCode.trim().toUpperCase();
      const coupon = (await repo.getGlobalMeta()).coupons.find(item => item.code === code);
      const hold = await repo.reserveCouponRedemption({
        code, orderId: order.orderId, userId: order.userId, maxRedemptions: coupon?.maxRedemptions ?? 0
      });
      if (!hold.reserved) throw new Error('Coupon reservation was reassigned. Payment requires reconciliation.');
    }
    await activatePaidPlan(
      repo,
      order.userId,
      order.plan,
      order.amountUsd,
      order.couponCode,
      order.orderId
    );
    const completed = await repo.completePaymentOrderFulfillment(
      order.orderId,
      new Date().toISOString(),
      claimToken
    );
    if (!completed) {
      throw new Error('Payment fulfillment claim expired before completion. Reconcile order state.');
    }
    await syncCouponRedemptionCount(repo, order.couponCode);
    return { ok: true };
  } catch (err) {
    await repo.releasePaymentOrderFulfillment(order.orderId, claimToken);
    throw err;
  }
}

async function handleRefundOrDispute(
  repo: PlatformRepository,
  order: PaymentOrderRow,
  reason: string
): Promise<void> {
  const nowIso = new Date().toISOString();
  await runAtomicUserMutation(repo, order.userId, (user) => {
    const credited = Array.isArray(user.workspace.user.creditedOrderIds)
      ? user.workspace.user.creditedOrderIds
      : [];
    if (!credited.includes(order.orderId)) {
      return { save: false, value: false };
    }
    if (user.role !== 'ADMIN') {
      user.plan = 'FREE';
      user.workspace.user.plan = 'FREE';
      user.workspace.user.brandLimit = PLAN_QUOTAS.FREE.brandLimit;
      user.workspace.user.validUntil = nowIso;
    }
    user.workspace.notifications.unshift({
      id: `ntf-billing-${order.orderId}-${Date.now()}`,
      blogId: user.workspace.brands[0]?.blogId ?? 0,
      title: 'Subscription payment reversed',
      body: `Order ${order.orderId} was marked ${reason}. Paid plan benefits were paused pending billing review.`,
      category: 'unread',
      createdAt: nowIso,
      read: false
    });
    user.workspace.notifications = user.workspace.notifications.slice(0, 50);
    return { save: true, value: true };
  });
}

export async function handleMidtransWebhook(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  payload: Record<string, unknown>;
}): Promise<{ ok: boolean; error?: string }> {
  const serverKey = params.env?.MIDTRANS_SERVER_KEY;
  if (!serverKey) return { ok: false, error: 'Payment gateway is temporarily unavailable.' };

  const orderId = String(params.payload.order_id || '');
  const statusCode = String(params.payload.status_code || '');
  const grossAmount = String(params.payload.gross_amount || '');
  const signatureKey = String(params.payload.signature_key || '').toLowerCase();

  const expectedSig = (await sha512Hex(`${orderId}${statusCode}${grossAmount}${serverKey}`)).toLowerCase();
  if (!timingSafeEqualStr(signatureKey, expectedSig)) {
    return { ok: false, error: 'Invalid Midtrans signature_key.' };
  }

  const order = await params.repo.getPaymentOrder(orderId);
  if (!order) return { ok: false, error: 'Order not found.' };

  const numericGross = Number(grossAmount);
  if (!Number.isFinite(numericGross) || Math.round(numericGross) !== order.amountIdr) {
    return { ok: false, error: 'Midtrans gross_amount does not match expected order total.' };
  }

  const txStatus = String(params.payload.transaction_status || '');
  const fraudStatus = String(params.payload.fraud_status || 'accept');

  if ((txStatus === 'capture' && fraudStatus === 'accept') || txStatus === 'settlement') {
    const res = await fulfillPaidOrder(params.repo, order);
    if (!res.ok) return { ok: false, error: res.error };
  } else if (txStatus === 'refund' || txStatus === 'partial_refund' || txStatus === 'chargeback') {
    await handleRefundOrDispute(params.repo, order, `Midtrans ${txStatus}`);
  } else if (txStatus === 'cancel' || txStatus === 'deny' || txStatus === 'expire') {
    const targetStatus = txStatus === 'expire' ? 'EXPIRED' : 'FAILED';
    const releasedCoupon = await params.repo.failPendingPaymentOrder(orderId, targetStatus);
    const couponToSync =
      releasedCoupon ?? (order.status === 'FAILED' || order.status === 'EXPIRED' ? order.couponCode : null);
    await syncCouponRedemptionCount(params.repo, couponToSync);
  }

  return { ok: true };
}

function parseStripeSignatureHeader(header: string): { timestamp: string; v1Signatures: string[] } {
  let timestamp = '';
  const v1Signatures: string[] = [];
  for (const segment of header.split(',')) {
    const eq = segment.indexOf('=');
    if (eq === -1) continue;
    const key = segment.slice(0, eq).trim();
    const val = segment.slice(eq + 1).trim();
    if (!val) continue;
    if (key === 't' && !timestamp) timestamp = val;
    else if (key === 'v1') v1Signatures.push(val);
  }
  return { timestamp, v1Signatures };
}

export async function handleStripeWebhook(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  rawBody: string;
  signatureHeader?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const secret = params.env?.STRIPE_WEBHOOK_SECRET;
  if (!secret || !params.signatureHeader) {
    return { ok: false, error: 'Missing Stripe webhook secret or signature.' };
  }

  const { timestamp, v1Signatures } = parseStripeSignatureHeader(params.signatureHeader);
  if (!timestamp || v1Signatures.length === 0) {
    return { ok: false, error: 'Malformed Stripe-Signature header.' };
  }

  const tsNum = Number(timestamp);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > 300) {
    return { ok: false, error: 'Stripe webhook timestamp is outside the 5-minute replay tolerance.' };
  }

  const expected = (await hmacSha256Hex(secret, `${timestamp}.${params.rawBody}`)).toLowerCase();
  const signatureValid = v1Signatures.some((sig) =>
    timingSafeEqualStr(sig.toLowerCase(), expected)
  );
  if (!signatureValid) {
    return { ok: false, error: 'Invalid Stripe webhook signature.' };
  }

  let event: {
    type?: string;
    data?: {
      object?: {
        client_reference_id?: string;
        metadata?: { order_id?: string };
        payment_status?: string;
        amount_total?: number;
        currency?: string;
      };
    };
  };
  try {
    event = JSON.parse(params.rawBody);
  } catch {
    return { ok: false, error: 'Invalid Stripe webhook JSON payload.' };
  }

  const obj = event.data?.object;
  const orderId = obj?.metadata?.order_id || obj?.client_reference_id || '';

  const verifyOrderTotals = (order: PaymentOrderRow): string | null => {
    if (typeof obj?.currency === 'string' && obj.currency.toLowerCase() !== 'usd') {
      return 'Stripe payment currency does not match expected USD order.';
    }
    if (
      typeof obj?.amount_total === 'number' &&
      Math.round(obj.amount_total) !== Math.round(order.amountUsd * 100)
    ) {
      return 'Stripe amount_total does not match expected order total.';
    }
    return null;
  };

  if (event.type === 'checkout.session.completed') {
    if (obj?.payment_status !== 'paid') {
      return { ok: true };
    }
    const order = await params.repo.getPaymentOrder(orderId);
    if (!order) return { ok: true };
    const mismatch = verifyOrderTotals(order);
    if (mismatch) return { ok: false, error: mismatch };
    const res = await fulfillPaidOrder(params.repo, order);
    if (!res.ok) return { ok: false, error: res.error };
  } else if (event.type === 'checkout.session.async_payment_succeeded') {
    const order = await params.repo.getPaymentOrder(orderId);
    if (!order) return { ok: true };
    const mismatch = verifyOrderTotals(order);
    if (mismatch) return { ok: false, error: mismatch };
    const res = await fulfillPaidOrder(params.repo, order);
    if (!res.ok) return { ok: false, error: res.error };
  } else if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
    if (orderId) {
      const order = await params.repo.getPaymentOrder(orderId);
      if (order) {
        await handleRefundOrDispute(params.repo, order, `Stripe ${event.type}`);
      }
    }
  } else if (
    event.type === 'checkout.session.async_payment_failed' ||
    event.type === 'checkout.session.expired'
  ) {
    const targetStatus = event.type === 'checkout.session.expired' ? 'EXPIRED' : 'FAILED';
    const releasedCoupon = await params.repo.failPendingPaymentOrder(orderId, targetStatus);
    let couponToSync = releasedCoupon;
    if (!couponToSync && orderId) {
      const existingOrder = await params.repo.getPaymentOrder(orderId);
      if (existingOrder && (existingOrder.status === 'FAILED' || existingOrder.status === 'EXPIRED')) {
        couponToSync = existingOrder.couponCode;
      }
    }
    await syncCouponRedemptionCount(params.repo, couponToSync);
  }

  return { ok: true };
}
