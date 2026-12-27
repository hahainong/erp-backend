/**
 * @file accounting-periods.service.ts
 * @description Chốt sổ — period lock for the cash book.
 *
 * A period row marks a date range OPEN or CLOSED. While a range is CLOSED
 * nothing may be posted, voided or back-dated into it; corrections go into the
 * next open period. The absence of a row means the range is open, so existing
 * tenants keep working exactly as before until someone closes a month.
 *
 * @module CashBook
 */
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccountingPeriodStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CreateAccountingPeriodDto } from './dto/create-accounting-period.dto';
import { QueryAccountingPeriodDto } from './dto/query-accounting-period.dto';
import { toUtcDate, TxClient } from './cash-book.util';

@Injectable()
export class AccountingPeriodsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Throws if `date` falls inside a closed period. Takes an explicit client so
   * callers can check inside the transaction that is about to write.
   */
  async assertOpen(
    client: TxClient | PrismaService,
    tenantId: string,
    date: Date,
    action = 'post',
  ): Promise<void> {
    const day = toUtcDate(date);
    const closed = await client.accountingPeriod.findFirst({
      where: {
        tenantId,
        status: AccountingPeriodStatus.CLOSED,
        periodStart: { lte: day },
        periodEnd: { gte: day },
      },
      select: { name: true, periodStart: true, periodEnd: true },
    });
    if (closed) {
      throw new ConflictException(
        `Cannot ${action} on ${day.toISOString().slice(0, 10)}: accounting period ` +
          `"${closed.name}" is closed (đã chốt sổ). Record the correction in an open period.`,
      );
    }
  }
  async create(tenantId: string, dto: CreateAccountingPeriodDto) {
    const periodStart = toUtcDate(new Date(dto.periodStart));
    const periodEnd = toUtcDate(new Date(dto.periodEnd));
    if (periodEnd < periodStart) {
      throw new BadRequestException('periodEnd must not be earlier than periodStart');
    }

    const overlap = await this.prisma.accountingPeriod.findFirst({
      where: {
        tenantId,
        periodStart: { lte: periodEnd },
        periodEnd: { gte: periodStart },
      },
      select: { id: true, name: true },
    });
    if (overlap) {
      throw new ConflictException(
        `Period overlaps existing period "${overlap.name}". Periods must not overlap.`,
      );
    }

    return this.prisma.accountingPeriod.create({
      data: {
        tenantId,
        name: dto.name,
        periodStart,
        periodEnd,
        note: dto.note,
      },
    });
  }

  async findAll(tenantId: string, query: QueryAccountingPeriodDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const where = { tenantId, ...(query.status ? { status: query.status } : {}) };

    const [data, total] = await Promise.all([
      this.prisma.accountingPeriod.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { periodStart: 'desc' },
      }),
      this.prisma.accountingPeriod.count({ where }),
    ]);

    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }
  async findOne(tenantId: string, id: string) {
    const period = await this.prisma.accountingPeriod.findFirst({
      where: { id, tenantId },
    });
    if (!period) throw new NotFoundException('Accounting period not found');
    return period;
  }

  /**
   * Closes the period (chốt sổ). Idempotence is deliberately not offered:
   * closing twice is a sign the caller lost track of state.
   */
  async close(tenantId: string, id: string, userId: string, note?: string) {
    const period = await this.findOne(tenantId, id);
    if (period.status === AccountingPeriodStatus.CLOSED) {
      throw new BadRequestException('Accounting period is already closed');
    }
    return this.prisma.accountingPeriod.update({
      where: { id },
      data: {
        status: AccountingPeriodStatus.CLOSED,
        closedAt: new Date(),
        closedBy: userId,
        note: note ?? period.note,
      },
    });
  }

  /**
   * Reopens a closed period. Kept as an explicit, separately permissioned
   * action because it makes previously frozen figures editable again.
   */
  async reopen(tenantId: string, id: string, note?: string) {
    const period = await this.findOne(tenantId, id);
    if (period.status === AccountingPeriodStatus.OPEN) {
      throw new BadRequestException('Accounting period is already open');
    }
    return this.prisma.accountingPeriod.update({
      where: { id },
      data: {
        status: AccountingPeriodStatus.OPEN,
        closedAt: null,
        closedBy: null,
        note: note ?? period.note,
      },
    });
  }
}
