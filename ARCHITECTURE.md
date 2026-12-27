# ERP Backend — Architecture Reference
### NestJS · PostgreSQL · Prisma · Multi-Tenant · Production-Ready

---

## 1. Database Diagram Analysis

### Tables Identified (20 total)

| Domain | Tables |
|---|---|
| **IAM** | User, Role, Permission, UserRole, RolePermission, RefreshToken |
| **Tenant** | Tenant |
| **Master Data** | Customer, Supplier, Item, Unit, Category, Warehouse |
| **GL / Accounting** | GlAccount, JournalEntry, JournalLine |
| **Sales** | SalesOrder, SalesOrderLine, SalesInvoice, SalesInvoiceLine |
| **Purchasing** | PurchaseOrder, PurchaseOrderLine, PurchaseInvoice, PurchaseInvoiceLine |
| **Inventory** | InventoryTxn, SerialNumber |

### Key Design Decisions from Diagram Analysis

**Multi-Tenant Root**: Every domain table has a `tenant_id` FK to `Tenant`.
This is the **shared-schema, row-level isolation** strategy — all tenants share
one database schema, and every query is automatically scoped by `tenantId` from
the JWT payload.

**Header-Line Pattern**: SalesOrder → SalesOrderLine, SalesInvoice →
SalesInvoiceLine, PurchaseOrder → PurchaseOrderLine, PurchaseInvoice →
PurchaseInvoiceLine. Classic ERP "header + lines" document model.

**Inventory as Event Log**: `InventoryTxn` is an **immutable ledger** — stock
levels are *derived* by aggregating transactions, never stored directly. This
supports full audit trails and time-travel queries.

**GL Double-Entry**: JournalEntry → JournalLine enforces `SUM(debit) =
SUM(credit)` at the application layer, validated before every insert.

**Enhancements Added Beyond Diagram**:
- `status` enums on every document (state machine transitions)
- `isActive` soft-delete on Customer, Supplier, Item, User, Tenant
- `RefreshToken` table for secure token rotation
- `slug` unique column on Tenant for human-readable login
- `email` / `phone` contact fields on Customer and Supplier
- `GlAccountType` enum (ASSET, LIABILITY, EQUITY, REVENUE, EXPENSE)
- Composite unique indexes for tenant-scoped uniqueness

---

## 2. Proposed Backend Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        Client Layer                          │
│              (Web App / Mobile / 3rd Party)                  │
└───────────────────────────┬─────────────────────────────────┘
                            │ HTTPS
