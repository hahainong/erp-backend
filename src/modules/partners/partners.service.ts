/**
 * @file partners.service.ts
 * @description Dual-role Partner master data (Đối tác vừa là Nhà cung cấp
 * vừa là Khách hàng).
 *
 * A Partner is the unified counterparty identity. `isCustomer` and
 * `isSupplier` are INDEPENDENT flags — both may be true.
 *
 * Relationship with the legacy tables: `customers` and `suppliers` are kept
 * exactly as they were (Sales/Purchasing/Cash FKs are untouched) and gain a
 * nullable `partner_id` pointer. This service keeps the two in step:
 *  - creating a partner with a role provisions the matching legacy row, so
 *    Sales/Purchasing can immediately use it;
 *  - `link()` attaches EXISTING legacy rows to one partner — that is how a
 *    separate customer and supplier become a single dual-role counterparty.
 *
 * Debt balances live in `partner_ledger_entries` only; this service never
 * writes them itself, it always goes through {@link PartnerLedgerService}.
 *
 * @module Partners
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PartnerStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import {
  PartnerLedgerService,
  TxClient,
} from './partner-ledger.service';
import { CreatePartnerDto, UpdatePartnerDto } from './dto/partner.dto';
import { QueryPartnerDto } from './dto/query-partner.dto';
import { LinkPartnerDto } from './dto/link-partner.dto';
import { QueryLedgerEntryDto } from './dto/query-ledger-entry.dto';

/** Shape of `request.user` produced by `JwtStrategy.validate`. */
export interface RequestUser {
  userId: string;
  email?: string;
  tenantId: string;
  roles: string[];
  permissions: string[];
}

const ZERO = new Prisma.Decimal(0);

