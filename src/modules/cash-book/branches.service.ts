/**
 * @file branches.service.ts
 * @description Chi nhánh (branches): the places of business a movement can be
 * pinned to, so a shop manager sees only their own sổ quỹ and head office can
 * still consolidate.
 *
 * A branch is a reporting dimension only — balances live on funds, never on
 * branches, which keeps the arithmetic in one place.
 *
 * @module CashBook
 */
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { CreateBranchDto } from './dto/create-branch.dto';
import { UpdateBranchDto } from './dto/update-branch.dto';
import { QueryBranchDto } from './dto/query-branch.dto';
import { TxClient } from './cash-book.util';

@Injectable()
export class BranchesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreateBranchDto) {
    return this.prisma.runInTransaction(async (tx) => {
      if (dto.isDefault) await this.clearDefault(tx, tenantId);
      return tx.branch.create({
        data: {
          tenantId,
          code: dto.code,
          name: dto.name,
          address: dto.address,
          phone: dto.phone,
          isDefault: dto.isDefault ?? false,
        },
      });
    });
  }

  async findAll(tenantId: string, query: QueryBranchDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const where = {
      tenantId,
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
    };

    const [data, total] = await Promise.all([
      this.prisma.branch.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { code: 'asc' },
      }),
      this.prisma.branch.count({ where }),
    ]);

    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async findOne(tenantId: string, id: string) {
    const branch = await this.prisma.branch.findFirst({ where: { id, tenantId } });
    if (!branch) throw new NotFoundException('Branch not found');
    return branch;
  }

  async update(tenantId: string, id: string, dto: UpdateBranchDto) {
    await this.findOne(tenantId, id);
    return this.prisma.runInTransaction(async (tx) => {
      if (dto.isDefault) await this.clearDefault(tx, tenantId);
      return tx.branch.update({
        where: { id },
        data: {
          name: dto.name,
          address: dto.address,
          phone: dto.phone,
          isDefault: dto.isDefault,
          isActive: dto.isActive,
        },
      });
    });
  }

  /**
   * Deactivates a branch. Movements already pinned to it keep their reference,
   * so history stays readable; only new documents are blocked.
   */
  async deactivate(tenantId: string, id: string) {
    const branch = await this.findOne(tenantId, id);
    if (branch.isDefault) {
      throw new BadRequestException('Set another branch as default before deactivating this one');
    }
    return this.prisma.branch.update({ where: { id }, data: { isActive: false } });
  }

  private async clearDefault(tx: TxClient, tenantId: string): Promise<void> {
    await tx.branch.updateMany({
      where: { tenantId, isDefault: true },
      data: { isDefault: false },
    });
  }
}