┌───────────────────────────▼─────────────────────────────────┐
│                     API Gateway / Load Balancer              │
│                    (Nginx / AWS ALB / Cloudflare)            │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│                    NestJS Application                        │
│                                                              │
│  ┌────────────┐  ┌─────────────┐  ┌───────────────────────┐ │
│  │ JWT Guard  │  │ Permissions │  │  Throttle Guard       │ │
│  │ (global)   │  │ Guard       │  │  (rate limiting)      │ │
│  └────────────┘  └─────────────┘  └───────────────────────┘ │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │                  Feature Modules                     │   │
│  │  auth │ users │ roles │ tenants │ customers │ ...    │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │               Prisma ORM (type-safe queries)         │   │
│  └──────────────────────────────────────────────────────┘   │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│              PostgreSQL 16  (primary)                        │
│              + Read Replica (for reporting queries)          │
└─────────────────────────────────────────────────────────────┘
```

### Architecture Principles

**1. Tenant Isolation via tenantId scoping** — every service method receives
`tenantId` from the JWT. No query ever touches another tenant's data.

**2. Stateless API** — JWT tokens carry all session state. The API tier can be
scaled horizontally with zero shared memory.

**3. Command-Query separation (light)** — write operations go through the
primary DB; future read-heavy reports can be routed to a read replica via a
second PrismaService instance.

**4. Global Guards** — JWT and Permissions guards registered via `APP_GUARD`,
so every route is protected by default. Use `@Public()` to opt out, and
`@Permissions('resource:action')` to opt in to fine-grained checks.

**5. Consistent API envelope** — `TransformInterceptor` wraps every 2xx
response in `{ success, data, timestamp }`. `HttpExceptionFilter` wraps every
error in `{ success: false, statusCode, error, message, path, timestamp }`.

---

## 3. Folder Structure

```
erp-backend/
├── prisma/
│   ├── schema.prisma          # Single source of truth for all models
│   ├── seed.ts                # Initial data (roles, permissions, demo tenant)
│   └── migrations/            # Auto-generated by `prisma migrate dev`
│
├── src/
│   ├── main.ts                # Bootstrap: Swagger, pipes, guards, cors, helmet
│   ├── app.module.ts          # Root module: wires all feature modules
│   │
│   ├── database/
│   │   ├── database.module.ts # @Global() — exports PrismaService everywhere
│   │   └── prisma.service.ts  # PrismaClient wrapper with lifecycle hooks
│   │
│   ├── common/
│   │   ├── decorators/
│   │   │   ├── current-user.decorator.ts    # @CurrentUser()
│   │   │   ├── current-tenant.decorator.ts  # @CurrentTenant()
│   │   │   ├── public.decorator.ts          # @Public() — skips JWT guard
│   │   │   └── permissions.decorator.ts     # @Permissions('x:y')
│   │   ├── guards/
│   │   │   ├── jwt-auth.guard.ts            # Validates Bearer token
│   │   │   └── permissions.guard.ts         # RBAC enforcement
│   │   ├── filters/
│   │   │   └── http-exception.filter.ts     # Unified error shape
│   │   └── interceptors/
│   │       └── transform.interceptor.ts     # Unified success shape
│   │
│   └── modules/
│       ├── auth/
│       │   ├── dto/            register.dto.ts, login.dto.ts
│       │   ├── strategies/     jwt.strategy.ts
│       │   ├── auth.service.ts
│       │   ├── auth.controller.ts
│       │   └── auth.module.ts
│       │
│       ├── users/              (same pattern)
│       ├── roles/
│       ├── permissions/
│       ├── tenants/
│       ├── customers/
│       ├── suppliers/
│       ├── items/
│       ├── units/
│       ├── categories/
│       ├── warehouses/
│       ├── gl-accounts/
│       ├── sales-orders/
│       ├── sales-invoices/
│       ├── purchase-orders/
│       ├── purchase-invoices/
│       ├── inventory/
│       ├── serial-numbers/
│       └── journal-entries/
│
├── Dockerfile
├── docker-compose.yml
├── docker-entrypoint.sh
├── package.json
└── tsconfig.json
```

---

## 4. Prisma Schema Design Decisions

### UUID primary keys

All PKs use `@default(uuid())`. Advantages over serial integers:
- No sequential guessing for tenant data
- Safe to generate client-side when needed
- Works across distributed nodes without coordination

### Decimal for money

All monetary fields use `@db.Decimal(15, 4)`. Never use `Float` for money —
IEEE 754 floating point accumulates rounding errors. Prisma maps Decimal to
the `Decimal.js` library in JavaScript, which is arbitrary-precision.

### Soft deletes via `isActive`

Core entities (Tenant, User, Customer, Supplier, Item) use `isActive: Boolean`
rather than `deletedAt`. This prevents FK violations and preserves history in
documents that reference the soft-deleted entity.

### Composite unique indexes

```prisma
@@unique([tenantId, email])   // User — email unique per tenant, not globally
@@unique([tenantId, code])    // GlAccount — code unique per tenant
@@unique([tenantId, name])    // Unit, Category
```

These enforce business uniqueness rules at the database level, not just
application level.

### RefreshToken rotation

Refresh tokens are **hashed with SHA-256** before storing (`crypto.createHash`).
The raw token is only sent over the wire and never stored. If a revoked token
is replayed, all tokens for that user are immediately revoked (reuse detection).

---

## 5. Auth Module — Flow Diagrams

### Login Flow

```
Client          Controller       AuthService         PostgreSQL
  │                │                  │                   │
  ├──POST /login──►│                  │                   │
  │                ├──login(dto)─────►│                   │
  │                │                  ├──findTenant───────►│
  │                │                  │◄──tenant──────────┤
  │                │                  ├──findUser + roles─►│
  │                │                  │◄──user────────────┤
  │                │                  ├──bcrypt.compare()  │
  │                │                  ├──signAsync(access) │
  │                │                  ├──signAsync(refresh)│
  │                │                  ├──hash(refreshToken)│
  │                │                  ├──createRefreshToken►│
  │                │◄──{access, refresh}─┤                 │
  │◄──200 tokens───┤                  │                   │
