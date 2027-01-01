import { Types } from 'mongoose';
import { OrganizationsService } from './organizations.service';

jest.mock('./schemas/organization.schema', () => ({ Organization: class {} }));
jest.mock('../users/users.service', () => ({ UsersService: class {} }));

describe('OrganizationsService: credit expiry', () => {
  it('runs only for organizations that have it on, and one failure does not stop the rest', async () => {
    const orgs = [true, false, true].map((creditExpiryEnabled) => ({
      _id: new Types.ObjectId(),
      creditExpiryEnabled,
    }));
    const orgModel: any = {
      find: jest.fn((f: any) => {
        const q: any = {
          select: () => q,
          lean: () => q,
          exec: async () =>
            orgs.filter((o) => o.creditExpiryEnabled === f.creditExpiryEnabled),
        };
        return q;
      }),
    };
    const walletService: any = {
      expireUnusedCredits: jest
        .fn()
        .mockRejectedValueOnce(new Error('db down'))
        .mockResolvedValue(null),
    };
    const service = new OrganizationsService(
      orgModel,
      walletService,
      {} as any,
    );

    await service.expireUnusedCredits();
    expect(walletService.expireUnusedCredits.mock.calls).toEqual([
      [orgs[0]._id.toString()],
      [orgs[2]._id.toString()],
    ]);
  });
});
