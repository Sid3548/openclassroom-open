/**
 * Credit system helpers.
 *
 * 1 credit = 1 activity (classroom generation, quiz session, interview session).
 * Users get 1 free credit on signup and earn more via subscription payments.
 *
 * Individual plan (₹499/mo)  → 30 credits/month
 * Batch plan    (₹399/user)  → 30 credits/user/month (min 5 users)
 */

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

export const CREDITS_PER_PLAN: Record<string, number> = {
  individual: 30,
  batch: 30,
};

const FREE_TIER_DAILY_CREDIT = 1;
const DAILY_FREE_REASON = 'daily_free';

type CreditTx = Prisma.TransactionClient | typeof prisma;

export interface CreditStatus {
  credits: number;
  isFreeTier: boolean;
  grantedDailyCreditToday: boolean;
}

function getStartOfUtcDay(date = new Date()): Date {
  const start = new Date(date);
  start.setUTCHours(0, 0, 0, 0);
  return start;
}

function hasActiveSubscription(
  subscription: { status: string; endDate: Date | null } | null | undefined,
): boolean {
  if (!subscription || subscription.status !== 'active') return false;
  return !subscription.endDate || subscription.endDate > new Date();
}

async function ensureDailyFreeCreditInTx(tx: CreditTx, userId: string): Promise<CreditStatus> {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: {
      credits: true,
      subscription: {
        select: {
          status: true,
          endDate: true,
        },
      },
    },
  });

  if (!user) {
    return {
      credits: 0,
      isFreeTier: true,
      grantedDailyCreditToday: false,
    };
  }

  const isFreeTier = !hasActiveSubscription(user.subscription);
  if (!isFreeTier) {
    return {
      credits: user.credits,
      isFreeTier: false,
      grantedDailyCreditToday: false,
    };
  }

  const grantedToday = await tx.creditLedger.findFirst({
    where: {
      userId,
      reason: DAILY_FREE_REASON,
      createdAt: {
        gte: getStartOfUtcDay(),
      },
    },
    select: { id: true },
  });

  if (grantedToday || user.credits >= FREE_TIER_DAILY_CREDIT) {
    return {
      credits: user.credits,
      isFreeTier: true,
      grantedDailyCreditToday: Boolean(grantedToday),
    };
  }

  const newBalance = user.credits + FREE_TIER_DAILY_CREDIT;

  await tx.user.update({
    where: { id: userId },
    data: { credits: newBalance },
  });

  await tx.creditLedger.create({
    data: {
      userId,
      delta: FREE_TIER_DAILY_CREDIT,
      balance: newBalance,
      reason: DAILY_FREE_REASON,
      note: 'Daily free tier credit',
    },
  });

  return {
    credits: newBalance,
    isFreeTier: true,
    grantedDailyCreditToday: true,
  };
}

export async function getCreditStatus(userId: string): Promise<CreditStatus> {
  return prisma.$transaction(
    async (tx) => ensureDailyFreeCreditInTx(tx, userId),
    {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    },
  );
}

/**
 * Returns the current credit balance for a user.
 */
export async function getCredits(userId: string): Promise<number> {
  const status = await getCreditStatus(userId);
  return status.credits;
}

/**
 * Deducts 1 credit for an activity.
 * Returns { ok: true, balance } on success or { ok: false, balance } if insufficient.
 * Uses an atomic transaction to prevent race conditions.
 */
export async function deductCredit(
  userId: string,
  activityId: string,
  reason: string = 'activity_use',
): Promise<{ ok: boolean; balance: number }> {
  try {
    await getCreditStatus(userId);

    const result = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // Lock the user row and read current balance
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { credits: true },
      });

      if (!user || user.credits < 1) {
        return { ok: false, balance: user?.credits ?? 0 };
      }

      const newBalance = user.credits - 1;

      await tx.user.update({
        where: { id: userId },
        data: { credits: newBalance },
      });

      await tx.creditLedger.create({
        data: {
          userId,
          delta: -1,
          balance: newBalance,
          reason,
          activityId,
        },
      });

      return { ok: true, balance: newBalance };
    });

    return result;
  } catch {
    return { ok: false, balance: 0 };
  }
}

/**
 * Refunds 1 credit to a user (e.g. on model failure / hallucination).
 * Also records the reason so we can track reliability issues.
 */
export async function refundCredit(
  userId: string,
  activityId: string,
  note: string = 'Activity failed — credit refunded',
): Promise<void> {
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { credits: true },
    });
    if (!user) return;

    const newBalance = user.credits + 1;

    await tx.user.update({
      where: { id: userId },
      data: { credits: newBalance },
    });

    await tx.creditLedger.create({
      data: {
        userId,
        delta: 1,
        balance: newBalance,
        reason: 'refund',
        activityId,
        note,
      },
    });
  });
}

/**
 * Grants credits to a user after a successful payment.
 */
export async function grantCredits(
  userId: string,
  amount: number,
  reason: string,
  note?: string,
): Promise<void> {
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { credits: true },
    });
    if (!user) return;

    const newBalance = user.credits + amount;

    await tx.user.update({
      where: { id: userId },
      data: { credits: newBalance },
    });

    await tx.creditLedger.create({
      data: {
        userId,
        delta: amount,
        balance: newBalance,
        reason,
        note,
      },
    });
  });
}