```

### Request Authorization Flow

```
Client            JwtAuthGuard      JwtStrategy        PermissionsGuard
  │                   │                  │                    │
  ├──GET /customers──►│                  │                    │
  │  Authorization:   │                  │                    │
  │  Bearer <token>   │                  │                    │
  │                   ├──validate token─►│                    │
  │                   │                  ├──findUser(sub)      │
  │                   │                  │  (check isActive)   │
  │                   │◄──request.user───┤                    │
  │                   │  {userId,email,  │                    │
  │                   │   tenantId,      │                    │
  │                   │   roles,perms}   │                    │
  │                   │─────────────────────────────────────►│
  │                   │                  │    check @Permissions
  │                   │                  │    vs user.permissions
  │                   │◄───────────────────────────── allow ─┤
  │                   │──────► Controller.findAll(tenantId)   │
```

### JWT Payload Structure

```json
{
  "sub": "uuid-user-id",
  "email": "john@acme.com",
  "tenantId": "uuid-tenant-id",
  "roles": ["sales_manager"],
  "permissions": [
    "customer:read",
    "customer:create",
    "sales_order:create",
    "sales_order:read",
    "sales_order:update"
  ],
  "iat": 1700000000,
  "exp": 1700000900
}
```

---

## 6. RBAC Permission Matrix

### Default Roles

| Role | Scope | Description |
|---|---|---|
| `super_admin` | System | All permissions on all resources |
| `admin` | Tenant | All permissions except tenant management |
| `sales_manager` | Tenant | Full CRUD on sales + inventory read |
| `purchase_manager` | Tenant | Full CRUD on purchasing + inventory |
| `user` | Tenant | Read-only on all resources |

### Permission Naming Convention

`{resource}:{action}` — e.g. `sales_order:create`, `gl_account:read`

Resources: `tenant`, `user`, `role`, `permission`, `customer`, `supplier`,
`item`, `unit`, `category`, `warehouse`, `gl_account`, `sales_order`,
`sales_invoice`, `purchase_order`, `purchase_invoice`, `inventory`,
`serial_number`, `journal_entry`

Actions: `create`, `read`, `update`, `delete`

Total: **19 resources × 4 actions = 76 permissions**

---

## 7. API Endpoints Reference

### Base URL: `http://localhost:3000/api/v1`

