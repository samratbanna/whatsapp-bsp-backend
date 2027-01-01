import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Message, MessageDocument, MessageDirection,
  MessageStatus, MessageType,
} from './schemas/message.schema';
import {
  SendTextDto, SendTemplateDto, SendMediaDto,
  MessageQueryDto, MessageHistoryQueryDto,
} from './dto/message.dto';
import { WabaService } from '../waba/waba.service';
import { MetaApiService } from '../../common/services/meta-api.service';
import { WalletService } from '../wallet/wallet.service';
import { WalletCategory } from '../wallet/schemas/wallet.schema';
import { WabaStatus } from '../waba/schemas/waba.schema';
import { Contact, ContactDocument } from '../contacts/schemas/contact.schema';

@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);

  constructor(
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
    @InjectModel(Contact.name) private contactModel: Model<ContactDocument>,
    private wabaService: WabaService,
    private metaApi: MetaApiService,
    private walletService: WalletService,
  ) {}

  /**
   * Delegates to sendMessageAutoRefresh. On successful token exchange the new
   * token is persisted. If the token is fully expired and cannot be refreshed,
   * the WABA is marked DISCONNECTED before re-throwing.
   */
  private async sendWithAutoRefresh(waba: any, payload: any): Promise<any> {
    try {
      return await this.metaApi.sendMessageAutoRefresh(
        waba.phoneNumberId,
        waba.accessToken,
        payload,
        async (newToken) => {
          waba.accessToken = newToken; // update in-memory reference too
          await this.wabaService.updateAccessToken(waba._id.toString(), newToken);
          this.logger.log(`WABA ${waba._id}: access token refreshed and persisted`);
        },
      );
    } catch (err: any) {
      if (this.metaApi.isTokenExpiredError(err)) {
        this.logger.error(
          `WABA ${waba._id}: token is permanently expired — marking WABA as DISCONNECTED`,
        );
        await this.wabaService.markTokenExpired(waba._id.toString());
      }
      throw err;
    }
  }

  // ── Send text message ──────────────────────────────────────────────
  async sendText(orgId: string, dto: SendTextDto): Promise<MessageDocument> {
    const waba = dto.wabaId
      ? await this.wabaService.findOne(dto.wabaId, orgId)
      : await this.wabaService.findDefaultForOrg(orgId);

    if (!waba) throw new BadRequestException('No active WABA found for this organization');

    let debitTxId: string | undefined;
    if (waba.walletBillingEnabled) {
      const tx = await this.walletService.deductCredit(orgId, WalletCategory.TRANSACTIONAL);
      debitTxId = (tx as any)._id?.toString();
    }

    const payload = {
      to: dto.to,
      type: 'text',
      text: { body: dto.text, preview_url: false },
    };

    const result = await this.sendWithAutoRefresh(waba, payload);
    const wamid = result.messages?.[0]?.id;

    if (debitTxId && wamid) {
      (this.walletService as any).linkMetaMessageId(debitTxId, wamid)
        .catch((err: any) => this.logger.warn(`Failed to link metaMessageId on text send: ${err.message}`));
    }

    return this.messageModel.create({
      organization: new Types.ObjectId(orgId),
      waba: waba._id,
      metaMessageId: wamid,
      from: waba.displayPhoneNumber,
      to: dto.to,
      direction: MessageDirection.OUTBOUND,
      type: MessageType.TEXT,
      status: MessageStatus.SENT,
      content: { text: dto.text },
      sentAt: new Date(),
    });
  }

  // ── Send template message ──────────────────────────────────────────
  async sendTemplate(orgId: string, dto: SendTemplateDto): Promise<MessageDocument> {
    const waba = dto.wabaId
      ? await this.wabaService.findOne(dto.wabaId, orgId)
      : await this.wabaService.findDefaultForOrg(orgId);

    if (!waba) throw new BadRequestException('No active WABA found');

    let debitTxId: string | undefined;
    if (waba.walletBillingEnabled) {
      const walletCat = WalletService.toWalletCategory(dto.category || 'UTILITY');
      const tx = await this.walletService.deductCredit(orgId, walletCat);
      debitTxId = (tx._id as any).toString();
    }

    const payload = {
      to: dto.to,
      type: 'template',
      template: {
        name: dto.templateName,
        language: { code: dto.languageCode },
        components: dto.components || [],
      },
    };

    const result = await this.sendWithAutoRefresh(waba, payload);
    const wamid = result.messages?.[0]?.id;

    if (debitTxId && wamid) {
      this.walletService.linkMetaMessageId(debitTxId, wamid)
        .catch((err: any) => this.logger.warn(`Failed to link metaMessageId on template send: ${err.message}`));
    }

    return this.messageModel.create({
      organization: new Types.ObjectId(orgId),
      waba: waba._id,
      metaMessageId: wamid,
      from: waba.displayPhoneNumber,
      to: dto.to,
      direction: MessageDirection.OUTBOUND,
      type: MessageType.TEMPLATE,
      status: MessageStatus.SENT,
      content: {
        templateName: dto.templateName,
        templateLanguage: dto.languageCode,
        templateComponents: dto.components,
      },
      sentAt: new Date(),
    });
  }

  // ── Send media message ─────────────────────────────────────────────
  async sendMedia(orgId: string, dto: SendMediaDto): Promise<MessageDocument> {
    const waba = dto.wabaId
      ? await this.wabaService.findOne(dto.wabaId, orgId)
      : await this.wabaService.findDefaultForOrg(orgId);

    if (!waba) throw new BadRequestException('No active WABA found');

    let debitTxId: string | undefined;
    if (waba.walletBillingEnabled) {
      const tx = await this.walletService.deductCredit(orgId, WalletCategory.TRANSACTIONAL);
      debitTxId = (tx._id as any).toString();
    }

    const typeKey = dto.type.toLowerCase();
    const payload: any = {
      to: dto.to,
      type: typeKey,
      [typeKey]: {
        link: dto.mediaUrl,
        ...(dto.caption   && { caption: dto.caption }),
        ...(dto.filename  && { filename: dto.filename }),
      },
    };

    const result = await this.sendWithAutoRefresh(waba, payload);
    const wamid = result.messages?.[0]?.id;

    if (debitTxId && wamid) {
      this.walletService.linkMetaMessageId(debitTxId, wamid)
        .catch((err: any) => this.logger.warn(`Failed to link metaMessageId on media send: ${err.message}`));
    }

    return this.messageModel.create({
      organization: new Types.ObjectId(orgId),
      waba: waba._id,
      metaMessageId: wamid,
      from: waba.displayPhoneNumber,
      to: dto.to,
      direction: MessageDirection.OUTBOUND,
      type: dto.type,
      status: MessageStatus.SENT,
      content: { mediaUrl: dto.mediaUrl, caption: dto.caption, filename: dto.filename },
      sentAt: new Date(),
    });
  }

  // ── Store inbound message (called by webhook) ──────────────────────
  async storeInbound(orgId: string, wabaId: string, rawMessage: any, toPhoneNumber?: string): Promise<MessageDocument> {
    const existing = await this.messageModel.findOne({
      metaMessageId: rawMessage.id,
    });
    if (existing) return existing; // idempotent

    const contentMap: any = {};
    const type = rawMessage.type as MessageType;

    if (rawMessage.text) contentMap.text = rawMessage.text.body;
    if (rawMessage.image) contentMap.mediaId = rawMessage.image.id;
    if (rawMessage.video) contentMap.mediaId = rawMessage.video.id;
    if (rawMessage.audio) contentMap.mediaId = rawMessage.audio.id;
    if (rawMessage.document) {
      contentMap.mediaId = rawMessage.document.id;
      contentMap.filename = rawMessage.document.filename;
      contentMap.mimeType = rawMessage.document.mime_type;
      contentMap.caption = rawMessage.document.caption;
    }
    if (rawMessage.location) contentMap.location = rawMessage.location;
    if (rawMessage.reaction) contentMap.reaction = rawMessage.reaction;
    if (rawMessage.sticker) contentMap.mediaId = rawMessage.sticker.id;

    // 24-hour conversation window
    const windowExpiry = new Date();
    windowExpiry.setHours(windowExpiry.getHours() + 24);

    return this.messageModel.create({
      organization: new Types.ObjectId(orgId),
      waba: new Types.ObjectId(wabaId),
      metaMessageId: rawMessage.id,
      from: rawMessage.from,
      to: toPhoneNumber || rawMessage.to || rawMessage.from,
      direction: MessageDirection.INBOUND,
      type,
      status: MessageStatus.DELIVERED,
      content: contentMap,
      conversationWindowExpiry: windowExpiry,
      deliveredAt: new Date(),
    });
  }

  // ── Update message status (called by webhook) ──────────────────────
  async updateStatus(
    metaMessageId: string,
    status: string,
    timestamp?: number,
    errorData?: any,
    orgId?: string,
  ): Promise<void> {
    const updateData: any = {};
    const ts = timestamp ? new Date(timestamp * 1000) : new Date();

    switch (status) {
      case 'sent':
        updateData.status = MessageStatus.SENT;
        updateData.sentAt = ts;
        break;
      case 'delivered':
        updateData.status = MessageStatus.DELIVERED;
        updateData.deliveredAt = ts;
        break;
      case 'read':
        updateData.status = MessageStatus.READ;
        updateData.readAt = ts;
        break;
      case 'failed': {
        updateData.status = MessageStatus.FAILED;
        updateData.failedAt = ts;
        const title = errorData?.title || 'Unknown error';
        const details = errorData?.error_data?.details;
        updateData.failureReason = details ? `${title} — ${details}` : title;

        // Refund credit and mark message as refunded (fire-and-forget, idempotent)
        if (orgId) {
          (async () => {
            try {
              await this.walletService.refundCredit(orgId, metaMessageId, errorData?.title || 'Delivery failed');
              await this.messageModel.findOneAndUpdate(
                { metaMessageId },
                { $set: { creditRefunded: true } },
              );
            } catch (err: any) {
              this.logger.warn(`Refund failed for ${metaMessageId}: ${err.message}`);
            }
          })();
        }
        break;
      }
    }

    await this.messageModel.findOneAndUpdate(
      { metaMessageId },
      { $set: updateData },
    );
  }

  // ── Look up a message by Meta's WAMID (used by webhook for orgId resolution) ─
  async findByMetaMessageId(metaMessageId: string): Promise<MessageDocument | null> {
    return this.messageModel.findOne({ metaMessageId }).select('organization').exec();
  }

  // ── List messages (conversation view) ─────────────────────────────
  async findAll(orgId: string, query: MessageQueryDto) {
    const filter: any = { organization: new Types.ObjectId(orgId) };
    if (query.phone) {
      filter.$or = [{ from: query.phone }, { to: query.phone }];
    }
    if (query.wabaId) {
      filter.waba = new Types.ObjectId(query.wabaId);
    }

    const page = query.page || 1;
    const limit = query.limit || 50;
    const skip = (page - 1) * limit;

    const [messages, total] = await Promise.all([
      this.messageModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.messageModel.countDocuments(filter),
    ]);

    return { data: messages, total, page, limit, pages: Math.ceil(total / limit) };
  }

  // ── Message history for the public API (X-API-Key) ────────────────
  async getHistory(orgId: string, query: MessageHistoryQueryDto) {
    const filter: any = { organization: new Types.ObjectId(orgId) };
    if (query.status) filter.status = query.status;
    if (query.direction) filter.direction = query.direction;
    if (query.phone) {
      const phones = MessagesService.phoneVariants(query.phone);
      filter.$or = [{ from: { $in: phones } }, { to: { $in: phones } }];
    }
    if (query.startDate || query.endDate) {
      filter.createdAt = {};
      if (query.startDate) filter.createdAt.$gte = new Date(query.startDate);
      if (query.endDate) filter.createdAt.$lte = new Date(query.endDate);
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 50;

    const [messages, total] = await Promise.all([
      this.messageModel
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.messageModel.countDocuments(filter),
    ]);

    return {
      data: messages.map((m) => MessagesService.toHistoryItem(m)),
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    };
  }

  // `messageId` is whatever the send endpoints returned: Meta's wamid, or our own _id when
  // Meta gave none.
  async getHistoryItem(orgId: string, messageId: string) {
    const organization = new Types.ObjectId(orgId);
    const message = await this.messageModel
      .findOne(
        /^[a-f\d]{24}$/i.test(messageId)
          ? { organization, _id: new Types.ObjectId(messageId) }
          : { organization, metaMessageId: messageId },
      )
      .lean()
      .exec();
    if (!message) throw new NotFoundException('Message not found');
    return MessagesService.toHistoryItem(message);
  }

  private static toHistoryItem(m: any) {
    return {
      messageId: m.metaMessageId || m._id.toString(),
      direction: m.direction,
      from: m.from,
      to: m.to,
      type: m.type,
      status: m.status,
      failureReason: m.failureReason ?? null,
      creditRefunded: m.creditRefunded ?? false,
      content: m.content ?? {},
      campaignId: m.campaign?.toString() ?? null,
      createdAt: m.createdAt,
      sentAt: m.sentAt ?? null,
      deliveredAt: m.deliveredAt ?? null,
      readAt: m.readAt ?? null,
      failedAt: m.failedAt ?? null,
    };
  }

  // Inbound numbers arrive from Meta as 91XXXXXXXXXX, while `to` is stored exactly as the caller
  // sent it, so one customer can appear in several forms.
  private static phoneVariants(phone: string): string[] {
    const digits = phone.replace(/\D/g, '');
    const local = /^91\d{10}$/.test(digits) ? digits.slice(2) : digits;
    if (local.length !== 10) return [digits, `+${digits}`];
    return [local, `91${local}`, `+91${local}`];
  }

  // ── Conversation threads (unique contacts) ─────────────────────────
  async getConversations(orgId: string, wabaId?: string) {
    const match: any = { organization: new Types.ObjectId(orgId) };
    if (wabaId) match.waba = new Types.ObjectId(wabaId);

    return this.messageModel.aggregate([
      { $match: match },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: {
            $cond: {
              if: { $eq: ['$direction', 'inbound'] },
              then: '$from',
              else: '$to',
            },
          },
          lastMessage: { $first: '$$ROOT' },
          unreadCount: {
            $sum: {
              $cond: [
                { $and: [
                  { $eq: ['$direction', 'inbound'] },
                  { $ne: ['$status', 'read'] },
                ]},
                1, 0,
              ],
            },
          },
          messageCount: { $sum: 1 },
        },
      },
      // ── Join contacts to get name, avatar, labels ──────────────────────
      {
        $lookup: {
          from: 'contacts',
          let: { phone: '$_id', org: new Types.ObjectId(orgId) },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$organization', '$$org'] },
                    { $eq: ['$phone', '$$phone'] },
                  ],
                },
              },
            },
            { $limit: 1 },
            { $project: { name: 1, avatar: 1, labels: 1, optedOut: 1 } },
          ],
          as: 'contactInfo',
        },
      },
      {
        $addFields: {
          contactName: { $ifNull: [{ $arrayElemAt: ['$contactInfo.name', 0] }, null] },
          contactAvatar: { $ifNull: [{ $arrayElemAt: ['$contactInfo.avatar', 0] }, null] },
          contactLabels: { $ifNull: [{ $arrayElemAt: ['$contactInfo.labels', 0] }, []] },
          optedOut: { $ifNull: [{ $arrayElemAt: ['$contactInfo.optedOut', 0] }, false] },
        },
      },
      { $unset: 'contactInfo' },
      { $sort: { 'lastMessage.createdAt': -1 } },
      { $limit: 100 },
    ]);
  }

  // ── Stats ──────────────────────────────────────────────────────────
  async getStats(orgId: string) {
    const orgFilter = { organization: new Types.ObjectId(orgId) };
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [total, todayCount, inbound, outbound, failed] = await Promise.all([
      this.messageModel.countDocuments(orgFilter),
      this.messageModel.countDocuments({ ...orgFilter, createdAt: { $gte: today } }),
      this.messageModel.countDocuments({ ...orgFilter, direction: MessageDirection.INBOUND }),
      this.messageModel.countDocuments({ ...orgFilter, direction: MessageDirection.OUTBOUND }),
      this.messageModel.countDocuments({ ...orgFilter, status: MessageStatus.FAILED }),
    ]);

    return { total, today: todayCount, inbound, outbound, failed };
  }

  // ── Find the most recent campaign that sent to a given phone ─────
  // Used by WebhookService to tag a new conversation with its origin campaign.
  async findCampaignByPhone(
    orgId: string,
    wabaId: string,
    phone: string,
  ): Promise<Types.ObjectId | null> {
    const msg = await this.messageModel
      .findOne({
        organization: new Types.ObjectId(orgId),
        waba:         new Types.ObjectId(wabaId),
        to:           phone,
        direction:    MessageDirection.OUTBOUND,
        campaign:     { $ne: null },
      })
      .sort({ createdAt: -1 })
      .select('campaign')
      .lean();

    return (msg?.campaign as Types.ObjectId) ?? null;
  }

  // ── Mark all inbound messages from a contact as read ──────────────
  async markConversationRead(
    orgId: string,
    phone: string,
  ): Promise<{ updated: number }> {
    // Normalize: strip leading country code 91 for 12-digit Indian numbers
    const normalized = /^91\d{10}$/.test(phone) ? phone.slice(2) : phone;

    const result = await this.messageModel.updateMany(
      {
        organization: new Types.ObjectId(orgId),
        $or: [{ from: phone }, { from: normalized }],
        direction: MessageDirection.INBOUND,
        status: { $ne: MessageStatus.READ },
      },
      { $set: { status: MessageStatus.READ, readAt: new Date() } },
    );
    return { updated: result.modifiedCount };
  }
}
