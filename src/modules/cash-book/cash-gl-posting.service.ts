/**
 * @file cash-gl-posting.service.ts
 * @description Posts cash movements to the general ledger via the category map.
 *
 * One `CashGlMapping` row per loại thu chi names the account that faces the
 * fund's own cash account:
 *
 *  - Phiếu thu (RECEIPT): debit the fund's GL account, credit the counter-account.
 *  - Phiếu chi (PAYMENT): debit the counter-account, credit the fund's GL account.
 *
 * Pointing a category at a revenue or expense account is what puts it in the
 * P&L — this is the same decision KiotViet exposes as "hạch toán vào kết quả
 * kinh doanh". A balance-sheet counter-account (debt, capital, loan) keeps the
 * movement off the income statement.
 *
 * When either side of the mapping is missing the movement is still recorded and
 * GL posting is SKIPPED, never guessed: a cashier is not blocked by an
 * incomplete chart of accounts, and {@link repost} fills the gap later.
 *
 * @module CashBook
 */
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CashCategory, CashTxnType, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { UpsertCashGlMappingDto } from './dto/upsert-cash-gl-mapping.dto';
import { toUtcDate, TxClient } from './cash-book.util';

/** Movement fields the poster needs; a subset of CashTransaction. */
export interface PostableMovement {
  id: string;
  code: string;
  type: CashTxnType;
  category: CashCategory;
  amount: Prisma.Decimal | number | string;
  txnDate: Date;
  note?: string | null;
  cashAccountId: string;
}

export const SOURCE_TYPE_CASH_TXN = 'cash_transaction';