```
AUTH
  POST   /auth/register
  POST   /auth/login
  POST   /auth/refresh
  POST   /auth/logout
  POST   /auth/logout-all

TENANTS (super_admin only)
  POST   /tenants
  GET    /tenants
  GET    /tenants/:id
  PATCH  /tenants/:id
  DELETE /tenants/:id

USERS
  POST   /users
  GET    /users
  GET    /users/me
  GET    /users/:id
  PATCH  /users/:id
  DELETE /users/:id

ROLES & PERMISSIONS
  POST   /roles       GET /roles      PATCH /roles/:id  DELETE /roles/:id
  POST   /permissions GET /permissions DELETE /permissions/:id

MASTER DATA (all scoped to tenant)
  CRUD   /customers
  CRUD   /suppliers
  CRUD   /items     ?search=&categoryId=
  CRUD   /units
  CRUD   /categories
  CRUD   /warehouses
  CRUD   /gl-accounts  ?type=ASSET|LIABILITY|...

SALES
  POST   /sales-orders
  GET    /sales-orders  ?status=DRAFT|CONFIRMED|...
  GET    /sales-orders/:id
  PATCH  /sales-orders/:id/status
  DELETE /sales-orders/:id          (DRAFT only)

  POST   /sales-invoices
  GET    /sales-invoices  ?status=UNPAID|...
  GET    /sales-invoices/:id
  PATCH  /sales-invoices/:id/status

PURCHASING
  POST   /purchase-orders
  GET    /purchase-orders  ?status=DRAFT|SENT|...
  GET    /purchase-orders/:id
  PATCH  /purchase-orders/:id/status

  POST   /purchase-invoices
  GET    /purchase-invoices
  GET    /purchase-invoices/:id

INVENTORY
  POST   /inventory/transactions
  GET    /inventory/transactions  ?itemId=
  GET    /inventory/stock/:itemId

SERIAL NUMBERS
  POST   /serial-numbers
  GET    /serial-numbers  ?itemId=&status=
  PATCH  /serial-numbers/:id/status

GL / ACCOUNTING
  POST   /journal-entries
  GET    /journal-entries
  GET    /journal-entries/:id
```

---

## 8. Document State Machines

### Sales Order

```
DRAFT ──► CONFIRMED ──► PARTIALLY_INVOICED ──► INVOICED
  │              │                │
  └──────────────┴────────────────┴──► CANCELLED
```

### Sales Invoice

```
UNPAID ──► PARTIALLY_PAID ──► PAID
  │               │
  └───────────────┴──► CANCELLED
```

### Purchase Order

```
DRAFT ──► SENT ──► PARTIALLY_RECEIVED ──► RECEIVED
  │          │              │
  └──────────┴──────────────┴──► CANCELLED
```

---

## 9. Database Migration Strategy

### Development Workflow

```bash
# 1. Edit prisma/schema.prisma
# 2. Create and apply migration
npx prisma migrate dev --name add_payment_table

# 3. Prisma generates SQL in prisma/migrations/<timestamp>_add_payment_table/
# 4. Commit the migration file to version control
git add prisma/migrations/
git commit -m "feat: add payment table migration"
```

### Production Deployment

```bash
# CI/CD pipeline step — runs only pending migrations, never resets
npx prisma migrate deploy
```

### Migration Safety Rules

1. **Never use `prisma db push` in production** — it does not create migration
   files and can cause data loss.
2. **Additive migrations only** — add columns as `nullable` first, backfill
   data, then add `NOT NULL` constraint in a follow-up migration.
3. **Column renames** — done in two migrations: add new column → backfill →
   drop old column. Never rename directly.
4. **Long-running migrations** — use `pg_reorg` or `ALTER TABLE ... CONCURRENTLY`
   for adding indexes on large tables.
5. **Rollback plan** — Prisma does not auto-rollback. Keep a `down.sql` script
   alongside each migration for manual emergency rollback.

### Sample Migration File Structure

```
prisma/migrations/
  20240101000000_init/
    migration.sql
  20240115000000_add_purchase_invoice_status/
    migration.sql
  20240201000000_add_serial_number_table/
    migration.sql
```

---

## 10. Multi-Tenant Strategy

### Chosen Strategy: Shared Schema with Row-Level Isolation

For ~10 companies this is the optimal balance of simplicity, performance, and
isolation. The alternatives and why they were not chosen:

| Strategy | Pros | Cons | Best For |
|---|---|---|---|
| **Shared schema + tenantId** ✅ | Simple, cheap, fast to develop | Bugs can leak cross-tenant if tenantId forgotten | < 100 tenants |
| Separate schema per tenant | Strong isolation, easy per-tenant backup | Migrations × N tenants, complex connection pooling | 10–500 tenants |
| Separate DB per tenant | Maximum isolation | Expensive, hard to operate | Enterprise / compliance |

### How Isolation is Enforced

