/**
 * @file debt-netting.service.ts
 * @description Controlled debt netting (cấn trừ công nợ) for dual-role
 * partners.
 *
 * Netting is the ONLY operation allowed to offset a receivable against a
 * payable, and it does so explicitly: one `debt_netting_records` row plus TWO
 * ledger entries (one per direction), all inside a single transaction that
 * holds the partner row lock.
 *
 * Guarantees:
 *  - amount <= min(receivable, payable) at the moment of the lock;
 *  - two concurrent requests are serialised by `SELECT … FOR UPDATE`, so the
 *    second one re-reads the balance the first one left behind and is rejected
 *    if it no longer fits — the total netted can never exceed the balance;
 *  - a netting record is never deleted: cancelling flips the status and posts
 *    two REVERSING entries, so the balances return to where they were.
 *
 * @module Partners
 */
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DebtNettingStatus,
  LedgerDirection,
  LedgerSourceType,
  PartnerStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import {
  PartnerBalances,
  PartnerLedgerService,
  TxClient,
} from './partner-ledger.service';
import {
  CreateDebtNettingDto,
  QueryDebtNettingDto,
} from './dto/debt-netting.dto';
import { RequestUser } from './partners.service';

const ZERO = new Prisma.Decimal(0);

@Injectable()
export class DebtNettingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PartnerLedgerService,
  ) {}

  /**
   * Netting is symmetric, so `receivableAmountUsed` and `payableAmountUsed`
   * must agree. `amount` is the shorthand for both.
   */
  private resolveAmount(dto: CreateDebtNettingDto): Prisma.Decimal {
    const { amount, receivableAmountUsed, payableAmountUsed } = dto;

    if (amount === undefined &&
        receivableAmountUsed === undefined &&
        payableAmountUsed === undefined) {
      throw new BadRequestException(
        'Provide amount, or receivableAmountUsed and payableAmountUsed',
      );
    }

    const candidates = [amount, receivableAmountUsed, payableAmountUsed]
      .filter((value): value is number => value !== undefined)
      .map((value) => new Prisma.Decimal(value));

    const first = candidates[0];
    if (candidates.some((value) => !value.equals(first))) {
      throw new BadRequestException(
        'amount, receivableAmountUsed and payableAmountUsed must be equal: ' +
          'netting removes the same figure from both balances',
      );
    }

    if (first.lessThanOrEqualTo(ZERO)) {
      throw new BadRequestException('Netting amount must be greater than zero');
    }

    return first;
  }

  /**
   * `POST /partners/:id/debt-netting` — requires `debt_netting:manage`.
   */
  async create(
    tenantId: string,
    partnerId: string,
    dto: CreateDebtNettingDto,
    user: RequestUser,
  ) {
    const amount = this.resolveAmount(dto);

    return this.prisma.runInTransaction(async (tx) => {
      // Serialisation point: a second netting request for the same partner
      // waits here, then re-reads the balances below.
      await this.ledger.lockPartner(tx, tenantId, partnerId);

      const partner = await tx.partner.findFirst({
        where: { id: partnerId, tenantId },
      });
      if (!partner) throw new NotFoundException('Partner not found');

      if (!partner.isCustomer || !partner.isSupplier) {
        throw new BadRequestException(
          'Debt netting requires a dual-role partner: both isCustomer and isSupplier must be true',
        );
      }
      if (partner.status !== PartnerStatus.ACTIVE) {
        throw new BadRequestException('Cannot net debt for an inactive partner');
      }

      const before = await this.ledger.getBalances(tenantId, partnerId, tx);
      const available = Prisma.Decimal.min(before.receivable, before.payable);

      if (available.lessThanOrEqualTo(ZERO)) {
        throw new BadRequestException(
          `Nothing to net: the partner must owe and be owed at the same time ` +
            `(receivable ${before.receivable.toFixed(4)}, payable ${before.payable.toFixed(4)})`,
        );
      }
      if (amount.greaterThan(available)) {
        throw new BadRequestException(
          `Netting amount ${amount.toFixed(4)} exceeds the nettable balance ${available.toFixed(4)} ` +
            `(receivable ${before.receivable.toFixed(4)}, payable ${before.payable.toFixed(4)})`,
        );
      }

      return this.postNetting(tx, tenantId, partnerId, amount, dto, user, before);
    });
  }

  /** Writes the record + the two offsetting entries. Assumes the row lock. */
  private async postNetting(
    tx: TxClient,
    tenantId: string,
    partnerId: string,
    amount: Prisma.Decimal,
    dto: CreateDebtNettingDto,
    user: RequestUser,
    before: PartnerBalances,
  ) {
    const record = await tx.debtNettingRecord.create({
      data: {
        tenantId,
        partnerId,
        receivableAmountUsed: amount,
        payableAmountUsed: amount,
        nettingAmount: amount,
        status: DebtNettingStatus.CONFIRMED,
        confirmedBy: user.userId,
        confirmedAt: new Date(),
        attachmentUrl: dto.attachmentUrl ?? null,
        createdBy: user.userId,
      },
    });

    const note = dto.note ?? `Cấn trừ công nợ #${record.id}`;

    // Both entries are negative: each balance shrinks by the netted figure.
    // They share `sourceId = record.id` so the pair is always traceable.
    for (const direction of [
      LedgerDirection.RECEIVABLE,
      LedgerDirection.PAYABLE,
    ]) {
      await this.ledger.postEntry(tx, {
        tenantId,
        partnerId,
        direction,
        sourceType: LedgerSourceType.NETTING,
        sourceId: record.id,
        amount: amount.negated(),
        note,
        createdBy: user.userId,
      });
    }

    const after = await this.ledger.getBalances(tenantId, partnerId, tx);

    return {
      netting: record,
      balancesBefore: before,
      balances: after,
    };
  }

  /**
   * `POST /debt-netting/:id/cancel` — requires `debt_netting:manage`.
   *
   * Never deletes anything: the record is flagged CANCELLED and two REVERSING
   * ledger entries put both balances back exactly where they were.
   */
  async cancel(tenantId: string, id: string, user: RequestUser) {
    return this.prisma.runInTransaction(async (tx) => {
      const record = await tx.debtNettingRecord.findFirst({
        where: { id, tenantId },
      });
      if (!record) throw new NotFoundException('Debt netting record not found');

      if (record.status === DebtNettingStatus.CANCELLED) {
        throw new BadRequestException(
          'This netting record has already been cancelled',
        );
      }
      if (record.status !== DebtNettingStatus.CONFIRMED) {
        throw new BadRequestException(
          `Cannot cancel a netting record in status ${record.status}`,
        );
      }

      await this.ledger.lockPartner(tx, tenantId, record.partnerId);

      const updated = await tx.debtNettingRecord.update({
        where: { id },
        data: { status: DebtNettingStatus.CANCELLED },
      });

      const note = `Đảo ngược cấn trừ #${record.id}`;

      // Positive amounts: the exact figures the netting removed are restored.
      await this.ledger.postEntry(tx, {
        tenantId,
        partnerId: record.partnerId,
        direction: LedgerDirection.RECEIVABLE,
        sourceType: LedgerSourceType.NETTING,
        sourceId: record.id,
        amount: record.receivableAmountUsed,
        note,
        createdBy: user.userId,
      });
      await this.ledger.postEntry(tx, {
        tenantId,
        partnerId: record.partnerId,
        direction: LedgerDirection.PAYABLE,
        sourceType: LedgerSourceType.NETTING,
        sourceId: record.id,
        amount: record.payableAmountUsed,
        note,
        createdBy: user.userId,
      });

      return {
        netting: updated,
        balances: await this.ledger.getBalances(tenantId, record.partnerId, tx),
      };
    });
  }

  /** Requirement 6 — netting report by date range / performer. */
  async findAll(tenantId: string, query: QueryDebtNettingDto) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const skip = (page - 1) * limit;

    const where: Prisma.DebtNettingRecordWhereInput = { tenantId };
    if (query.partnerId) where.partnerId = query.partnerId;
    if (query.createdBy) where.createdBy = query.createdBy;
    if (query.status) where.status = query.status;
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.createdAt.lte = new Date(query.dateTo);
    }

    const [data, total] = await Promise.all([
      this.prisma.debtNettingRecord.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          partner: { select: { id: true, code: true, name: true } },
        },
      }),
      this.prisma.debtNettingRecord.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, pages: Math.ceil(total / limit) },
    };
  }

  async findOne(tenantId: string, id: string) {
    const record = await this.prisma.debtNettingRecord.findFirst({
      where: { id, tenantId },
      include: {
        partner: { select: { id: true, code: true, name: true } },
      },
    });

    if (!record) throw new NotFoundException('Debt netting record not found');

    // The two (or four, once cancelled) entries this record produced.
    const entries = await this.prisma.partnerLedgerEntry.findMany({
      where: {
        tenantId,
        sourceType: LedgerSourceType.NETTING,
        sourceId: id,
      },
      orderBy: { createdAt: 'asc' },
    });

    return { ...record, ledgerEntries: entries };
  }
}