@Injectable()
export class CashGlPostingService {
  constructor(private readonly prisma: PrismaService) {}
  /**
   * Writes the double entry for one movement and returns the journal id, or
   * null when the chart of accounts cannot express it yet.
   */
  async postMovement(
    tx: TxClient,
    tenantId: string,
    movement: PostableMovement,
  ): Promise<string | null> {
    const fund = await tx.cashAccount.findFirst({
      where: { id: movement.cashAccountId, tenantId },
      select: { glAccountId: true, code: true },
    });
    if (!fund?.glAccountId) return null;

    const mapping = await tx.cashGlMapping.findFirst({
      where: { tenantId, category: movement.category },
      select: { glAccountId: true },
    });
    if (!mapping) return null;

    const amount = new Prisma.Decimal(movement.amount);
    const [debitAccountId, creditAccountId] =
      movement.type === CashTxnType.RECEIPT
        ? [fund.glAccountId, mapping.glAccountId]
        : [mapping.glAccountId, fund.glAccountId];

    const entry = await tx.journalEntry.create({
      data: {
        tenantId,
        entryDate: toUtcDate(movement.txnDate),
        description: `${movement.code}${movement.note ? ` - ${movement.note}` : ''}`,
        sourceType: SOURCE_TYPE_CASH_TXN,
        sourceId: movement.id,
        lines: {
          create: [
            { accountId: debitAccountId, debit: amount, credit: 0 },
            { accountId: creditAccountId, debit: 0, credit: amount },
          ],
        },
      },
      select: { id: true },
    });

    return entry.id;
  }
  /**
   * One journal entry for both legs of a fund transfer: debit the receiving
   * fund's cash account, credit the paying one. No revenue or expense is
   * involved, which is why transfers can never reach the P&L.
   */
  async postTransfer(
    tx: TxClient,
    tenantId: string,
    outLeg: PostableMovement,
    inLeg: PostableMovement,
  ): Promise<string | null> {
    const funds = await tx.cashAccount.findMany({
      where: { tenantId, id: { in: [outLeg.cashAccountId, inLeg.cashAccountId] } },
      select: { id: true, glAccountId: true },
    });
    const from = funds.find((f) => f.id === outLeg.cashAccountId);
    const to = funds.find((f) => f.id === inLeg.cashAccountId);
    if (!from?.glAccountId || !to?.glAccountId) return null;

    const amount = new Prisma.Decimal(outLeg.amount);
    const entry = await tx.journalEntry.create({
      data: {
        tenantId,
        entryDate: toUtcDate(outLeg.txnDate),
        description: `Chuyển quỹ ${outLeg.code} → ${inLeg.code}`,
        sourceType: SOURCE_TYPE_CASH_TXN,
        sourceId: outLeg.id,
        lines: {
          create: [
            { accountId: to.glAccountId, debit: amount, credit: 0 },
            { accountId: from.glAccountId, debit: 0, credit: amount },
          ],
        },
      },
      select: { id: true },
    });

    return entry.id;
  }
  /**
   * Posts a movement that was recorded while its mapping was missing. Both legs
   * of a transfer are reposted together so they keep sharing one entry.
   */
  async repost(tenantId: string, txnId: string) {
    return this.prisma.runInTransaction(async (tx) => {
      const txn = await tx.cashTransaction.findFirst({ where: { id: txnId, tenantId } });
      if (!txn) throw new NotFoundException('Cash transaction not found');
      if (txn.journalEntryId) {
        throw new BadRequestException('Movement is already posted to the general ledger');
      }

      if (txn.transferGroupId) {
        const legs = await tx.cashTransaction.findMany({
          where: { tenantId, transferGroupId: txn.transferGroupId },
        });
        const outLeg = legs.find((leg) => leg.type === CashTxnType.PAYMENT);
        const inLeg = legs.find((leg) => leg.type === CashTxnType.RECEIPT);
        if (!outLeg || !inLeg) {
          throw new BadRequestException('Transfer group is incomplete');
        }
        const journalEntryId = await this.postTransfer(tx, tenantId, outLeg, inLeg);
        if (!journalEntryId) {
          throw new BadRequestException(
            'Both funds need a GL account before the transfer can be posted',
          );
        }
        await tx.cashTransaction.updateMany({
          where: { tenantId, transferGroupId: txn.transferGroupId },
          data: { journalEntryId },
        });
        return { journalEntryId, movements: legs.length };
      }

      const journalEntryId = await this.postMovement(tx, tenantId, txn);
      if (!journalEntryId) {
        throw new BadRequestException(
          `Cannot post ${txn.code}: the fund needs a GL account and category ` +
            `${txn.category} needs a mapping.`,
        );
      }
      await tx.cashTransaction.update({
        where: { id: txn.id },
        data: { journalEntryId },
      });
      return { journalEntryId, movements: 1 };
    });
  }
  /** Movements still waiting for a mapping, newest first. */
  async listUnposted(tenantId: string, page = 1, limit = 20) {
    const where = { tenantId, journalEntryId: null };
    const [data, total] = await Promise.all([
      this.prisma.cashTransaction.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { txnDate: 'desc' },
        select: {
          id: true,
          code: true,
          type: true,
          category: true,
          amount: true,
          txnDate: true,
          cashAccountId: true,
        },
      }),
      this.prisma.cashTransaction.count({ where }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async listMappings(tenantId: string) {
    return this.prisma.cashGlMapping.findMany({
      where: { tenantId },
      orderBy: { category: 'asc' },
      include: { glAccount: { select: { id: true, code: true, name: true } } },
    });
  }

  /** Creates or replaces the mapping for one category. */
  async upsertMapping(tenantId: string, dto: UpsertCashGlMappingDto) {
    const account = await this.prisma.glAccount.findFirst({
      where: { id: dto.glAccountId, tenantId },
      select: { id: true },
    });
    if (!account) throw new NotFoundException('GL account not found');

    // A transfer moves money between our own funds, so it can never be a P&L
    // line no matter what the caller asks for.
    const isTransfer =
      dto.category === CashCategory.TRANSFER_IN ||
      dto.category === CashCategory.TRANSFER_OUT;
    const affectsPandL = isTransfer ? false : (dto.affectsPandL ?? true);

    return this.prisma.cashGlMapping.upsert({
      where: { tenantId_category: { tenantId, category: dto.category } },
      update: { glAccountId: dto.glAccountId, affectsPandL },
      create: { tenantId, category: dto.category, glAccountId: dto.glAccountId, affectsPandL },
    });
  }
}