**Layer 1 — JWT**: `tenantId` extracted from the verified access token.
The user cannot forge or change their `tenantId` without a valid JWT signed
by the server secret.

**Layer 2 — `@CurrentTenant()` decorator**: Injects `tenantId` into every
controller method from `request.user.tenantId`.

**Layer 3 — Service methods**: Every `findAll`, `findOne`, `create`, `update`,
`remove` call passes `tenantId` as a filter parameter. Prisma enforces it in
the `WHERE` clause of every generated SQL query.

**Layer 4 — Validation**: Before creating child records (e.g., a
`SalesOrderLine` with an `itemId`), the service verifies the referenced item
belongs to the same tenant. This prevents cross-tenant FK references.

```typescript
// Example: defensive cross-tenant check
const item = await this.prisma.item.findFirst({
  where: { id: dto.itemId, tenantId },  // ← tenantId guard
});
if (!item) throw new NotFoundException('Item not found');
```

### Future: Row-Level Security (PostgreSQL RLS)

For higher compliance requirements, add PostgreSQL RLS as a second enforcement
layer:

```sql
-- Enable RLS on a table
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;

-- Create policy that uses a runtime setting
CREATE POLICY tenant_isolation ON customers
  USING (tenant_id = current_setting('app.current_tenant_id')::uuid);

-- Set in each connection (via PrismaService middleware)
```

---

## 11. Scaling Strategy

### Phase 1: Vertical + Connection Pooling (0–50k req/day)

Current architecture. Single NestJS instance + single PostgreSQL.

Add **PgBouncer** for connection pooling to handle connection spikes without
overloading PostgreSQL:

```
NestJS → PgBouncer (transaction mode) → PostgreSQL
```

Update `DATABASE_URL` to point to PgBouncer port (typically 6432).
In `schema.prisma`, add `?pgbouncer=true` to the URL.

### Phase 2: Horizontal API Scaling (50k–500k req/day)

```
                    ┌── NestJS Instance 1 ─┐
Client → Load       ├── NestJS Instance 2 ─┤→ PgBouncer → PostgreSQL Primary
         Balancer   ├── NestJS Instance 3 ─┤                  │
                    └── NestJS Instance N ─┘              Read Replica
                                                          (reports/analytics)
```

Steps:
1. Deploy NestJS behind an Nginx or AWS ALB
2. All instances share the same `DATABASE_URL` (stateless — no in-memory state)
3. Refresh tokens stored in PostgreSQL — shared across instances
4. Add a **read replica** and route `GET` requests there via a second
   `PrismaService` configuration

```typescript
// database/prisma-read.service.ts
@Injectable()
export class PrismaReadService extends PrismaClient {
  constructor() {
    super({ datasources: { db: { url: process.env.DATABASE_READ_URL } } });
  }
}
```

### Phase 3: Caching Layer (reduce DB reads)

Add Redis for:
- Permission caching (permissions rarely change; cache per userId)
- Rate limiting (replace ThrottlerModule default storage with Redis)
- Session invalidation lists

```typescript
// Cache user permissions for 5 minutes
const cacheKey = `permissions:${userId}`;
const cached = await redis.get(cacheKey);
if (cached) return JSON.parse(cached);

const perms = await loadFromDB(userId);
await redis.set(cacheKey, JSON.stringify(perms), 'EX', 300);
return perms;
```

### Phase 4: Microservices Migration Path

The modular NestJS architecture is already designed for extraction. Each
`src/modules/<domain>` folder is a self-contained bounded context.

To extract, e.g., the Inventory module to a separate service:

1. Create `inventory-service/` repo, copy the module
2. Replace direct Prisma calls with a message queue producer
3. Original monolith becomes a message queue consumer/orchestrator
4. Use NestJS's built-in `@nestjs/microservices` with NATS or Kafka

```
┌─────────────────┐    NATS/Kafka    ┌─────────────────────┐
│   Core API      │◄───────────────►│  Inventory Service   │
│   (NestJS)      │                 │  (NestJS Microservice)│
└─────────────────┘                 └─────────────────────┘
```

