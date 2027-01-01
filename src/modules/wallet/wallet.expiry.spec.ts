import { Types } from 'mongoose';
import { CREDIT_VALIDITY_DAYS, WalletService } from './wallet.service';
import {
  BalanceReason,
  TransactionReason,
  TransactionType,
  WalletCategory,
} from './schemas/wallet.schema';
import { fakeWalletModels } from '../../test-utils/fake-wallet-models';

const ORG = new Types.ObjectId().toHexString();
const OTHER = new Types.ObjectId().toHexString();
const T = WalletCategory.TRANSACTIONAL;
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

async function setup(values: Record<string, any>) {
  const m = fakeWalletModels();
  await m.seed(ORG, values);
  return {
    ...m,
    service: new WalletService(m.walletModel, m.txModel, m.balanceTxModel),
  };
}

describe('WalletService.expireUnusedCredits', () => {
  it('removes what is left after 365 days without a recharge and records it', async () => {
    const { service, wallet, txs } = await setup({
      transactional: 10000,
      promotional: 250,
      balancePaise: 5000,
      totalTransactionalUsed: 7,
      lastRechargeAt: daysAgo(CREDIT_VALIDITY_DAYS + 1),
    });

    await expect(service.expireUnusedCredits(ORG)).resolves.toEqual({
      transactional: 10000,
      promotional: 250,
      authentication: 0,
    });
    expect(wallet(ORG)).toMatchObject({
      transactional: 0,
      promotional: 0,
      authentication: 0,
      balancePaise: 5000, // money is not message credits
      totalTransactionalUsed: 7, // expired is not used
    });
    expect(txs).toHaveLength(2);
    expect(txs[0]).toMatchObject({
      type: TransactionType.DEBIT,
      reason: TransactionReason.EXPIRY,
      category: T,
      credits: 10000,
      creditsBefore: 10000,
      creditsAfter: 0,
    });

    // The next night there is nothing left to do.
    await expect(service.expireUnusedCredits(ORG)).resolves.toBeNull();
    expect(txs).toHaveLength(2);
  });

  it('keeps credits until the 365 days are over', async () => {
    const { service, wallet, txs } = await setup({
      transactional: 10000,
      lastRechargeAt: daysAgo(CREDIT_VALIDITY_DAYS - 1),
    });
    await expect(service.expireUnusedCredits(ORG)).resolves.toBeNull();
    expect(wallet(ORG).transactional).toBe(10000);
    expect(txs).toHaveLength(0);
  });

  const old = { transactional: 500, lastRechargeAt: daysAgo(400) };
  const transfer = (netAddedOn: 'receiver' | 'sender') => ({
    category: T,
    credits: 5,
    performedBy: 'u1',
    netAddedOn,
    fromDescription: 'out',
    toDescription: 'in',
  });

  it.each<[string, (s: WalletService) => Promise<unknown>]>([
    [
      'admin top-up',
      (s) =>
        s.addCredits(
          ORG,
          {
            category: WalletCategory.PROMOTIONAL,
            credits: 1,
            reason: TransactionReason.ADMIN_TOPUP,
          },
          'admin',
        ),
    ],
    [
      'online purchase',
      (s) =>
        s.creditOnce(ORG, {
          category: T,
          credits: 1,
          reference: 'order:1',
          reason: TransactionReason.PURCHASE,
          performedBy: 'airpay',
        }),
    ],
    [
      'credits from the reseller',
      (s) => s.transferCredits(OTHER, ORG, transfer('receiver')),
    ],
    [
      'money loaded by the reseller',
      (s) =>
        s.changeBalance(ORG, {
          direction: 'credit',
          amountPaise: 100,
          reason: BalanceReason.RESELLER_ADD,
          description: 'x',
          performedBy: 'u1',
        }),
    ],
  ])('a recharge (%s) restarts the 365 days', async (_name, recharge) => {
    const { service, seed, wallet } = await setup(old);
    await seed(OTHER, { transactional: 100 });
    await recharge(service);
    await expect(service.expireUnusedCredits(ORG)).resolves.toBeNull();
    expect(wallet(ORG).transactional).toBeGreaterThanOrEqual(500);
  });

  it.each<[string, (s: WalletService) => Promise<unknown>]>([
    ['sending a message', (s) => s.deductCredit(ORG, T)],
    [
      'a reseller taking credits back from a client',
      (s) => s.transferCredits(OTHER, ORG, transfer('sender')),
    ],
    [
      'the refund of a failed purchase',
      (s) =>
        s.changeBalance(ORG, {
          direction: 'credit',
          amountPaise: 100,
          reason: BalanceReason.REFUND,
          description: 'x',
          performedBy: 'system',
        }),
    ],
  ])('%s does not restart the 365 days', async (_name, act) => {
    const { service, seed, wallet } = await setup(old);
    await seed(OTHER, { transactional: 100 });
    await act(service);
    await expect(service.expireUnusedCredits(ORG)).resolves.not.toBeNull();
    expect(wallet(ORG).transactional).toBe(0);
  });

  it('a recharge extends the old leftover together with the new credits', async () => {
    const day = 24 * 60 * 60 * 1000;
    const start = Date.now();
    jest.useFakeTimers({ now: start });
    try {
      const { service, wallet } = await setup({});
      const buy = () =>
        service.addCredits(
          ORG,
          {
            category: T,
            credits: 10000,
            reason: TransactionReason.ADMIN_TOPUP,
          },
          'admin',
        );
      await buy();

      // 11 months later: 5,000 used, 10,000 more bought.
      jest.setSystemTime(start + 330 * day);
      wallet(ORG).transactional -= 5000;
      await buy();
      expect(wallet(ORG).transactional).toBe(15000);

      // A year after the first purchase, and right up to a year after the second: all 15,000 stay.
      for (const d of [366, 330 + 364]) {
        jest.setSystemTime(start + d * day);
        await expect(service.expireUnusedCredits(ORG)).resolves.toBeNull();
        expect(wallet(ORG).transactional).toBe(15000);
      }

      jest.setSystemTime(start + (330 + 365) * day);
      await expect(service.expireUnusedCredits(ORG)).resolves.toMatchObject({
        transactional: 15000,
      });
      expect(wallet(ORG).transactional).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('never wipes a recharge that lands while the job is running', async () => {
    const { service, walletModel, wallet } = await setup(old);
    const findOne = walletModel.findOne.getMockImplementation();
    walletModel.findOne.mockImplementationOnce(async (f: any) => {
      const stale = { ...(await findOne(f)) };
      await service.addCredits(
        ORG,
        { category: T, credits: 1000, reason: TransactionReason.ADMIN_TOPUP },
        'admin',
      );
      return stale;
    });
    await expect(service.expireUnusedCredits(ORG)).resolves.toBeNull();
    expect(wallet(ORG).transactional).toBe(1500);
  });

  describe('wallets older than lastRechargeAt', () => {
    it('uses the last credit in the ledger', async () => {
      const { service, txModel, wallet } = await setup({
        transactional: 500,
        createdAt: daysAgo(900),
      });
      await txModel.create({
        organization: new Types.ObjectId(ORG),
        type: TransactionType.CREDIT,
        createdAt: daysAgo(100),
      });
      await expect(service.expireUnusedCredits(ORG)).resolves.toBeNull();
      expect(wallet(ORG).transactional).toBe(500);
      const info = await service.getCreditValidity(ORG);
      expect(Math.round((+info.expiresAt - Date.now()) / 86_400_000)).toBe(265);
    });

    it('uses the creation date when nothing was ever recharged', async () => {
      const { service, wallet } = await setup({
        transactional: 500,
        createdAt: daysAgo(900),
      });
      await expect(service.expireUnusedCredits(ORG)).resolves.not.toBeNull();
      expect(wallet(ORG).transactional).toBe(0);
    });
  });

  it('does not create a wallet for an organization without one', async () => {
    const { service, wallets } = await setup(old);
    await expect(service.expireUnusedCredits(OTHER)).resolves.toBeNull();
    expect(wallets).toHaveLength(1);
  });
});
