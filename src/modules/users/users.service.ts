import { CreateUserDto, UpdateUserDto } from './dto/user.dto';

// ─────────────────────────────────────────────────────────────────────────────
// src/modules/users/users.service.ts
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import * as bcrypt from 'bcrypt';

const SAFE_SELECT = {
  id: true, email: true, firstName: true, lastName: true,
  isActive: true, createdAt: true, tenantId: true,
  roles: { select: { role: { select: { id: true, name: true } } } },
};

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, dto: CreateUserDto) {
    const exists = await this.prisma.user.findUnique({
      where: { tenantId_email: { tenantId, email: dto.email } },
    });
    if (exists) throw new ConflictException('Email already registered');

    const passwordHash = await bcrypt.hash(dto.password, 12);
    const roleIds = dto.roleIds ?? [];

    return this.prisma.user.create({
      data: {
        tenantId, email: dto.email, firstName: dto.firstName,
        lastName: dto.lastName, passwordHash,
        roles: roleIds.length
          ? { create: roleIds.map((roleId) => ({ roleId })) }
          : undefined,
      },
      select: SAFE_SELECT,
    });
  }

  async findAll(tenantId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        where: { tenantId },
        skip, take: limit,
        orderBy: { createdAt: 'desc' },
        select: SAFE_SELECT,
      }),
      this.prisma.user.count({ where: { tenantId } }),
    ]);
    return { data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async findOne(tenantId: string, id: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, tenantId },
      select: SAFE_SELECT,
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async update(tenantId: string, id: string, dto: UpdateUserDto) {
    await this.findOne(tenantId, id);
    const data: any = { ...dto };
    if (dto.password) {
      data.passwordHash = await bcrypt.hash(dto.password, 12);
      delete data.password;
    }
    if (dto.roleIds !== undefined) {
      // Replace all roles atomically
      await this.prisma.userRole.deleteMany({ where: { userId: id } });
      data.roles = {
        create: dto.roleIds.map((roleId) => ({ roleId })),
      };
      delete data.roleIds;
    }
    return this.prisma.user.update({ where: { id }, data, select: SAFE_SELECT });
  }

  async deactivate(tenantId: string, id: string) {
    await this.findOne(tenantId, id);
    return this.prisma.user.update({
      where: { id }, data: { isActive: false }, select: SAFE_SELECT,
    });
  }
}