---

## 12. Production Best Practices Checklist

### Security

- [x] JWT access tokens expire in 15 minutes
- [x] Refresh tokens are hashed (SHA-256) before storage
- [x] Refresh token rotation with reuse detection
- [x] Passwords hashed with bcrypt, cost factor 12
- [x] `helmet()` sets security HTTP headers (XSS, HSTS, etc.)
- [x] CORS allowlist (not `*`)
- [x] Rate limiting via `@nestjs/throttler` (100 req/60s default)
- [x] Input validation with `class-validator` whitelist mode
- [x] `forbidNonWhitelisted: true` — rejects unknown properties
- [ ] **TODO**: Add HTTPS certificate (handled at load balancer / Nginx level)
- [ ] **TODO**: Audit log table for sensitive operations (login, user changes)

### Reliability

- [x] Database connection lifecycle managed (`onModuleInit` / `onModuleDestroy`)
- [x] Soft deletes prevent orphaned FK references
- [x] State machine transitions validated before update
- [x] Double-entry validation for journal entries
- [x] All monetary values use `Decimal`, not `Float`
- [ ] **TODO**: Health check endpoint (`/health`) with DB probe
- [ ] **TODO**: Circuit breaker for external integrations

### Observability

- [x] Winston logger with structured JSON in production
- [x] Slow query logging (>200ms) in development
- [x] Unified error envelope with path and timestamp
- [ ] **TODO**: OpenTelemetry traces (add `@opentelemetry/sdk-node`)
- [ ] **TODO**: Metrics endpoint for Prometheus scraping
- [ ] **TODO**: Correlation ID header (`X-Request-ID`) propagated through logs

### Performance

- [ ] **TODO**: Pagination on every list endpoint ✅ (implemented)
- [ ] **TODO**: `select` only required fields in Prisma queries ✅ (implemented)
- [ ] **TODO**: Composite indexes on frequent filter columns ✅ (in schema)
- [ ] **TODO**: Add PgBouncer before going to production
- [ ] **TODO**: Background jobs for heavy operations (reports, emails) via Bull

---

## 13. Quick Start

```bash
# 1. Clone and install
npm install

# 2. Set environment variables
cp .env.example .env
# Edit DATABASE_URL, JWT_ACCESS_SECRET, JWT_REFRESH_SECRET

# 3. Start PostgreSQL (Docker)
docker compose up postgres -d

# 4. Run migrations
npm run db:migrate:dev

# 5. Seed initial data
npm run db:seed

# 6. Start development server
npm run start:dev

# 7. Open Swagger docs
open http://localhost:3000/api/docs

# ─── Production with Docker ─────────────────────────
docker compose up --build -d
```

### First Login

```bash
curl -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "tenantSlug": "demo-company",
    "email": "admin@demo-company.com",
    "password": "Admin@1234"
  }'
```

Response:
```json
{
  "success": true,
  "data": {
    "accessToken": "eyJhbGc...",
    "refreshToken": "eyJhbGc...",
    "tokenType": "Bearer"
  }
}
```

Use the `accessToken` as `Authorization: Bearer <accessToken>` on all
subsequent requests.

---

## 14. Environment Variables Reference

| Variable | Required | Description |
|---|---|---|
| `NODE_ENV` | Yes | `development` / `production` |
| `PORT` | No | Default `3000` |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `JWT_ACCESS_SECRET` | Yes | Min 32-char random string |
| `JWT_ACCESS_EXPIRES_IN` | No | Default `15m` |
| `JWT_REFRESH_SECRET` | Yes | Min 32-char random string (different from access!) |
| `JWT_REFRESH_EXPIRES_IN` | No | Default `7d` |
| `THROTTLE_TTL` | No | Rate limit window ms, default `60000` |
| `THROTTLE_LIMIT` | No | Max requests per window, default `100` |
| `CORS_ORIGINS` | No | Comma-separated allowlist of origins |

Generate strong secrets:
```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```
