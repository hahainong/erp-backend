# ERP Backend

Multi-tenant ERP Backend built with **NestJS**, **PostgreSQL**, and **Prisma** — Production-ready, scalable, and fully documented.

## Table of Contents

1. [Overview](#1-overview)
2. [Architecture](#2-architecture)
3. [Module Documentation](#3-module-documentation)
   - [Auth Module](#auth-module)
   - [Users Module](#users-module)
   - [Roles Module](#roles-module)
   - [Permissions Module](#permissions-module)
   - [Tenants Module](#tenants-module)
   - [Customers Module](#customers-module)
   - [Suppliers Module](#suppliers-module)
   - [Items Module](#items-module)
   - [Units Module](#units-module)
   - [Categories Module](#categories-module)
   - [Warehouses Module](#warehouses-module)
   - [GL Accounts Module](#gl-accounts-module)
   - [Sales Orders Module](#sales-orders-module)
   - [Sales Invoices Module](#sales-invoices-module)
   - [Purchase Orders Module](#purchase-orders-module)
   - [Purchase Invoices Module](#purchase-invoices-module)
   - [Inventory Module](#inventory-module)
   - [Serial Numbers Module](#serial-numbers-module)
   - [Journal Entries Module](#journal-entries-module)
4. [Quick Start](#4-quick-start)
5. [API Endpoints Reference](#5-api-endpoints-reference)
6. [Environment Variables](#6-environment-variables)

---

## 1. Overview

This ERP Backend provides a robust and scalable foundation for various ERP functionalities:

- **Multi-tenancy** with row-level isolation (shared schema, `tenantId` scoping)
- **User & Role-Based Access Control (RBAC)** with fine-grained permissions
- **Master data management** (Customers, Suppliers, Items, Units, Categories, Warehouses)
- **Sales management** (Orders, Invoices with state machine transitions)
- **Purchasing management** (Orders, Invoices with state machine transitions)
- **Inventory management** (Immutable transaction ledger with computed stock levels)
- **Serial number tracking** (Per-item serialized inventory)
- **General Ledger / Accounting** (Double-entry journal entries with balance validation)
- **JWT authentication** with access + refresh token rotation and reuse detection
- **Swagger/OpenAPI** documentation auto-generated at `/api/docs`
- **Rate limiting**, **helmet security headers**, **CORS**, **structured logging**

---

## 2. Architecture

For a detailed architectural overview, including database schema, folder structure, RBAC permission matrix, state machines, scaling strategy, and production checklist, refer to [`ARCHITECTURE.md`](./ARCHITECTURE.md).

---

## 3. Module Documentation

### Auth Module

**Path:** `src/modules/auth/`

Handles user authentication and authorization. Provides JWT-based access and refresh token flow.

| Endpoint | Description | Auth |
|---|---|---|
| `POST /auth/register` | Register a new user within a tenant | Public |
| `POST /auth/login` | Login and receive JWT tokens | Public |
| `POST /auth/refresh` | Refresh access token using refresh token | Public |
| `POST /auth/logout` | Revoke refresh token (single device) | JWT |
| `POST /auth/logout-all` | Revoke all refresh tokens (all devices) | JWT |

**Key Components:**

- **`AuthController`** — Routes for register, login, refresh, logout, logout-all
- **`AuthService`** — Business logic: password hashing (bcrypt, cost 12), JWT signing, token rotation with reuse detection, SHA-256 hashing of refresh tokens before storage
- **`JwtStrategy`** — Passport strategy that validates JWT, loads user, checks `isActive`
- **DTOs:**
  - `RegisterDto`: `tenantSlug`, `email`, `password`, `firstName`, `lastName`
  - `LoginDto`: `tenantSlug`, `email`, `password`
  - `RefreshTokenDto`: `refreshToken`

**Security Features:**
- Access tokens expire in 15m (configurable via `JWT_ACCESS_EXPIRES_IN`)
- Refresh tokens expire in 7d (configurable via `JWT_REFRESH_EXPIRES_IN`)
- Refresh tokens hashed (SHA-256) before DB storage — raw token never persisted
- Token rotation: each refresh issues new tokens and revokes old one
- Reuse detection: if a revoked token is replayed, all user tokens are revoked

---

### Users Module

**Path:** `src/modules/users/`

Manages user lifecycle within a tenant. Supports pagination, role assignment, and soft-deactivation.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /users` | Create user within current tenant | `user:create` |
| `GET /users` | List users in current tenant (paginated) | `user:read` |
| `GET /users/me` | Get current authenticated user | None (self) |
| `GET /users/:id` | Get user by ID | `user:read` |
| `PATCH /users/:id` | Update user (including roles) | `user:update` |
| `DELETE /users/:id` | Deactivate user (soft delete) | `user:delete` |

**Key Components:**

- **`UsersController`** — Full CRUD with `@CurrentTenant()` and `@CurrentUser()` decorators
- **`UsersService`** — Business logic:
  - `create()`: validates email uniqueness within tenant, hashes password, assigns optional roles
  - `findAll()`: paginated list with `SAFE_SELECT` (excludes `passwordHash`)
  - `update()`: supports password change (re-hash) and atomic role replacement (deleteMany + create)
  - `deactivate()`: soft delete via `isActive: false`
- **DTOs:**
  - `CreateUserDto`: `email`, `password`, `firstName`, `lastName`, `roleIds[]` (optional)
  - `UpdateUserDto`: partial of `CreateUserDto`

---

### Roles Module

**Path:** `src/modules/roles/`

Manages global roles and their permission assignments. Roles are system-wide (not tenant-specific).

| Endpoint | Description | Permission |
|---|---|---|
| `POST /roles` | Create role with optional permissions | `role:create` |
| `GET /roles` | List all roles with permissions | `role:read` |
| `GET /roles/:id` | Get role by ID | `role:read` |
| `PATCH /roles/:id` | Update role (name, description, permissions) | `role:update` |
| `DELETE /roles/:id` | Delete role | `role:delete` |

**Key Components:**

- **`RolesController`** — Full CRUD
- **`RolesService`** — Business logic:
  - `create()`: validates name uniqueness, creates role with optional permission associations
  - `update()`: supports atomic permission replacement (deleteMany + create)
  - `remove()`: hard delete (cascades via Prisma)
- **DTOs:**
  - `CreateRoleDto`: `name` (unique), `description` (optional), `permissionIds[]` (optional)
  - `UpdateRoleDto`: extends `PartialType(CreateRoleDto)`

---

### Permissions Module

**Path:** `src/modules/permissions/`

Manages system-wide permissions in `{resource}:{action}` format.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /permissions` | Create permission | `permission:create` |
| `GET /permissions` | List all permissions | `permission:read` |
| `DELETE /permissions/:id` | Delete permission | `permission:delete` |

**Key Components:**

- **`PermissionsController`** — Create, list, delete
- **`PermissionsService`** — Business logic:
  - `create()`: validates `resource_action` uniqueness
  - `findAll()`: sorted by resource then action
  - `remove()`: hard delete
- **DTOs:**
  - `CreatePermissionDto`: `resource` (e.g. `sales_order`), `action` (e.g. `create`), `description` (optional)

---

### Tenants Module

**Path:** `src/modules/tenants/`

Manages tenant lifecycle. Only `super_admin` can access these endpoints.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /tenants` | Create a new tenant | `tenant:create` |
| `GET /tenants` | List all tenants (paginated) | `tenant:read` |
| `GET /tenants/:id` | Get tenant by ID | `tenant:read` |
| `PATCH /tenants/:id` | Update tenant | `tenant:update` |
| `DELETE /tenants/:id` | Deactivate tenant (soft delete) | `tenant:delete` |

**Key Components:**

- **`TenantsController`** — Full CRUD with pagination
- **`TenantsService`** — Business logic:
  - `create()`: validates slug uniqueness
  - `update()`: validates slug uniqueness excluding current tenant
  - `deactivate()`: soft delete via `isActive: false`
- **DTOs:**
  - `CreateTenantDto`: `name`, `slug` (unique, used for login)
  - `UpdateTenantDto`: partial of `CreateTenantDto`

---

### Customers Module

**Path:** `src/modules/customers/`

Manages customer master data, scoped to tenant.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /customers` | Create customer | `customer:create` |
| `GET /customers` | List customers (paginated, searchable) | `customer:read` |
| `GET /customers/:id` | Get customer by ID | `customer:read` |
| `PATCH /customers/:id` | Update customer | `customer:update` |
| `DELETE /customers/:id` | Soft-delete customer | `customer:delete` |

**Key Components:**

- **`CustomersController`** — CRUD with search query parameter
- **`CustomersService`** — Business logic:
  - `findAll()`: supports `search` (case-insensitive name contains), filtered to `isActive: true`
  - `remove()`: soft delete via `isActive: false`
- **DTOs:**
  - `CreateCustomerDto`: `name` (required, max 200), `address`, `email`, `phone` (optional)
  - `UpdateCustomerDto`: extends `PartialType(CreateCustomerDto)`

---

### Suppliers Module

**Path:** `src/modules/suppliers/`

Manages supplier master data, scoped to tenant. Mirrors Customers module.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /suppliers` | Create supplier | `supplier:create` |
| `GET /suppliers` | List suppliers (paginated, searchable) | `supplier:read` |
| `GET /suppliers/:id` | Get supplier by ID | `supplier:read` |
| `PATCH /suppliers/:id` | Update supplier | `supplier:update` |
| `DELETE /suppliers/:id` | Soft-delete supplier | `supplier:delete` |

**DTOs:**

- `CreateSupplierDto`: `name` (required, max 200), `address`, `email`, `phone` (optional)
- `UpdateSupplierDto`: extends `PartialType(CreateSupplierDto)`

---

### Items Module

**Path:** `src/modules/items/`

Manages item/product master data. Items belong to a unit and category, scoped to tenant.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /items` | Create item | `item:create` |
| `GET /items` | List items (paginated, searchable, filterable) | `item:read` |
| `GET /items/:id` | Get item by ID | `item:read` |
| `PATCH /items/:id` | Update item | `item:update` |
| `DELETE /items/:id` | Soft-delete item | `item:delete` |

**Key Components:**

- **`ItemsController`** — CRUD with `search` and `categoryId` query filters
- **`ItemsService`** — Business logic:
  - `create()`: validates unit and category exist and belong to tenant (cross-tenant security)
  - `findAll()`: filtered by `search` (name contains, case-insensitive) and/or `categoryId`, includes unit and category names
  - `remove()`: soft delete via `isActive: false`
- **DTOs:**
  - `CreateItemDto`: `name` (required, max 200), `unitId` (UUID), `categoryId` (UUID), `price` (number, min 0)
  - `UpdateItemDto`: extends `PartialType(CreateItemDto)`

---

### Units Module

**Path:** `src/modules/units/`

Manages units of measurement (e.g., Kilogram, Piece, Liter). Scoped to tenant with unique name.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /units` | Create unit | `unit:create` |
| `GET /units` | List all units | `unit:read` |
| `PATCH /units/:id` | Update unit | `unit:update` |
| `DELETE /units/:id` | Delete unit | `unit:delete` |

**Key Components:**

- **`UnitsService`** — Business logic:
  - `create()`: validates `tenantId_name` uniqueness
  - `remove()`: hard delete (Prisma cascades if referenced inhibits deletion)
- **DTOs:**
  - `CreateUnitDto`: `name` (required, max 100)
  - `UpdateUnitDto`: extends `PartialType(CreateUnitDto)`

---

### Categories Module

**Path:** `src/modules/categories/`

Manages item categories (e.g., Electronics, Clothing). Scoped to tenant with unique name.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /categories` | Create category | `category:create` |
| `GET /categories` | List all categories | `category:read` |
| `PATCH /categories/:id` | Update category | `category:update` |
| `DELETE /categories/:id` | Delete category | `category:delete` |

**Key Components:**

- **`CategoriesService`** — Business logic:
  - `create()`: validates `tenantId_name` uniqueness
  - `remove()`: hard delete
- **DTOs:**
  - `CreateCategoryDto`: `name` (required, max 100)
  - `UpdateCategoryDto`: extends `PartialType(CreateCategoryDto)`

---

### Warehouses Module

**Path:** `src/modules/warehouses/`

Manages warehouse locations for inventory storage. Scoped to tenant.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /warehouses` | Create warehouse | `warehouse:create` |
| `GET /warehouses` | List all warehouses | `warehouse:read` |
| `GET /warehouses/:id` | Get warehouse by ID | `warehouse:read` |
| `PATCH /warehouses/:id` | Update warehouse | `warehouse:update` |
| `DELETE /warehouses/:id` | Delete warehouse | `warehouse:delete` |

**DTOs:**

- `CreateWarehouseDto`: `name` (required, max 200), `location` (optional)
- `UpdateWarehouseDto`: extends `PartialType(CreateWarehouseDto)`

---

### GL Accounts Module

**Path:** `src/modules/gl-accounts/`

Manages the Chart of Accounts for the General Ledger. Scoped to tenant with unique account code.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /gl-accounts` | Create GL account | `gl_account:create` |
| `GET /gl-accounts` | List GL accounts (filterable by type) | `gl_account:read` |
| `GET /gl-accounts/:id` | Get GL account by ID | `gl_account:read` |
| `PATCH /gl-accounts/:id` | Update GL account | `gl_account:update` |

**GL Account Types (enum):**

| Type | Description |
|---|---|
| `ASSET` | Cash, Accounts Receivable, Inventory, etc. |
| `LIABILITY` | Accounts Payable, Loans, etc. |
| `EQUITY` | Owner's Equity, Retained Earnings, etc. |
| `REVENUE` | Sales Revenue, Service Income, etc. |
| `EXPENSE` | COGS, Salaries, Rent, etc. |

**DTOs:**

- `CreateGlAccountDto`: `code` (required, max 50, unique per tenant), `name` (required, max 200), `type` (enum `GlAccountType`)
- `UpdateGlAccountDto`: extends `PartialType(CreateGlAccountDto)`

---

### Sales Orders Module

**Path:** `src/modules/sales-orders/`

Manages sales order lifecycle with state machine validation.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /sales-orders` | Create sales order | `sales_order:create` |
| `GET /sales-orders` | List sales orders (paginated, filterable) | `sales_order:read` |
| `GET /sales-orders/:id` | Get sales order by ID | `sales_order:read` |
| `PATCH /sales-orders/:id/status` | Update sales order status | `sales_order:update` |
| `DELETE /sales-orders/:id` | Delete draft sales order | `sales_order:delete` |

**State Machine:**

```
DRAFT ──► CONFIRMED ──► PARTIALLY_INVOICED ──► INVOICED
  │              │                │
  └──────────────┴────────────────┴──► CANCELLED
```

- Only `DRAFT` orders can be deleted
- `INVOICED` and `CANCELLED` are terminal states

**Key Components:**

- **`SalesOrdersController`** — CRUD + status update with JSDoc documentation
- **`SalesOrdersService`** — Business logic:
  - `create()`: validates customer belongs to tenant & is active; validates all items exist & are active
  - `findOne()`: includes customer, lines with item + unit, and related sales invoices
  - `updateStatus()`: enforces state machine transitions
  - `remove()`: only allows deletion of `DRAFT` orders
- **DTOs:**
  - `SalesOrderLineDto`: `itemId` (UUID), `quantity` (min 0.0001), `unitPrice` (min 0)
  - `CreateSalesOrderDto`: `customerId`, `orderDate` (ISO date string), `lines[]`
  - `UpdateSalesOrderStatusDto`: `status` (enum `SalesOrderStatus`)

---

### Sales Invoices Module

**Path:** `src/modules/sales-invoices/` (defined in `remaining.modules.ts`)

Manages sales invoice lifecycle with payment status tracking.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /sales-invoices` | Create sales invoice | `sales_invoice:create` |
| `GET /sales-invoices` | List sales invoices (paginated, filterable) | `sales_invoice:read` |
| `GET /sales-invoices/:id` | Get sales invoice by ID | `sales_invoice:read` |
| `PATCH /sales-invoices/:id/status` | Update payment status | `sales_invoice:update` |

**State Machine:**

```
UNPAID ──► PARTIALLY_PAID ──► PAID
  │               │
  └───────────────┴──► CANCELLED
```

- Lines are header-detail with `SalesInvoiceLine`
- `totalAmount` is computed by summing `quantity × unitPrice` across lines
- `soId` is optional — invoice can be created independently of a sales order

**Key Components:**

- **`SalesInvoicesController`** — CRUD + status update
- **`SalesInvoicesService`** — Business logic:
  - `create()`: validates customer belongs to tenant
  - `updateStatus()`: enforces state machine transitions
- **DTOs:**
  - `SalesInvoiceLineDto`: `itemId`, `quantity`, `unitPrice`
  - `CreateSalesInvoiceDto`: `customerId`, `soId` (optional), `invoiceDate`, `lines[]`

---

### Purchase Orders Module

**Path:** `src/modules/purchase-orders/`

Manages purchase order lifecycle with receipt tracking.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /purchase-orders` | Create purchase order | `purchase_order:create` |
| `GET /purchase-orders` | List purchase orders (paginated, filterable) | `purchase_order:read` |
| `GET /purchase-orders/:id` | Get purchase order by ID | `purchase_order:read` |
| `PATCH /purchase-orders/:id/status` | Update purchase order status | `purchase_order:update` |

**State Machine:**

```
DRAFT ──► SENT ──► PARTIALLY_RECEIVED ──► RECEIVED
  │          │              │
  └──────────┴──────────────┴──► CANCELLED
```

**Key Components:**

- **`PurchaseOrdersController`** — CRUD + status update
- **`PurchaseOrdersService`** — Business logic:
  - `create()`: validates supplier belongs to tenant; validates all items
  - `findOne()`: includes supplier, lines with item + unit, and related purchase invoices
  - `updateStatus()`: enforces state machine transitions
- **DTOs:**
  - `PurchaseOrderLineDto`: `itemId`, `quantity`, `unitPrice`
  - `CreatePurchaseOrderDto`: `supplierId`, `orderDate`, `lines[]`
  - `UpdatePurchaseOrderStatusDto`: `status` (enum `PurchaseOrderStatus`)

---

### Purchase Invoices Module

**Path:** `src/modules/purchase-invoices/` (defined in `remaining.modules.ts`)

Manages purchase invoices from suppliers.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /purchase-invoices` | Create purchase invoice | `purchase_invoice:create` |
| `GET /purchase-invoices` | List purchase invoices (paginated) | `purchase_invoice:read` |
| `GET /purchase-invoices/:id` | Get purchase invoice by ID | `purchase_invoice:read` |

**Key Components:**

- **`PurchaseInvoicesController`** — Create, list, get one
- **`PurchaseInvoicesService`** — Business logic:
  - `create()`: validates supplier belongs to tenant; computes `totalAmount` from lines
  - `findAll()`: paginated, sorted by `invoiceDate` descending
- **DTOs:**
  - `PurchaseInvoiceLineDto`: `itemId`, `quantity`, `unitPrice`
  - `CreatePurchaseInvoiceDto`: `supplierId`, `poId` (optional), `invoiceDate`, `lines[]`

---

### Inventory Module

**Path:** `src/modules/inventory/`

Tracks inventory as an immutable event log. Stock levels are computed by aggregating transactions — never stored directly (full audit trail support).

| Endpoint | Description | Permission |
|---|---|---|
| `POST /inventory/transactions` | Record an inventory transaction | `inventory:create` |
| `GET /inventory/transactions` | List transactions (paginated, filterable) | `inventory:read` |
| `GET /inventory/stock/:itemId` | Get current stock levels per warehouse | `inventory:read` |

**Transaction Types (enum `InventoryTxnType`):**

| Type | Description |
|---|---|
| `PURCHASE_RECEIPT` | Goods received from supplier |
| `SALES_SHIPMENT` | Goods shipped to customer |
| `TRANSFER` | Move stock between warehouses (requires both `fromWhId` and `toWhId`) |
| `ADJUSTMENT` | Manual stock adjustment |
| `RETURN` | Customer return |

**Key Components:**

- **`InventoryController`** — Transaction recording, listing, stock query
- **`InventoryService`** — Business logic:
  - `createTxn()`: validates item, validates warehouses if provided; enforces TRANSFER requires both warehouses
  - `getStockByItem()`: aggregates all transactions to compute current stock per warehouse:
    - `SUM(quantity to wh) - SUM(quantity from wh)` per warehouse
  - Inventory is an **immutable ledger** — no updates, no deletes
- **DTOs:**
  - `CreateInventoryTxnDto`: `itemId`, `fromWhId` (optional), `toWhId` (optional), `quantity` (min 0.0001), `txnDate` (ISO date), `txnType` (enum)

---

### Serial Numbers Module

**Path:** `src/modules/serial-numbers/` (defined in `remaining.modules.ts`)

Tracks individual serialized items through their lifecycle. Useful for warranty tracking, returns, and high-value item management.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /serial-numbers` | Create serial number record | `serial_number:create` |
| `GET /serial-numbers` | List serial numbers (filterable) | `serial_number:read` |
| `PATCH /serial-numbers/:id/status` | Update serial number status | `serial_number:update` |

**Serial Number Statuses (enum `SerialNumberStatus`):**

| Status | Description |
|---|---|
| `AVAILABLE` | In stock, available for sale |
| `SOLD` | Sold to customer |
| `RETURNED` | Returned by customer |
| `DEFECTIVE` | Marked as defective |

**Key Components:**

- **`SerialNumbersController`** — Create, list with filters, update status
- **`SerialNumbersService`** — Business logic:
  - `create()`: validates item belongs to tenant
  - `findAll()`: optional filters by `itemId` and `status`
  - `updateStatus()`: updates serial number status
- **DTOs:**
  - `CreateSerialNumberDto`: `itemId` (UUID), `serialCode` (string)
  - `UpdateSerialStatusDto`: `status` (enum `SerialNumberStatus`)

---

### Journal Entries Module

**Path:** `src/modules/journal-entries/` (defined in `remaining.modules.ts`)

General Ledger double-entry accounting. Enforces `SUM(debits) = SUM(credits)` before every insert.

| Endpoint | Description | Permission |
|---|---|---|
| `POST /journal-entries` | Create journal entry | `journal_entry:create` |
| `GET /journal-entries` | List journal entries (paginated) | `journal_entry:read` |
| `GET /journal-entries/:id` | Get journal entry by ID | `journal_entry:read` |

**Key Components:**

- **`JournalEntriesController`** — Create, list with pagination, get one
- **`JournalEntriesService`** — Business logic:
  - `create()`: validates double-entry balance (`|totalDebit - totalCredit| <= 0.001`); includes account details in response
  - `findAll()`: paginated, sorted by `entryDate` descending, includes line count
  - `findOne()`: includes all lines with full GL account details
- **DTOs:**
  - `JournalLineDto`: `accountId` (UUID), `debit` (min 0), `credit` (min 0)
  - `CreateJournalEntryDto`: `entryDate` (ISO date), `description` (optional), `lines[]`

---

## 4. Quick Start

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

Use the `accessToken` as `Authorization: Bearer <accessToken>` on all subsequent requests.

---

## 5. API Endpoints Reference

### Base URL: `http://localhost:3000/api/v1`

```
AUTH                                  PERMISSIONS
  POST   /auth/register                 POST   /permissions
  POST   /auth/login                    GET    /permissions
  POST   /auth/refresh                  DELETE /permissions/:id
  POST   /auth/logout
  POST   /auth/logout-all               SALES
                                         POST   /sales-orders
TENANTS (super_admin only)               GET   /sales-orders
  POST   /tenants                        GET   /sales-orders/:id
  GET    /tenants                       PATCH  /sales-orders/:id/status
  GET    /tenants/:id                   DELETE /sales-orders/:id (DRAFT only)
  PATCH  /tenants/:id
  DELETE /tenants/:id                   POST   /sales-invoices
                                         GET   /sales-invoices
USERS                                    GET   /sales-invoices/:id
  POST   /users                        PATCH  /sales-invoices/:id/status
  GET    /users
  GET    /users/me                      PURCHASING
  GET    /users/:id                     POST   /purchase-orders
  PATCH  /users/:id                     GET    /purchase-orders
  DELETE /users/:id                     GET    /purchase-orders/:id
                                        PATCH  /purchase-orders/:id/status
ROLES
  POST   /roles                         POST   /purchase-invoices
  GET    /roles                         GET    /purchase-invoices
  GET    /roles/:id                     GET    /purchase-invoices/:id
  PATCH  /roles/:id
  DELETE /roles/:id                     INVENTORY
                                         POST   /inventory/transactions
MASTER DATA (tenant-scoped)              GET   /inventory/transactions
  CRUD   /customers                     GET    /inventory/stock/:itemId
  CRUD   /suppliers
  CRUD   /items     ?search=&categoryId= SERIAL NUMBERS
  CRUD   /units                          POST   /serial-numbers
  CRUD   /categories                     GET    /serial-numbers
  CRUD   /warehouses                     PATCH  /serial-numbers/:id/status
  CRUD   /gl-accounts ?type=ASSET|...
                                         GL / ACCOUNTING
                                         POST   /journal-entries
                                         GET    /journal-entries
                                         GET    /journal-entries/:id
```

---

## 6. Environment Variables

| Variable | Required | Description | Default |
|---|---|---|---|
| `NODE_ENV` | Yes | `development` / `production` | — |
| `PORT` | No | Application port | `3000` |
| `DATABASE_URL` | Yes | PostgreSQL connection string | — |
| `JWT_ACCESS_SECRET` | Yes | Min 32-char random string | — |
| `JWT_ACCESS_EXPIRES_IN` | No | Access token TTL | `15m` |
| `JWT_REFRESH_SECRET` | Yes | Min 32-char random string (different from access!) | — |
| `JWT_REFRESH_EXPIRES_IN` | No | Refresh token TTL | `7d` |
| `THROTTLE_TTL` | No | Rate limit window (ms) | `60000` |
| `THROTTLE_LIMIT` | No | Max requests per window | `100` |
| `CORS_ORIGINS` | No | Comma-separated allowed origins | — |

Generate strong secrets:
```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

---

## License

UNLICENSED — This is a private project.