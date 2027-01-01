import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { Types } from 'mongoose';
import request from 'supertest';
import { ApiKeysService } from '../api-keys/api-keys.service';
import { ContactsService } from '../contacts/contacts.service';
import { MessagesService } from '../messages/messages.service';
import { TemplatesService } from '../templates/templates.service';
import { WabaService } from '../waba/waba.service';
import { WalletService } from '../wallet/wallet.service';
import { fakeWalletModels } from '../../test-utils/fake-wallet-models';
import { PublicApiController } from './public-api.controller';
import { PublicApiLog } from './schemas/public-api-log.schema';

jest.mock('uuid', () => ({ v4: () => 'request-id' }));
jest.mock('../templates/templates.service', () => ({
  TemplatesService: class {},
}));
jest.mock('../waba/waba.service', () => ({ WabaService: class {} }));
jest.mock('../contacts/contacts.service', () => ({
  ContactsService: class {},
}));

const ORG = new Types.ObjectId().toString();
const KEY = 'bsp_live_test';
const CREATED = new Date('2027-01-01T10:00:00Z');

const delivered = {
  _id: new Types.ObjectId(),
  organization: new Types.ObjectId(ORG),
  waba: new Types.ObjectId(),
  metaMessageId: 'wamid.ABC=',
  from: '919000000000',
  to: '919876543210',
  direction: 'outbound',
  type: 'text',
  status: 'delivered',
  content: { text: 'Hi' },
  campaign: null,
  createdAt: CREATED,
  sentAt: CREATED,
  deliveredAt: CREATED,
};

describe('Public API — wallet balance and message history', () => {
  let app: INestApplication;
  let cursor: any;
  let messageModel: any;
  let wallets: ReturnType<typeof fakeWalletModels>;

  const get = (path: string, key: string | null = KEY) => {
    const req = request(app.getHttpServer()).get(`/public/v1/${path}`);
    return key ? req.set('X-API-Key', key) : req;
  };
  const lean = (value: any) => ({ lean: () => ({ exec: async () => value }) });

  beforeEach(async () => {
    cursor = {
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      ...lean([delivered]),
    };
    messageModel = {
      find: jest.fn(() => cursor),
      countDocuments: jest.fn(async () => 101),
      findOne: jest.fn(() => lean(delivered)),
    };
    wallets = fakeWalletModels();

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])],
      controllers: [PublicApiController],
      providers: [
        {
          provide: MessagesService,
          useFactory: () =>
            new MessagesService(
              messageModel,
              {} as any,
              {} as any,
              {} as any,
              {} as any,
            ),
        },
        {
          provide: WalletService,
          useFactory: () =>
            new (WalletService as any)(wallets.walletModel, {}, {}),
        },
        { provide: TemplatesService, useValue: {} },
        { provide: WabaService, useValue: {} },
        { provide: ContactsService, useValue: {} },
        {
          provide: ApiKeysService,
          useValue: {
            validateKey: async (k: string) =>
              k === KEY ? { valid: true, orgId: ORG } : { valid: false },
          },
        },
        {
          provide: getModelToken('Organization'),
          useValue: {
            findById: () => ({
              select: () => ({ exec: async () => ({ status: 'active' }) }),
            }),
          },
        },
        {
          provide: getModelToken(PublicApiLog.name),
          useValue: { create: async () => ({}) },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    // Same options as main.ts
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: false,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });

  afterEach(() => app.close());

  it.each(['wallet/credits', 'messages', 'messages/wamid.ABC%3D'])(
    'GET %s needs a valid API key',
    async (path) => {
      await get(path, null).expect(401);
      await get(path, 'bsp_live_wrong').expect(401);
      expect(messageModel.find).not.toHaveBeenCalled();
      expect(messageModel.findOne).not.toHaveBeenCalled();
    },
  );

  it('returns credits and the money balance in rupees', async () => {
    await wallets.walletModel.create({
      organization: new Types.ObjectId(ORG),
      transactional: 4820,
      balancePaise: 125050,
    });
    const { body } = await get('wallet/credits').expect(200);
    expect(body).toMatchObject({
      transactional: 4820,
      promotional: 0,
      authentication: 0,
      balance: 1250.5,
    });
  });

  it('lists every message of the key’s organization, newest first', async () => {
    const { body } = await get('messages').expect(200);

    expect(messageModel.find).toHaveBeenCalledWith({
      organization: new Types.ObjectId(ORG),
    });
    expect(cursor.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(body).toMatchObject({ total: 101, page: 1, limit: 50, pages: 3 });
    expect(body.data).toEqual([
      {
        messageId: 'wamid.ABC=',
        direction: 'outbound',
        from: '919000000000',
        to: '919876543210',
        type: 'text',
        status: 'delivered',
        failureReason: null,
        creditRefunded: false,
        content: { text: 'Hi' },
        campaignId: null,
        createdAt: CREATED.toISOString(),
        sentAt: CREATED.toISOString(),
        deliveredAt: CREATED.toISOString(),
        readAt: null,
        failedAt: null,
      },
    ]);
  });

  it('applies filters and paging from the query string', async () => {
    await get(
      'messages?status=failed&direction=outbound&phone=9876543210' +
        '&startDate=2026-12-31T18:30:00Z&endDate=2027-01-01T18:29:59Z&page=3&limit=20',
    ).expect(200);

    const phones = { $in: ['9876543210', '919876543210', '+919876543210'] };
    const filter = {
      organization: new Types.ObjectId(ORG),
      status: 'failed',
      direction: 'outbound',
      $or: [{ from: phones }, { to: phones }],
      createdAt: {
        $gte: new Date('2026-12-31T18:30:00Z'),
        $lte: new Date('2027-01-01T18:29:59Z'),
      },
    };
    expect(messageModel.find).toHaveBeenCalledWith(filter);
    expect(messageModel.countDocuments).toHaveBeenCalledWith(filter);
    expect(cursor.skip).toHaveBeenCalledWith(40);
    expect(cursor.limit).toHaveBeenCalledWith(20);
  });

  it('cannot be pointed at another organization', async () => {
    const other = new Types.ObjectId().toString();
    await get(`messages?organization=${other}&orgId=${other}`).expect(200);
    expect(messageModel.find).toHaveBeenCalledWith({
      organization: new Types.ObjectId(ORG),
    });
  });

  it.each([
    'status=bogus',
    'direction=up',
    'limit=201',
    'page=0',
    'startDate=yesterday',
  ])('rejects %s', async (qs) => {
    await get(`messages?${qs}`).expect(400);
    expect(messageModel.find).not.toHaveBeenCalled();
  });

  it('finds one message by wamid or _id, only inside the organization', async () => {
    const organization = new Types.ObjectId(ORG);

    const { body } = await get('messages/wamid.ABC%3D').expect(200);
    expect(body).toMatchObject({
      messageId: 'wamid.ABC=',
      status: 'delivered',
    });
    expect(messageModel.findOne).toHaveBeenLastCalledWith({
      organization,
      metaMessageId: 'wamid.ABC=',
    });

    await get(`messages/${delivered._id.toString()}`).expect(200);
    expect(messageModel.findOne).toHaveBeenLastCalledWith({
      organization,
      _id: delivered._id,
    });
  });

  it('404s an unknown message', async () => {
    messageModel.findOne.mockReturnValue(lean(null));
    await get('messages/wamid.NOPE').expect(404);
  });
});