@Injectable()
export class PartnersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: PartnerLedgerService,
  ) {}

  // ── Authorization helpers ─────────────────────────────────────────────────

  /**
   * Role-based visibility: seeing a partner inherits the permissions of the
   * roles it holds, so a DUAL-ROLE partner needs BOTH `customer:read` and
   * `supplier:read`.
   *
   * `PermissionsGuard` can only express AND over a fixed list, and the list
   * here depends on the row being read, so the check happens in the service.
   */
  assertRoleVisibility(
    user: RequestUser,
    partner: { isCustomer: boolean; isSupplier: boolean },
  ): void {
    if (user.roles?.includes('super_admin')) return;

    const permissions = user.permissions ?? [];
    const missing: string[] = [];

    if (partner.isCustomer && !permissions.includes('customer:read')) {
      missing.push('customer:read');
    }
    if (partner.isSupplier && !permissions.includes('supplier:read')) {
      missing.push('supplier:read');
    }

    if (missing.length > 0) {
      throw new ForbiddenException(
        `Missing required permissions: ${missing.join(', ')}`,
      );
    }
  }

  /** Same rule as {@link assertRoleVisibility}, pushed into the WHERE clause. */
  private visibilityFilter(user: RequestUser): Prisma.PartnerWhereInput {
    if (user.roles?.includes('super_admin')) return {};

    const permissions = user.permissions ?? [];
    const filter: Prisma.PartnerWhereInput = {};

    if (!permissions.includes('customer:read')) filter.isCustomer = false;
    if (!permissions.includes('supplier:read')) filter.isSupplier = false;

    return filter;
  }

  // ── Create ────────────────────────────────────────────────────────────────

  /**
   * `KH-` customer only, `NCC-` supplier only, `DT-` dual role.
   * Sequential per tenant, mirroring the `PT-`/`PC-` scheme of
   * `cash_transactions`.
   */
  private async generateCode(
    tx: TxClient,
    tenantId: string,
    isCustomer: boolean,
    isSupplier: boolean,
  ): Promise<string> {
    const prefix =
      isCustomer && isSupplier ? 'DT' : isSupplier ? 'NCC' : 'KH';

    const last = await tx.partner.findFirst({
      where: { tenantId, code: { startsWith: `${prefix}-` } },
      orderBy: { code: 'desc' },
      select: { code: true },
    });

    const parsed = last
      ? Number.parseInt(last.code.slice(prefix.length + 1), 10)
      : 0;
    const next = (Number.isNaN(parsed) ? 0 : parsed) + 1;

    return `${prefix}-${String(next).padStart(6, '0')}`;
  }

  async create(tenantId: string, dto: CreatePartnerDto, createdBy: string) {
    // Auto-generated codes are read-then-written, so a concurrent create can
    // lose the unique race. Retry the whole transaction in that case; an
    // explicit code is the caller's problem and fails fast.
    const attempts = dto.code ? 1 : 3;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this.createOnce(tenantId, dto, createdBy);
      } catch (error) {
        const isDuplicateCode =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002';

        if (!isDuplicateCode) throw error;
        if (attempt === attempts) {
          throw new ConflictException(
            `Partner code ${dto.code ?? '(auto-generated)'} already exists`,
          );
        }
      }
    }

    /* istanbul ignore next — unreachable, the loop either returns or throws */
    throw new ConflictException('Partner code already exists');
  }

  private createOnce(
    tenantId: string,
    dto: CreatePartnerDto,
    _createdBy: string,
  ) {
    const isCustomer = dto.isCustomer ?? false;
    const isSupplier = dto.isSupplier ?? false;

    if (!isCustomer && !isSupplier) {
      throw new BadRequestException(
        'A partner must hold at least one role: set isCustomer and/or isSupplier',
      );
    }

    return this.prisma.runInTransaction(async (tx) => {
      const code =
        dto.code ??
        (await this.generateCode(tx, tenantId, isCustomer, isSupplier));

      const partner = await tx.partner.create({
        data: {
          tenantId,
          code,
          name: dto.name,
          taxCode: dto.taxCode ?? null,
          phone: dto.phone ?? null,
          address: dto.address ?? null,
          isCustomer,
          isSupplier,
          customerGroupId: dto.customerGroupId ?? null,
          supplierGroupId: dto.supplierGroupId ?? null,
          status: dto.status ?? PartnerStatus.ACTIVE,
        },
      });

      // Provision the legacy rows so Sales/Purchasing can use the partner at
      // once — their FKs still point at `customers`/`suppliers`.
      await this.syncLegacyRows(tx, tenantId, partner);

      return this.findOne(tenantId, partner.id, undefined, tx);
    });
  }

  /**
   * Keeps the legacy `customers` / `suppliers` rows in step with the partner.
   *
   * Never deletes: dropping a role only deactivates the legacy row, because
   * `sales_invoices.customer_id` and friends still reference it.
   */
  private async syncLegacyRows(
    tx: TxClient,
    tenantId: string,
    partner: {
      id: string;
      name: string;
      phone: string | null;
      address: string | null;
      isCustomer: boolean;
      isSupplier: boolean;
      status: PartnerStatus;
    },
  ): Promise<void> {
    const isActive = partner.status === PartnerStatus.ACTIVE;
    const shared = {
      name: partner.name,
      phone: partner.phone,
      address: partner.address,
    };

    const [customer, supplier] = await Promise.all([
      tx.customer.findFirst({ where: { partnerId: partner.id, tenantId } }),
      tx.supplier.findFirst({ where: { partnerId: partner.id, tenantId } }),
    ]);

    if (partner.isCustomer) {
      await (customer
        ? tx.customer.update({
            where: { id: customer.id },
            data: { ...shared, isActive },
          })
        : tx.customer.create({
            data: { ...shared, tenantId, partnerId: partner.id, isActive },
          }));
    } else if (customer?.isActive) {
      await tx.customer.update({
        where: { id: customer.id },
        data: { isActive: false },
      });
    }

    if (partner.isSupplier) {
      await (supplier
        ? tx.supplier.update({
            where: { id: supplier.id },
            data: { ...shared, isActive },
          })
        : tx.supplier.create({
            data: { ...shared, tenantId, partnerId: partner.id, isActive },
          }));
    } else if (supplier?.isActive) {
      await tx.supplier.update({
        where: { id: supplier.id },
        data: { isActive: false },
      });
    }
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  async findAll(tenantId: string, query: QueryPartnerDto, user: RequestUser) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 20;
    const skip = (page - 1) * limit;

    const where: Prisma.PartnerWhereInput = {
      tenantId,
      ...this.visibilityFilter(user),
    };

    if (query.status) where.status = query.status;
    if (query.dualRole) {
      where.isCustomer = true;
      where.isSupplier = true;
    } else {
      if (query.isCustomer !== undefined) where.isCustomer = query.isCustomer;
      if (query.isSupplier !== undefined) where.isSupplier = query.isSupplier;
    }
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
        { taxCode: { contains: query.search, mode: 'insensitive' } },
        { phone: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.partner.findMany({
        where,
        skip,
        take: limit,
        orderBy: { code: 'asc' },
        include: {
          customer: { select: { id: true } },
          supplier: { select: { id: true } },
        },
      }),
      this.prisma.partner.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, pages: Math.ceil(total / limit) },
    };
  }

  /**
   * @param user omit for internal calls that have already authorized the
   *   caller (e.g. the row this service just created).
   */
  async findOne(
    tenantId: string,
    id: string,
    user?: RequestUser,
    client: TxClient | PrismaService = this.prisma,
  ) {
    const partner = await client.partner.findFirst({
      where: { id, tenantId },
      include: {
        customer: { select: { id: true, isActive: true } },
        supplier: { select: { id: true, isActive: true } },
      },
    });

    if (!partner) throw new NotFoundException('Partner not found');
    if (user) this.assertRoleVisibility(user, partner);

    return partner;
  }

  /**
   * The debt lookup of requirement 2: TWO separate balances, deliberately not
   * combined into a single "net" figure. `nettableAmount` is the ceiling for a
   * netting request, not a balance.
   */
  async getDebtSummary(tenantId: string, id: string, user?: RequestUser) {
    const partner = await this.findOne(tenantId, id, user);
    const balances = await this.ledger.getBalances(tenantId, id);

    const nettable =
      partner.isCustomer && partner.isSupplier
        ? Prisma.Decimal.min(
            Prisma.Decimal.max(balances.receivable, ZERO),
            Prisma.Decimal.max(balances.payable, ZERO),
          )
        : ZERO;

    return {
      partnerId: partner.id,
      code: partner.code,
      name: partner.name,
      isCustomer: partner.isCustomer,
      isSupplier: partner.isSupplier,
      receivableBalance: balances.receivable,
      payableBalance: balances.payable,
      nettableAmount: nettable,
    };
  }

  /** Requirement 6 — ledger report scoped to one partner. */
  async getLedgerEntries(
    tenantId: string,
    id: string,
    query: QueryLedgerEntryDto,
    user?: RequestUser,
  ) {
    await this.findOne(tenantId, id, user);
    return this.ledger.findEntries(tenantId, { ...query, partnerId: id });
  }

  // ── Update ────────────────────────────────────────────────────────────────

  /**
   * Requirement 1 — a role may only be dropped when the corresponding balance
   * is settled. The check reads the ledger while holding the partner row lock,
   * so an invoice being posted concurrently cannot slip past it.
   *
   * Stricter than "> 0" on purpose: a NEGATIVE balance is an unsettled advance
   * (customer prepayment / supplier credit) and equally must not be orphaned.
   */
  private async assertRoleRemovalAllowed(
    tx: TxClient,
    tenantId: string,
    partnerId: string,
    current: { isCustomer: boolean; isSupplier: boolean },
    next: { isCustomer: boolean; isSupplier: boolean },
  ): Promise<void> {
    const droppingCustomer = current.isCustomer && !next.isCustomer;
    const droppingSupplier = current.isSupplier && !next.isSupplier;

    if (!droppingCustomer && !droppingSupplier) return;

    const balances = await this.ledger.getBalances(tenantId, partnerId, tx);

    if (droppingCustomer && !balances.receivable.isZero()) {
      throw new BadRequestException(
        `Cannot clear isCustomer: partner still has an unsettled receivable balance of ${balances.receivable.toFixed(4)}. ` +
          'Collect it, net it off, or post an adjustment entry first.',
      );
    }
    if (droppingSupplier && !balances.payable.isZero()) {
      throw new BadRequestException(
        `Cannot clear isSupplier: partner still has an unsettled payable balance of ${balances.payable.toFixed(4)}. ` +
          'Pay it, net it off, or post an adjustment entry first.',
      );
    }
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdatePartnerDto,
    user?: RequestUser,
  ) {
    return this.prisma.runInTransaction(async (tx) => {
      await this.ledger.lockPartner(tx, tenantId, id);

      const current = await tx.partner.findFirst({ where: { id, tenantId } });
      if (!current) throw new NotFoundException('Partner not found');
      if (user) this.assertRoleVisibility(user, current);

      const next = {
        isCustomer: dto.isCustomer ?? current.isCustomer,
        isSupplier: dto.isSupplier ?? current.isSupplier,
      };

      if (!next.isCustomer && !next.isSupplier) {
        throw new BadRequestException(
          'A partner must keep at least one role: isCustomer and/or isSupplier',
        );
      }

      await this.assertRoleRemovalAllowed(tx, tenantId, id, current, next);

      const updated = await tx.partner.update({
        where: { id },
        data: {
          ...(dto.code !== undefined && { code: dto.code }),
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.taxCode !== undefined && { taxCode: dto.taxCode }),
          ...(dto.phone !== undefined && { phone: dto.phone }),
          ...(dto.address !== undefined && { address: dto.address }),
          ...(dto.customerGroupId !== undefined && {
            customerGroupId: dto.customerGroupId,
          }),
          ...(dto.supplierGroupId !== undefined && {
            supplierGroupId: dto.supplierGroupId,
          }),
          ...(dto.status !== undefined && { status: dto.status }),
          isCustomer: next.isCustomer,
          isSupplier: next.isSupplier,
        },
      });

      await this.syncLegacyRows(tx, tenantId, updated);

      return this.findOne(tenantId, id, undefined, tx);
    });
  }

  /**
   * Soft delete — sets `status = INACTIVE` and deactivates the legacy rows.
   * Rows are never physically deleted: the ledger FK is `ON DELETE RESTRICT`
   * and Sales/Purchasing documents still point at the legacy rows.
   *
   * Refuses while any debt is outstanding, in either direction.
   */
  async remove(tenantId: string, id: string, user?: RequestUser) {
    return this.prisma.runInTransaction(async (tx) => {
      await this.ledger.lockPartner(tx, tenantId, id);

      const partner = await tx.partner.findFirst({ where: { id, tenantId } });
      if (!partner) throw new NotFoundException('Partner not found');
      if (user) this.assertRoleVisibility(user, partner);

      const balances = await this.ledger.getBalances(tenantId, id, tx);
      if (!balances.receivable.isZero() || !balances.payable.isZero()) {
        throw new BadRequestException(
          `Cannot deactivate a partner with outstanding debt (receivable ${balances.receivable.toFixed(4)}, ` +
            `payable ${balances.payable.toFixed(4)}). Settle both balances first.`,
        );
      }

      const updated = await tx.partner.update({
        where: { id },
        data: { status: PartnerStatus.INACTIVE },
      });

      await this.syncLegacyRows(tx, tenantId, updated);

      return updated;
    });
  }

  // ── Link (merge a customer + a supplier into one identity) ────────────────

  /**
   * Detaches a legacy row from the partner it currently belongs to.
   *
   * The migration back-filled one partner per legacy row, so the normal merge
   * path is "absorb the auto-created partner". That is only safe while the
   * source partner has NO debt history — ledger entries are append-only and
   * cannot be moved, so a partner with history must be settled first.
   *
   * @returns the id of the absorbed (tombstoned) partner, if any.
   */
  private async releaseSourcePartner(
    tx: TxClient,
    tenantId: string,
    sourcePartnerId: string,
    side: 'customer' | 'supplier',
  ): Promise<string> {
    const [entries, nettings] = await Promise.all([
      tx.partnerLedgerEntry.count({
        where: { tenantId, partnerId: sourcePartnerId },
      }),
      tx.debtNettingRecord.count({
        where: { tenantId, partnerId: sourcePartnerId },
      }),
    ]);

    if (entries > 0 || nettings > 0) {
      throw new ConflictException(
        `This ${side} already belongs to partner ${sourcePartnerId}, which holds ${entries} ledger ` +
          `entries and ${nettings} netting records. Debt history is append-only and cannot be moved: ` +
          'settle that partner to a zero balance first, or keep the two partners separate.',
      );
    }

    await tx.partner.update({
      where: { id: sourcePartnerId },
      data: {
        status: PartnerStatus.INACTIVE,
        ...(side === 'customer' ? { isCustomer: false } : { isSupplier: false }),
      },
    });

    return sourcePartnerId;
  }

  /**
   * `POST /partners/:id/link` — the explicit operator action that turns a
   * separate customer and supplier into ONE dual-role partner.
   *
   * Only re-points `customers.partner_id` / `suppliers.partner_id` and raises
   * the role flags; the legacy rows' own fields are left untouched so no
   * Sales/Purchasing document changes meaning.
   */
  async link(
    tenantId: string,
    id: string,
    dto: LinkPartnerDto,
    user?: RequestUser,
  ) {
    if (!dto.customerId && !dto.supplierId) {
      throw new BadRequestException(
        'Provide customerId and/or supplierId to link',
      );
    }

    return this.prisma.runInTransaction(async (tx) => {
      await this.ledger.lockPartner(tx, tenantId, id);

      const partner = await tx.partner.findFirst({ where: { id, tenantId } });
      if (!partner) throw new NotFoundException('Partner not found');
      if (user) this.assertRoleVisibility(user, partner);

      const absorbed: string[] = [];
      const next = {
        isCustomer: partner.isCustomer,
        isSupplier: partner.isSupplier,
      };

      if (dto.customerId) {
        const customer = await tx.customer.findFirst({
          where: { id: dto.customerId, tenantId },
        });
        if (!customer) throw new NotFoundException('Customer not found');

        if (customer.partnerId !== id) {
          const owned = await tx.customer.findFirst({
            where: { tenantId, partnerId: id },
          });
          if (owned) {
            throw new ConflictException(
              `Partner already has customer ${owned.id} linked. A partner maps to at most one customers row.`,
            );
          }
          if (customer.partnerId) {
            absorbed.push(
              await this.releaseSourcePartner(
                tx,
                tenantId,
                customer.partnerId,
                'customer',
              ),
            );
          }
          await tx.customer.update({
            where: { id: customer.id },
            data: { partnerId: id },
          });
        }
        next.isCustomer = true;
      }

      if (dto.supplierId) {
        const supplier = await tx.supplier.findFirst({
          where: { id: dto.supplierId, tenantId },
        });
        if (!supplier) throw new NotFoundException('Supplier not found');

        if (supplier.partnerId !== id) {
          const owned = await tx.supplier.findFirst({
            where: { tenantId, partnerId: id },
          });
          if (owned) {
            throw new ConflictException(
              `Partner already has supplier ${owned.id} linked. A partner maps to at most one suppliers row.`,
            );
          }
          if (supplier.partnerId) {
            absorbed.push(
              await this.releaseSourcePartner(
                tx,
                tenantId,
                supplier.partnerId,
                'supplier',
              ),
            );
          }
          await tx.supplier.update({
            where: { id: supplier.id },
            data: { partnerId: id },
          });
        }
        next.isSupplier = true;
      }

      await tx.partner.update({ where: { id }, data: next });

      return {
        partner: await this.findOne(tenantId, id, undefined, tx),
        absorbedPartnerIds: absorbed,
      };
    });
  }
}
