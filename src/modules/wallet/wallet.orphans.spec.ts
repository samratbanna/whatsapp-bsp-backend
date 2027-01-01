import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { WalletService } from './wallet.service';
import { fakeWalletModels } from '../../test-utils/fake-wallet-models';

describe('WalletService: wallets without an organization', () => {
  const setup = () => {
    const m = fakeWalletModels();
    return {
      ...m,
      service: new WalletService(m.walletModel, m.txModel, m.balanceTxModel),
    };
  };

  it.each([null, undefined, '', 'not-an-id'])(
    'never creates a wallet when orgId is %p',
    async (orgId) => {
      const { service, wallets } = setup();
      await expect(service.getCredits(orgId as any)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.getUsageSummary(orgId as any)).rejects.toThrow();
      expect(wallets).toHaveLength(0);
    },
  );

  it('creates one wallet for a real organization and reuses it', async () => {
    const { service, wallets } = setup();
    const orgId = new Types.ObjectId().toHexString();
    await service.getCredits(orgId);
    await service.getCredits(orgId);
    expect(wallets).toHaveLength(1);
  });

  it('lists only wallets whose organization exists', async () => {
    const { service, walletModel } = setup();
    const query: any = {
      populate: () => query,
      sort: () => query,
      exec: async () => [
        { _id: 'w1', organization: null },
        { _id: 'w2', organization: { _id: 'o1', name: 'Acme' } },
      ],
    };
    walletModel.find = jest.fn(() => query);

    const res = await service.getAllWallets();
    expect(res.map((w) => w._id)).toEqual(['w2']);
  });
});
