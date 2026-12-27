import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class BankAccountsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: { accountNumber: string; bankName: string; accountHolder: string }) {
    return this.prisma.bankAccount.create({
      data: { tenantId, ...dto },
    });
  }

  async findAll(tenantId: string) {
    return this.prisma.bankAccount.findMany({
      where: { tenantId, isActive: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(tenantId: string, id: string) {
    const ba = await this.prisma.bankAccount.findFirst({ where: { id, tenantId } });
    if (!ba) throw new NotFoundException('Bank account not found');
    return ba;
  }

  async update(tenantId: string, id: string, dto: Partial<{ accountNumber: string; bankName: string; accountHolder: string; isActive: boolean }>) {
    await this.findOne(tenantId, id);
    return this.prisma.bankAccount.update({ where: { id }, data: dto });
  }
}