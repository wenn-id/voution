import { PLAN_QUOTAS, UNLIMITED_BRAND_LIMIT } from '../workspaceTemplate.js';
import { fetchJsonWithTimeout, fetchWithTimeout } from '../security/authGuard.js';
import { hmacSha256Hex, randomToken, sha512Hex, timingSafeEqualStr } from '../security/crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import type {
  ActivePlanFundingEntry,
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
  await repo.updateGlobalMeta((meta) => {
    const cpn = meta.coupons.find((c) => c.code === couponCode);
    if (!cpn || cpn.redemptions === count) {
      return { save: false, value: false };
    }
    cpn.redemptions = count;
    return { save: true, value: true };
  });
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
  form.set('payment_intent_data[metadata][order_id]', orderId);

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
): Promise<'activated' | 'already_credited' | 'reversed' | 'user_not_found'> {
  const spec = PLAN_QUOTAS[plan];
  const nowMs = Date.now();
  const paidAtIso = new Date(nowMs).toISOString();
  const periodMs = 31 * 86400000;

  const updated = await runAtomicUserMutation(repo, userId, (user) => {
    const reversedIds = Array.isArray(user.workspace.user.reversedOrderIds)
      ? user.workspace.user.reversedOrderIds
      : [];
    if (orderId && reversedIds.includes(orderId)) {
      return { save: false, value: { email: user.email, outcome: 'reversed' as const } };
    }

    const creditedIds = Array.isArray(user.workspace.user.creditedOrderIds)
      ? user.workspace.user.creditedOrderIds
      : [];
    // Idempotency guard: if a webhook retries after saveUser succeeded before order completion,
    // never double-credit the same orderId.
    if (orderId && creditedIds.includes(orderId)) {
      return { save: false, value: { email: user.email, outcome: 'already_credited' as const } };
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
    const endMs = baseMs + periodMs;
    const validUntilIso = new Date(endMs).toISOString();

    const existingFunding = Array.isArray(user.workspace.user.activeFundingOrderIds)
      ? user.workspace.user.activeFundingOrderIds
      : hasActivePaidTerm && creditedIds.length > 0
        ? [creditedIds[creditedIds.length - 1]]
        : [];
    const existingTerms: ActivePlanFundingEntry[] = Array.isArray(user.workspace.user.activeFundingTerms)
      ? user.workspace.user.activeFundingTerms.filter(
          (t) => t.plan === plan && !reversedIds.includes(t.orderId)
        )
      : hasActivePaidTerm
        ? [
            {
              orderId: existingFunding[existingFunding.length - 1] || `legacy-${plan}-${baseMs}`,
              plan,
              startMs: nowMs,
              endMs: existingValidMs
            }
          ]
        : [];

    user.plan = isAdmin ? 'ENTERPRISE_CUSTOM' : plan;
    user.workspace.user.plan = user.plan;
    user.workspace.user.trialActive = false;
    user.workspace.user.trialEndsAt = null;
    user.workspace.user.trialDaysRemaining = 0;
    user.workspace.user.brandLimit = isAdmin ? UNLIMITED_BRAND_LIMIT : spec.brandLimit;
    user.workspace.user.validUntil = isAdmin ? '2099-12-31T23:59:59.000Z' : validUntilIso;
    if (!hasActivePaidTerm) {
      user.workspace.user.planGrantFloorUntil = null;
    }
    if (orderId) {
      user.workspace.user.creditedOrderIds = [...creditedIds, orderId].slice(-200);
      user.workspace.user.activeFundingOrderIds = hasActivePaidTerm
        ? [...existingFunding.filter((id) => !reversedIds.includes(id)), orderId].slice(-50)
        : [orderId];
      const nextTerm: ActivePlanFundingEntry = { orderId, plan, startMs: baseMs, endMs };
      user.workspace.user.activeFundingTerms = hasActivePaidTerm
        ? [...existingTerms.filter((t) => t.orderId !== orderId), nextTerm].slice(-50)
        : [nextTerm];
    } else if (!hasActivePaidTerm) {
      user.workspace.user.activeFundingOrderIds = [];
      user.workspace.user.activeFundingTerms = [];
    }
    return { save: true, value: { email: user.email, outcome: 'activated' as const } };
  });

  if (!updated) return 'user_not_found';
  if (updated.value.outcome === 'reversed') return 'reversed';

  const invoiceId = orderId ? `INV-${orderId}` : randomToken('inv', 4).toUpperCase();
  await repo.recordInvoice({
    id: invoiceId,
    orderId: orderId ?? null,
    userId,
    date: paidAtIso.slice(0, 10),
    customerEmail: updated.value.email,
    plan,
    amountUsd,
    status: 'PAID',
    createdAt: paidAtIso
  });

  if (couponCode) {
    await syncCouponRedemptionCount(repo, couponCode);
  }
  return updated.value.outcome;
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
  if (claim === 'already_reversed') {
    return { ok: false, error: 'Order was already reversed before fulfillment.' };
  }
  if (claim === 'in_progress') {
    return { ok: false, error: 'Order fulfillment is already in progress. Retry shortly.' };
  }

  try {
    // Reject already-reversed orders BEFORE creating any coupon hold.
    const precheckUser = await repo.getUserById(order.userId, { chunks: 'none' });
    if (precheckUser?.workspace.user.reversedOrderIds?.includes(order.orderId)) {
      await repo.markPaymentOrderReversed(order.orderId);
      await syncCouponRedemptionCount(repo, order.couponCode);
      return { ok: false, error: 'Order was already reversed before fulfillment.' };
    }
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
    const activation = await activatePaidPlan(
      repo,
      order.userId,
      order.plan,
      order.amountUsd,
      order.couponCode,
      order.orderId
    );
    if (activation === 'reversed') {
      await repo.markPaymentOrderReversed(order.orderId);
      await syncCouponRedemptionCount(repo, order.couponCode);
      return { ok: false, error: 'Order was already reversed before fulfillment.' };
    }
    const completed = await repo.completePaymentOrderFulfillment(
      order.orderId,
      new Date().toISOString(),
      claimToken
    );
    if (!completed) {
      const latestOrder = await repo.getPaymentOrder(order.orderId);
      if (latestOrder?.status === 'REVERSED') {
        await syncCouponRedemptionCount(repo, order.couponCode);
        return { ok: false, error: 'Order was reversed while fulfillment was in progress.' };
      }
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
  reason: string,
  options?: { isFullRefund?: boolean }
): Promise<void> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const periodMs = 31 * 86400000;

  // Order-level reversal FIRST: invalidates any in-flight fulfillment claim, prevents completion,
  // and releases coupon holds on orders that had not settled yet.
  const revOrder = await repo.markPaymentOrderReversed(order.orderId);
  if (revOrder.couponCode || order.couponCode) {
    await syncCouponRedemptionCount(repo, revOrder.couponCode ?? order.couponCode);
  }
  if (options?.isFullRefund) {
    const ownerRow = await repo.getUserById(order.userId, { chunks: 'none' });
    await repo.markInvoiceRefunded(order.orderId, {
      id: `INV-${order.orderId}`,
      orderId: order.orderId,
      userId: order.userId,
      date: (order.paidAt || nowIso).slice(0, 10),
      customerEmail: ownerRow?.email || `user-${order.userId}@unknown.local`,
      plan: order.plan,
      amountUsd: order.amountUsd,
      status: 'REFUNDED',
      createdAt: order.paidAt || nowIso
    });
  }

  // Load verified order history up front so legacy pre-rollout accounts (without activeFundingTerms)
  // never falsely wipe earlier paid same-plan months.
  const orderHistory = await repo.listUserPaymentOrders(order.userId);

  await runAtomicUserMutation(repo, order.userId, (user) => {
    const reversed = Array.isArray(user.workspace.user.reversedOrderIds)
      ? user.workspace.user.reversedOrderIds
      : [];
    if (reversed.includes(order.orderId)) {
      return { save: false, value: false };
    }
    const nextReversed = [...reversed, order.orderId].slice(-200);
    user.workspace.user.reversedOrderIds = nextReversed;

    const credited = Array.isArray(user.workspace.user.creditedOrderIds)
      ? user.workspace.user.creditedOrderIds
      : [];
    const wasCredited = credited.includes(order.orderId);
    const hasExplicitFunding =
      Array.isArray(user.workspace.user.activeFundingTerms) ||
      Array.isArray(user.workspace.user.activeFundingOrderIds);

    const grantFloorMs =
      user.workspace.user.planGrantFloorUntil &&
      Number.isFinite(Date.parse(user.workspace.user.planGrantFloorUntil))
        ? Date.parse(user.workspace.user.planGrantFloorUntil)
        : 0;

    let benefitSummary = 'Active subscription funded by another order or grant remains unchanged.';

    if (wasCredited && user.role !== 'ADMIN') {
      const currentValidMs = user.workspace.user.validUntil
        ? Date.parse(user.workspace.user.validUntil)
        : Number.NaN;

      if (Array.isArray(user.workspace.user.activeFundingTerms)) {
        const terms = user.workspace.user.activeFundingTerms;
        const removedTerm = terms.find((t) => t.orderId === order.orderId);
        if (removedTerm) {
          const unelapsedRemovedMs = Math.max(
            0,
            removedTerm.endMs - Math.max(nowMs, removedTerm.startMs)
          );
          const remainingTerms = terms
            .filter((t) => t.orderId !== order.orderId && !nextReversed.includes(t.orderId))
            .map((t) => {
              if (t.startMs >= removedTerm.endMs && unelapsedRemovedMs > 0) {
                return {
                  ...t,
                  startMs: t.startMs - unelapsedRemovedMs,
                  endMs: t.endMs - unelapsedRemovedMs
                };
              }
              return t;
            })
            .filter((t) => t.endMs > nowMs);

          const maxRemainingTermEnd = remainingTerms.reduce((acc, t) => Math.max(acc, t.endMs), 0);
          const survivingEndMs = Math.max(grantFloorMs, maxRemainingTermEnd);

          user.workspace.user.activeFundingTerms = remainingTerms;
          user.workspace.user.activeFundingOrderIds = remainingTerms.map((t) => t.orderId);

          if (survivingEndMs > nowMs) {
            user.workspace.user.validUntil = new Date(survivingEndMs).toISOString();
            benefitSummary =
              'Paid time from this order was removed while remaining paid time from other orders or grants stays active.';
          } else {
            user.plan = 'FREE';
            user.workspace.user.plan = 'FREE';
            user.workspace.user.brandLimit = PLAN_QUOTAS.FREE.brandLimit;
            user.workspace.user.validUntil = nowIso;
            user.workspace.user.activeFundingTerms = [];
            user.workspace.user.activeFundingOrderIds = [];
            benefitSummary = 'Paid plan benefits were paused pending billing review.';
          }
        }
      } else if (hasExplicitFunding) {
        const activeFunding = user.workspace.user.activeFundingOrderIds ?? [];
        if (activeFunding.includes(order.orderId)) {
          const remainingFunding = activeFunding.filter(
            (id) => id !== order.orderId && !nextReversed.includes(id)
          );
          user.workspace.user.activeFundingOrderIds = remainingFunding;
          const reducedMs = Number.isFinite(currentValidMs) ? currentValidMs - periodMs : 0;
          const survivingEndMs = Math.max(
            grantFloorMs,
            remainingFunding.length > 0 ? Math.max(reducedMs, nowMs + 1) : 0
          );
          if (grantFloorMs > nowMs && remainingFunding.length === 0) {
            user.workspace.user.validUntil = new Date(grantFloorMs).toISOString();
            benefitSummary = 'Order extension was removed while your active grant remains in effect.';
          } else if (remainingFunding.length > 0 && reducedMs > nowMs) {
            user.workspace.user.validUntil = new Date(Math.max(grantFloorMs, reducedMs)).toISOString();
            benefitSummary =
              'The 31-day extension from this order was removed while remaining paid time stays active.';
          } else if (survivingEndMs > nowMs) {
            // Later stacked order already started; keep current validUntil rather than stripping paid time
            benefitSummary =
              'Reversed order recorded; remaining active paid term stays intact pending billing review.';
          } else {
            user.plan = 'FREE';
            user.workspace.user.plan = 'FREE';
            user.workspace.user.brandLimit = PLAN_QUOTAS.FREE.brandLimit;
            user.workspace.user.validUntil = nowIso;
            user.workspace.user.activeFundingOrderIds = [];
            benefitSummary = 'Paid plan benefits were paused pending billing review.';
          }
        }
      } else {
        // Legacy pre-rollout account without activeFundingTerms: reconstruct from verified order history
        const samePlanPaidOrders = orderHistory.filter(
          (o) =>
            o.plan === user.plan &&
            o.orderId !== order.orderId &&
            (o.status === 'PAID' || credited.includes(o.orderId)) &&
            !nextReversed.includes(o.orderId)
        );
        const matchesCurrentPlan = order.plan === user.plan;
        if (matchesCurrentPlan) {
          const reducedMs = Number.isFinite(currentValidMs) ? currentValidMs - periodMs : 0;
          if (grantFloorMs > nowMs && reducedMs <= grantFloorMs) {
            user.workspace.user.validUntil = new Date(grantFloorMs).toISOString();
            benefitSummary = 'Order time was removed while your active grant stays in effect.';
          } else if (reducedMs > nowMs) {
            // Preserves paid time from earlier stacked orders or backoffice grants during rollout
            user.workspace.user.validUntil = new Date(reducedMs).toISOString();
            benefitSummary =
              samePlanPaidOrders.length > 0
                ? 'The 31-day period from this order was removed while earlier paid time stays active.'
                : 'One 31-day period was deducted and remaining term is preserved pending billing reconciliation.';
          } else if (credited[credited.length - 1] === order.orderId) {
            user.plan = 'FREE';
            user.workspace.user.plan = 'FREE';
            user.workspace.user.brandLimit = PLAN_QUOTAS.FREE.brandLimit;
            user.workspace.user.validUntil = nowIso;
            benefitSummary = 'Paid plan benefits were paused pending billing review.';
          }
        }
      }
    } else if (!wasCredited) {
      benefitSummary = 'Order was recorded as reversed so late settlement will not activate benefits.';
    }

    user.workspace.notifications.unshift({
      id: `ntf-billing-${order.orderId}-${nowMs}`,
      blogId: user.workspace.brands[0]?.blogId ?? 0,
      title: 'Subscription payment reversed',
      body: `Order ${order.orderId} was marked ${reason}. ${benefitSummary}`,
      category: 'unread',
      createdAt: nowIso,
      read: false
    });
    user.workspace.notifications = user.workspace.notifications.slice(0, 50);
    return { save: true, value: true };
  });
}

async function verifyMidtransTransactionStatus(
  serverKey: string,
  orderId: string,
  isProduction: boolean
): Promise<{ ok: boolean; transactionStatus?: string; grossAmount?: number; error?: string }> {
  const statusEndpoint = isProduction
    ? `https://api.midtrans.com/v2/${encodeURIComponent(orderId)}/status`
    : `https://api.sandbox.midtrans.com/v2/${encodeURIComponent(orderId)}/status`;
  const authHeader = btoa(`${serverKey}:`);
  try {
    const res = await fetchJsonWithTimeout<{
      order_id?: string;
      transaction_status?: string;
      gross_amount?: string | number;
    }>(statusEndpoint, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${authHeader}`,
        Accept: 'application/json'
      }
    });
    if (!res.ok) {
      return { ok: false, error: `Midtrans status verification failed with HTTP ${res.status}.` };
    }
    const data = res.data;
    if (!data || typeof data !== 'object' || data.order_id !== orderId) {
      return { ok: false, error: 'Midtrans status response order_id mismatch.' };
    }
    const gross = Number(data.gross_amount);
    return {
      ok: true,
      transactionStatus: String(data.transaction_status || ''),
      grossAmount: Number.isFinite(gross) ? Math.round(gross) : undefined
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to verify Midtrans transaction status.'
    };
  }
}

async function recordStripePaymentIntentOrder(
  repo: PlatformRepository,
  paymentIntentId: string,
  orderId: string
): Promise<void> {
  if (!paymentIntentId || !orderId) return;
  await repo.updateGlobalMeta((meta) => {
    const current = meta.stripePaymentIntentOrders ?? {};
    if (current[paymentIntentId] === orderId) {
      return { save: false, value: true };
    }
    const entries = Object.entries({ ...current, [paymentIntentId]: orderId });
    meta.stripePaymentIntentOrders = Object.fromEntries(
      entries.length > 2000 ? entries.slice(-2000) : entries
    );
    return { save: true, value: true };
  });
}

async function resolveStripeOrderIdFromApi(
  stripeSecretKey: string,
  paymentIntentId: string,
  chargeId: string
): Promise<{ ok: boolean; orderId?: string; error?: string }> {
  const headers = { Authorization: `Bearer ${stripeSecretKey}` };
  let piId = paymentIntentId;
  try {
    if (!piId && chargeId) {
      const chargeRes = await fetchJsonWithTimeout<{
        metadata?: { order_id?: string };
        payment_intent?: string | { id?: string };
      }>(`https://api.stripe.com/v1/charges/${encodeURIComponent(chargeId)}`, {
        method: 'GET',
        headers
      });
      if (!chargeRes.ok) {
        return { ok: false, error: `Stripe charge lookup failed with HTTP ${chargeRes.status}.` };
      }
      if (!chargeRes.data || typeof chargeRes.data !== 'object') {
        return { ok: false, error: 'Stripe charge lookup returned an invalid response body.' };
      }
      const charge = chargeRes.data;
      if (charge.metadata?.order_id) {
        return { ok: true, orderId: charge.metadata.order_id };
      }
      piId =
        typeof charge.payment_intent === 'string'
          ? charge.payment_intent
          : typeof charge.payment_intent?.id === 'string'
            ? charge.payment_intent.id
            : '';
    }
    if (!piId) {
      return { ok: true };
    }
    const sessRes = await fetchJsonWithTimeout<{
      data?: Array<{ client_reference_id?: string; metadata?: { order_id?: string } }>;
    }>(
      `https://api.stripe.com/v1/checkout/sessions?payment_intent=${encodeURIComponent(piId)}&limit=1`,
      { method: 'GET', headers }
    );
    if (!sessRes.ok) {
      return {
        ok: false,
        error: `Stripe checkout session lookup failed with HTTP ${sessRes.status}.`
      };
    }
    if (!sessRes.data || !Array.isArray(sessRes.data.data)) {
      return {
        ok: false,
        error: 'Stripe checkout session lookup returned an invalid response body.'
      };
    }
    const first = sessRes.data.data[0];
    const resolved = first?.metadata?.order_id || first?.client_reference_id || undefined;
    return { ok: true, orderId: resolved };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to query Stripe API for reversal lookup.'
    };
  }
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
  if (order.provider !== 'midtrans') {
    return { ok: false, error: 'Order provider does not match Midtrans.' };
  }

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
    // Midtrans signature_key does not cover transaction_status; confirm reversal with the authenticated status API.
    const verified = await verifyMidtransTransactionStatus(
      serverKey,
      orderId,
      params.env?.MIDTRANS_IS_PRODUCTION === 'true'
    );
    if (!verified.ok) {
      return { ok: false, error: verified.error || 'Could not verify Midtrans reversal status.' };
    }
    const confirmedStatus = verified.transactionStatus || '';
    const isConfirmedReversal =
      confirmedStatus === 'refund' ||
      confirmedStatus === 'partial_refund' ||
      confirmedStatus === 'chargeback';
    if (
      !isConfirmedReversal ||
      (verified.grossAmount !== undefined && verified.grossAmount !== order.amountIdr)
    ) {
      return {
        ok: false,
        error: 'Midtrans status API did not confirm a matching refund or chargeback.'
      };
    }
    await handleRefundOrDispute(params.repo, order, `Midtrans ${confirmedStatus}`, {
      isFullRefund: confirmedStatus === 'refund'
    });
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
        id?: string;
        client_reference_id?: string;
        metadata?: { order_id?: string };
        payment_status?: string;
        payment_intent?: string | { id?: string };
        charge?: string | { id?: string; metadata?: { order_id?: string }; payment_intent?: string | { id?: string } };
        amount?: number;
        amount_refunded?: number;
        refunded?: boolean;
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
  const extractStripeId = (value: unknown): string => {
    if (typeof value === 'string') return value.trim();
    if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
      return (value as { id: string }).id.trim();
    }
    return '';
  };
  const paymentIntentId = extractStripeId(obj?.payment_intent);

  const verifyOrderTotals = (order: PaymentOrderRow): string | null => {
    if (order.provider !== 'stripe') {
      return 'Order provider does not match Stripe.';
    }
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
    if (paymentIntentId) {
      await recordStripePaymentIntentOrder(params.repo, paymentIntentId, order.orderId);
    }
    const res = await fulfillPaidOrder(params.repo, order);
    if (!res.ok) return { ok: false, error: res.error };
  } else if (event.type === 'checkout.session.async_payment_succeeded') {
    const order = await params.repo.getPaymentOrder(orderId);
    if (!order) return { ok: true };
    const mismatch = verifyOrderTotals(order);
    if (mismatch) return { ok: false, error: mismatch };
    if (paymentIntentId) {
      await recordStripePaymentIntentOrder(params.repo, paymentIntentId, order.orderId);
    }
    const res = await fulfillPaidOrder(params.repo, order);
    if (!res.ok) return { ok: false, error: res.error };
  } else if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
    const nestedCharge =
      obj?.charge && typeof obj.charge === 'object' ? obj.charge : null;
    const chargeId =
      event.type === 'charge.refunded'
        ? extractStripeId(obj?.id)
        : extractStripeId(obj?.charge);
    const resolvedPiId = paymentIntentId || extractStripeId(nestedCharge?.payment_intent);
    let resolvedOrderId =
      orderId ||
      (typeof nestedCharge?.metadata?.order_id === 'string' ? nestedCharge.metadata.order_id : '');
    if (!resolvedOrderId && resolvedPiId) {
      const globalMeta = await params.repo.getGlobalMeta();
      resolvedOrderId = globalMeta.stripePaymentIntentOrders?.[resolvedPiId] || '';
    }
    if (!resolvedOrderId && params.env?.STRIPE_SECRET_KEY && (resolvedPiId || chargeId)) {
      const lookup = await resolveStripeOrderIdFromApi(
        params.env.STRIPE_SECRET_KEY,
        resolvedPiId,
        chargeId
      );
      if (!lookup.ok) {
        return { ok: false, error: lookup.error || 'Unable to resolve Stripe order for reversal.' };
      }
      resolvedOrderId = lookup.orderId || '';
    }
    if (resolvedOrderId) {
      const order = await params.repo.getPaymentOrder(resolvedOrderId);
      if (order && order.provider === 'stripe') {
        const isFullRefund =
          event.type === 'charge.refunded' &&
          (obj?.refunded === true ||
            (typeof obj?.amount_refunded === 'number' &&
              typeof obj?.amount === 'number' &&
              obj.amount > 0 &&
              obj.amount_refunded >= obj.amount));
        await handleRefundOrDispute(params.repo, order, `Stripe ${event.type}`, {
          isFullRefund
        });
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
