// prisma/seed.ts
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Starting database seed...\n');

  // ── 1. Seed permissions ─────────────────────────────────────────────────
  const resources = [
    'tenant', 'user', 'role', 'permission',
    'customer', 'supplier', 'partner', 'item', 'unit', 'category', 'warehouse',
    'gl_account', 'sales_order', 'sales_invoice',
    'purchase_order', 'purchase_invoice',
    'inventory', 'serial_number', 'journal_entry',
    'bank_account', 'cash',
    'cash_ledger', 'report',
    'debt_netting',
    'branch', 'cash_account', 'accounting_period', 'cash_gl_mapping',
    'sales_report', 'order_report', 'item_report',
    'customer_report', 'supplier_report', 'employee_report', 'financial_report',
  ];
  const actions = ['create', 'read', 'update', 'delete'];

  const permissionData = resources.flatMap((resource) =>
    actions.map((action) => ({
      resource,
      action,
      description: `${action} ${resource.replace(/_/g, ' ')}`,
    })),
  );

  // Duties that must never be implied by the CRUD four. A netting, a void, a
  // chuyển quỹ and a chốt sổ all rewrite money that has already been reported,
  // so each one is granted on its own.
  permissionData.push(
    {
      resource: 'debt_netting',
      action: 'manage',
      description: 'perform and cancel debt netting',
    },
    {
      resource: 'cash',
      action: 'void',
      description: 'huỷ phiếu thu / phiếu chi (books a reversal)',
    },
    {
      resource: 'cash',
      action: 'transfer',
      description: 'chuyển quỹ between two funds',
    },
    {
      resource: 'accounting_period',
      action: 'close',
      description: 'chốt sổ — close and reopen an accounting period',
    },
  );

  await prisma.permission.createMany({ data: permissionData, skipDuplicates: true });
  console.log(`✅ Created ${permissionData.length} permissions`);

  // ── 2. Seed roles ───────────────────────────────────────────────────────
  const allPermissions = await prisma.permission.findMany();
  const permMap = Object.fromEntries(
    allPermissions.map((p) => [`${p.resource}:${p.action}`, p.id]),
  );

  // super_admin: all permissions
  const superAdminRole = await prisma.role.upsert({
    where: { name: 'super_admin' },
    update: {},
    create: {
      name: 'super_admin',
      description: 'Full system access',
      permissions: { create: allPermissions.map((p) => ({ permissionId: p.id })) },
    },
  });

  // admin: all except tenant management
  const adminPermIds = allPermissions
    .filter((p) => p.resource !== 'tenant')
    .map((p) => p.id);
  const adminRole = await prisma.role.upsert({
    where: { name: 'admin' },
    update: {},
    create: {
      name: 'admin',
      description: 'Tenant administrator',
      permissions: { create: adminPermIds.map((id) => ({ permissionId: id })) },
    },
  });

  // sales_manager: sales + inventory read (+ partner master data, read-side
  // debt visibility; NOT debt_netting:manage — netting is a separate duty)
  const salesPerms = allPermissions
    .filter((p) =>
      ['customer', 'partner', 'sales_order', 'sales_invoice', 'item', 'inventory', 'serial_number'].includes(p.resource) ||
      (p.resource === 'inventory' && p.action === 'read') ||
      (p.resource === 'debt_netting' && p.action === 'read'),
    )
    .map((p) => p.id);
  const salesManagerRole = await prisma.role.upsert({
    where: { name: 'sales_manager' },
    update: {},
    create: {
      name: 'sales_manager',
      description: 'Sales operations',
      permissions: { create: salesPerms.map((id) => ({ permissionId: id })) },
    },
  });

  // purchase_manager: purchase + inventory read (same rule on netting)
  const purchasePerms = allPermissions
    .filter((p) =>
      ['supplier', 'partner', 'purchase_order', 'purchase_invoice', 'item', 'inventory', 'serial_number'].includes(p.resource) ||
      (p.resource === 'debt_netting' && p.action === 'read'),
    )
    .map((p) => p.id);
  const purchaseManagerRole = await prisma.role.upsert({
    where: { name: 'purchase_manager' },
    update: {},
    create: {
      name: 'purchase_manager',
      description: 'Purchasing operations',
      permissions: { create: purchasePerms.map((id) => ({ permissionId: id })) },
    },
  });

  // user: read-only
  const readOnlyPerms = allPermissions.filter((p) => p.action === 'read').map((p) => p.id);
  const userRole = await prisma.role.upsert({
    where: { name: 'user' },
    update: {},
    create: {
      name: 'user',
      description: 'Read-only access',
      permissions: { create: readOnlyPerms.map((id) => ({ permissionId: id })) },
    },
  });

  console.log('✅ Roles created: super_admin, admin, sales_manager, purchase_manager, user');

  // ── 2b. Back-fill grants on PRE-EXISTING roles ──────────────────────────
  // The upserts above use `update: {}`, so a role created by an earlier seed
  // run never picks up permissions added later (e.g. partner / debt_netting).
  // This block re-applies the intended grants; `skipDuplicates` keeps it
  // idempotent and it never revokes anything.
  const roleGrants: Array<{ roleId: string; permissionIds: string[] }> = [
    { roleId: superAdminRole.id, permissionIds: allPermissions.map((p) => p.id) },
    { roleId: adminRole.id, permissionIds: adminPermIds },
    { roleId: salesManagerRole.id, permissionIds: salesPerms },
    { roleId: purchaseManagerRole.id, permissionIds: purchasePerms },
    { roleId: userRole.id, permissionIds: readOnlyPerms },
  ];

  const grantRows = roleGrants.flatMap(({ roleId, permissionIds }) =>
    permissionIds.map((permissionId) => ({ roleId, permissionId })),
  );
  const grants = await prisma.rolePermission.createMany({
    data: grantRows,
    skipDuplicates: true,
  });
  console.log(`✅ Role permissions synced (${grants.count} new grants)`);

  // ── 3. Seed demo tenant ─────────────────────────────────────────────────
  const tenant = await prisma.tenant.upsert({
    where: { slug: 'demo-company' },
    update: {},
    create: { name: 'Demo Company Ltd.', slug: 'demo-company', isActive: true },
  });
  console.log(`✅ Tenant: ${tenant.name} (${tenant.slug})`);

  // ── 4. Seed users ───────────────────────────────────────────────────────
  const passwordHash = await bcrypt.hash('Admin@1234', 12);

  // Super admin
  const adminUser = await prisma.user.upsert({
    where: { tenantId_email: { tenantId: tenant.id, email: 'admin@demo-company.com' } },
    update: {},
    create: {
      tenantId: tenant.id,
      email: 'admin@demo-company.com',
      firstName: 'System',
      lastName: 'Administrator',
      passwordHash,
      roles: { create: { roleId: superAdminRole.id } },
    },
  });
  console.log(`✅ Super-admin user: ${adminUser.email} / Admin@1234`);

  // Additional demo users
  const testPasswordHash = await bcrypt.hash('Test@1234', 12);
  const demoUsers = [
    { email: 'sales@demo-company.com', firstName: 'Sales', lastName: 'Manager', roles: ['sales_manager'] },
    { email: 'purchase@demo-company.com', firstName: 'Purchase', lastName: 'Manager', roles: ['purchase_manager'] },
    { email: 'user1@demo-company.com', firstName: 'Alice', lastName: 'Johnson', roles: ['user'] },
    { email: 'user2@demo-company.com', firstName: 'Bob', lastName: 'Smith', roles: ['user'] },
    { email: 'admin2@demo-company.com', firstName: 'Jane', lastName: 'Doe', roles: ['admin'] },
  ];

  const roleMap: Record<string, string> = {};
  (await prisma.role.findMany()).forEach((r) => { roleMap[r.name] = r.id; });

  for (const u of demoUsers) {
    const existing = await prisma.user.findUnique({
      where: { tenantId_email: { tenantId: tenant.id, email: u.email } },
    });
    if (!existing) {
      await prisma.user.create({
        data: {
          tenantId: tenant.id,
          email: u.email,
          firstName: u.firstName,
          lastName: u.lastName,
          passwordHash: testPasswordHash,
          roles: { create: u.roles.map((r) => ({ roleId: roleMap[r] })) },
        },
      });
      console.log(`✅ User created: ${u.email} / Test@1234`);
    } else {
      console.log(`⏭️  User exists: ${u.email}`);
    }
  }

  // ── 5. Seed Master Data ─────────────────────────────────────────────────

  // 5a. Units
  await prisma.unit.createMany({
    data: [
      { tenantId: tenant.id, name: 'Piece' },
      { tenantId: tenant.id, name: 'Kilogram' },
      { tenantId: tenant.id, name: 'Litre' },
      { tenantId: tenant.id, name: 'Box' },
      { tenantId: tenant.id, name: 'Metre' },
      { tenantId: tenant.id, name: 'Set' },
      { tenantId: tenant.id, name: 'Dozen' },
    ],
    skipDuplicates: true,
  });
  const units = await prisma.unit.findMany({ where: { tenantId: tenant.id } });
  const unitMap: Record<string, string> = {};
  units.forEach((u) => { unitMap[u.name] = u.id; });

  // 5b. Categories
  await prisma.category.createMany({
    data: [
      { tenantId: tenant.id, name: 'Electronics' },
      { tenantId: tenant.id, name: 'Office Supplies' },
      { tenantId: tenant.id, name: 'Raw Materials' },
      { tenantId: tenant.id, name: 'Finished Goods' },
      { tenantId: tenant.id, name: 'Furniture' },
      { tenantId: tenant.id, name: 'Clothing & Textiles' },
    ],
    skipDuplicates: true,
  });
  const categories = await prisma.category.findMany({ where: { tenantId: tenant.id } });
  const catMap: Record<string, string> = {};
  categories.forEach((c) => { catMap[c.name] = c.id; });

  // 5c. Items
  const itemsData = [
    { name: 'Laptop Pro 15"', sku: 'LPT-PRO-15', barcode: '8901234567890', unit: 'Piece', category: 'Electronics', price: 24999.99, costPrice: 17500.00, weight: 2.5, minStock: 5, maxStock: 50, directSale: true, description: 'High-performance laptop for professionals', orderNote: 'Handle with care - fragile electronics' },
    { name: 'Wireless Mouse', sku: 'MOU-WL-001', barcode: '8901234567891', unit: 'Piece', category: 'Electronics', price: 599.99, costPrice: 350.00, weight: 0.15, minStock: 20, maxStock: 200, directSale: true, description: 'Ergonomic wireless mouse', orderNote: null },
    { name: 'LED Monitor 27"', sku: 'MON-LED-27', barcode: '8901234567892', unit: 'Piece', category: 'Electronics', price: 8999.99, costPrice: 6200.00, weight: 5.0, minStock: 5, maxStock: 30, directSale: true, description: '27-inch Full HD LED monitor', orderNote: 'Fragile - use extra padding' },
    { name: 'Mechanical Keyboard', sku: 'KEY-MECH-01', barcode: '8901234567893', unit: 'Piece', category: 'Electronics', price: 2499.99, costPrice: 1500.00, weight: 1.2, minStock: 10, maxStock: 80, directSale: true, description: 'RGB mechanical keyboard with blue switches', orderNote: null },
    { name: 'USB-C Hub 7-in-1', sku: 'HUB-USBC-7', barcode: '8901234567894', unit: 'Piece', category: 'Electronics', price: 1299.99, costPrice: 750.00, weight: 0.08, minStock: 15, maxStock: 100, directSale: true, description: '7-in-1 USB-C hub with HDMI, USB 3.0, SD card reader', orderNote: null },
    { name: 'A4 Copy Paper (ream)', sku: 'PAP-A4-REAM', barcode: '8901234567895', unit: 'Box', category: 'Office Supplies', price: 199.99, costPrice: 120.00, weight: 2.5, minStock: 50, maxStock: 500, directSale: true, description: 'A4 copy paper, 500 sheets per ream', orderNote: 'Store in dry place' },
    { name: 'Ballpoint Pen (box/50)', sku: 'PEN-BP-50', barcode: '8901234567896', unit: 'Box', category: 'Office Supplies', price: 299.99, costPrice: 180.00, weight: 0.6, minStock: 30, maxStock: 300, directSale: true, description: 'Blue ink ballpoint pens, box of 50', orderNote: null },
    { name: 'Sticky Notes (pack/12)', sku: 'STK-NOTES-12', barcode: '8901234567897', unit: 'Box', category: 'Office Supplies', price: 149.99, costPrice: 85.00, weight: 0.3, minStock: 40, maxStock: 400, directSale: true, description: 'Assorted color sticky notes, 12 pads', orderNote: null },
    { name: 'File Folder (box/100)', sku: 'FLD-100', barcode: '8901234567898', unit: 'Box', category: 'Office Supplies', price: 599.99, costPrice: 380.00, weight: 1.8, minStock: 20, maxStock: 200, directSale: true, description: 'Letter-size file folders, box of 100', orderNote: null },
    { name: 'Steel Raw Sheet (2mm)', sku: 'STL-SHT-2MM', barcode: null, unit: 'Kilogram', category: 'Raw Materials', price: 89.99, costPrice: 55.00, weight: null, minStock: 200, maxStock: 2000, directSale: false, description: 'Cold-rolled steel sheet, 2mm thickness', orderNote: 'Use forklift for pallets' },
    { name: 'Aluminum Ingot', sku: 'ALM-INGOT-01', barcode: null, unit: 'Kilogram', category: 'Raw Materials', price: 145.99, costPrice: 95.00, weight: null, minStock: 100, maxStock: 1000, directSale: false, description: 'Pure aluminum ingots for manufacturing', orderNote: 'Store in covered area' },
    { name: 'Copper Wire Roll', sku: 'CPR-WIRE-01', barcode: null, unit: 'Metre', category: 'Raw Materials', price: 49.99, costPrice: 30.00, weight: null, minStock: 100, maxStock: 5000, directSale: false, description: '2.5mm copper wire on rolls', orderNote: null },
    { name: 'PVC Granules', sku: 'PVC-GRAN-01', barcode: null, unit: 'Kilogram', category: 'Raw Materials', price: 35.99, costPrice: 20.00, weight: null, minStock: 200, maxStock: 3000, directSale: false, description: 'PVC granules for injection molding', orderNote: 'Keep away from heat sources' },
    { name: 'Assembled Circuit Board', sku: 'PCB-ASM-001', barcode: '8901234567899', unit: 'Piece', category: 'Finished Goods', price: 2999.99, costPrice: 1800.00, weight: 0.3, minStock: 10, maxStock: 100, directSale: true, description: 'Pre-assembled PCB with components', orderNote: 'ESD sensitive - anti-static packaging required' },
    { name: 'Pre-cut Steel Frame', sku: 'STL-FRM-001', barcode: null, unit: 'Set', category: 'Finished Goods', price: 15999.99, costPrice: 10000.00, weight: null, minStock: 5, maxStock: 30, directSale: true, description: 'Pre-cut and welded steel frame components', orderNote: 'Requires flatbed truck for delivery' },
    { name: 'Office Desk 120x60cm', sku: 'DSK-OFC-120', barcode: '8901234567900', unit: 'Piece', category: 'Furniture', price: 6499.99, costPrice: 4000.00, weight: 25.0, minStock: 5, maxStock: 40, directSale: true, description: '120x60cm office desk with cable management', orderNote: 'Assembly required - includes tools' },
    { name: 'Ergonomic Office Chair', sku: 'CHR-ERG-001', barcode: '8901234567901', unit: 'Piece', category: 'Furniture', price: 12999.99, costPrice: 8000.00, weight: 18.0, minStock: 5, maxStock: 30, directSale: true, description: 'Adjustable ergonomic office chair with lumbar support', orderNote: 'Pre-assembled - deliver in upright position' },
    { name: 'Bookshelf 3-Tier', sku: 'BKSH-3T', barcode: '8901234567902', unit: 'Piece', category: 'Furniture', price: 5499.99, costPrice: 3200.00, weight: 15.0, minStock: 5, maxStock: 25, directSale: true, description: '3-tier wooden bookshelf, 80cm width', orderNote: 'Flat-pack packaging' },
    { name: 'Cotton T-Shirt (white)', sku: 'TSH-COT-WH', barcode: '8901234567903', unit: 'Dozen', category: 'Clothing & Textiles', price: 3599.99, costPrice: 2200.00, weight: 2.0, minStock: 10, maxStock: 100, directSale: true, description: 'Premium cotton white t-shirt, assorted sizes', orderNote: null },
    { name: 'Denim Jeans', sku: 'JNS-DEN-001', barcode: '8901234567904', unit: 'Piece', category: 'Clothing & Textiles', price: 1299.99, costPrice: 750.00, weight: 0.7, minStock: 20, maxStock: 150, directSale: true, description: 'Classic fit denim jeans, assorted sizes', orderNote: null },
  ];

  const createdItems: Array<{ id: string; name: string; unitId: string; categoryId: string; price: number }> = [];
  for (const item of itemsData) {
    const existing = await prisma.item.findFirst({
      where: { tenantId: tenant.id, name: item.name },
    });
    if (!existing) {
      const created = await prisma.item.create({
        data: {
          tenantId: tenant.id,
          name: item.name,
          sku: item.sku,
          barcode: item.barcode,
          unitId: unitMap[item.unit],
          categoryId: catMap[item.category],
          price: item.price,
          costPrice: item.costPrice,
          weight: item.weight,
          minStock: item.minStock,
          maxStock: item.maxStock,
          directSale: item.directSale,
          description: item.description,
          orderNote: item.orderNote,
        },
      });
      createdItems.push({ id: created.id, name: created.name, unitId: created.unitId, categoryId: created.categoryId, price: Number(created.price) });
    } else {
      createdItems.push({ id: existing.id, name: existing.name, unitId: existing.unitId, categoryId: existing.categoryId, price: Number(existing.price) });
    }
  }
  console.log(`✅ ${createdItems.length} items seeded`);

  // 5d. Warehouses
  await prisma.warehouse.createMany({
    data: [
      { tenantId: tenant.id, name: 'Main Warehouse', location: 'Building A, Floor 1' },
      { tenantId: tenant.id, name: 'Secondary Warehouse', location: 'Building B' },
      { tenantId: tenant.id, name: 'Retail Store', location: 'Shop 5, Ground Floor' },
    ],
    skipDuplicates: true,
  });
  const warehouses = await prisma.warehouse.findMany({ where: { tenantId: tenant.id } });
  const whMap: Record<string, string> = {};
  warehouses.forEach((w) => { whMap[w.name] = w.id; });
  const [mainWhId, secWhId, retailWhId] = [whMap['Main Warehouse'], whMap['Secondary Warehouse'], whMap['Retail Store']];

  // 5e. GL Accounts (chart of accounts)
  await prisma.glAccount.createMany({
    data: [
      { tenantId: tenant.id, code: '1000', name: 'Cash - Main Account', type: 'ASSET' },
      { tenantId: tenant.id, code: '1010', name: 'Cash at Bank', type: 'ASSET' },
      { tenantId: tenant.id, code: '1100', name: 'Accounts Receivable', type: 'ASSET' },
      { tenantId: tenant.id, code: '1200', name: 'Inventory Asset', type: 'ASSET' },
      { tenantId: tenant.id, code: '1300', name: 'Prepaid Expenses', type: 'ASSET' },
      { tenantId: tenant.id, code: '1500', name: 'Fixed Assets', type: 'ASSET' },
      { tenantId: tenant.id, code: '2000', name: 'Accounts Payable', type: 'LIABILITY' },
      { tenantId: tenant.id, code: '2100', name: 'Accrued Expenses', type: 'LIABILITY' },
      { tenantId: tenant.id, code: '2200', name: 'Short-term Loans', type: 'LIABILITY' },
      { tenantId: tenant.id, code: '3000', name: 'Owner Equity', type: 'EQUITY' },
      { tenantId: tenant.id, code: '3100', name: 'Retained Earnings', type: 'EQUITY' },
      { tenantId: tenant.id, code: '4000', name: 'Sales Revenue', type: 'REVENUE' },
      { tenantId: tenant.id, code: '4100', name: 'Service Revenue', type: 'REVENUE' },
      { tenantId: tenant.id, code: '4900', name: 'Other Income', type: 'REVENUE' },
      { tenantId: tenant.id, code: '5000', name: 'Cost of Goods Sold', type: 'EXPENSE' },
      { tenantId: tenant.id, code: '6000', name: 'Operating Expenses', type: 'EXPENSE' },
      { tenantId: tenant.id, code: '6100', name: 'Salary Expense', type: 'EXPENSE' },
      { tenantId: tenant.id, code: '6200', name: 'Rent Expense', type: 'EXPENSE' },
      { tenantId: tenant.id, code: '6300', name: 'Utility Expense', type: 'EXPENSE' },
      { tenantId: tenant.id, code: '6400', name: 'Marketing Expense', type: 'EXPENSE' },
      { tenantId: tenant.id, code: '6500', name: 'Transport & Logistics Expense', type: 'EXPENSE' },
    ],
    skipDuplicates: true,
  });
  const glAccounts = await prisma.glAccount.findMany({ where: { tenantId: tenant.id } });
  const glMap: Record<string, string> = {};
  glAccounts.forEach((g) => { glMap[g.code] = g.id; });

  // 5f. Bank Accounts
  await prisma.bankAccount.createMany({
    data: [
      { tenantId: tenant.id, accountNumber: '1234567890', bankName: 'Vietcombank', accountHolder: 'Demo Company Ltd.', isActive: true },
      { tenantId: tenant.id, accountNumber: '0987654321', bankName: 'Techcombank', accountHolder: 'Demo Company Ltd.', isActive: true },
    ],
    skipDuplicates: true,
  });
  const bankAccounts = await prisma.bankAccount.findMany({ where: { tenantId: tenant.id } });
  const bankMap: Record<string, string> = {};
  bankAccounts.forEach((b) => { bankMap[b.bankName] = b.id; });

  // 5f-1. Branches (chi nhánh)
  await prisma.branch.createMany({
    data: [
      { tenantId: tenant.id, code: 'HQ', name: 'Head Office', address: '123 Nguyen Hue St, District 1, HCMC', isDefault: true },
      { tenantId: tenant.id, code: 'CN-HCM', name: 'Chi nhánh HCM', address: '456 Le Loi St, District 3, HCMC' },
      { tenantId: tenant.id, code: 'CN-HN', name: 'Chi nhánh Hà Nội', address: '78 Hang Bai, Hoan Kiem, Ha Noi' },
    ],
    skipDuplicates: true,
  });
  const branches = await prisma.branch.findMany({ where: { tenantId: tenant.id } });
  const branchMap: Record<string, string> = {};
  branches.forEach((b) => { branchMap[b.code] = b.id; });
  console.log(`✅ ${branches.length} branches seeded`);

  // 5f-2. Quỹ (cash accounts). `openingBalance` is the carried-in total as of
  // `openingDate`; every balance in the system is that number plus the SUM of
  // the fund's movements, so a fund can start with money that predates the
  // system without a fake phiếu thu.
  const cashAccountData = [
    { code: 'QUY-TM', name: 'Quỹ tiền mặt chính', kind: 'CASH' as const, branch: 'HQ', bank: null, gl: '1000', openingBalance: 50000, isDefault: true },
    { code: 'QUY-TM-HCM', name: 'Quỹ tiền mặt CN HCM', kind: 'CASH' as const, branch: 'CN-HCM', bank: null, gl: '1000', openingBalance: 12000, isDefault: false },
    { code: 'QUY-VCB', name: 'Tiền gửi Vietcombank', kind: 'BANK' as const, branch: 'HQ', bank: 'Vietcombank', gl: '1010', openingBalance: 250000, isDefault: false },
    { code: 'QUY-TCB', name: 'Tiền gửi Techcombank', kind: 'BANK' as const, branch: 'HQ', bank: 'Techcombank', gl: '1010', openingBalance: 300000, isDefault: false },
  ];

  // Opening date = the first of the month two months back, i.e. before every
  // movement the seed creates, so no seeded phiếu lands before its own fund.
  const openingDate = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 2, 1));

  for (const fund of cashAccountData) {
    await prisma.cashAccount.upsert({
      where: { tenantId_code: { tenantId: tenant.id, code: fund.code } },
      update: {},
      create: {
        tenantId: tenant.id,
        code: fund.code,
        name: fund.name,
        kind: fund.kind,
        branchId: branchMap[fund.branch],
        bankAccountId: fund.bank ? bankMap[fund.bank] : null,
        glAccountId: glMap[fund.gl],
        openingBalance: fund.openingBalance,
        openingDate,
        isDefault: fund.isDefault,
        isActive: true,
      },
    });
  }
  const cashAccounts = await prisma.cashAccount.findMany({ where: { tenantId: tenant.id } });
  const fundMap: Record<string, { id: string; branchId: string | null }> = {};
  cashAccounts.forEach((c) => { fundMap[c.code] = { id: c.id, branchId: c.branchId }; });
  console.log(`✅ ${cashAccounts.length} quỹ (cash accounts) seeded`);

  // 5f-3. Loại thu chi → GL mapping. `affectsPandL` is the flag KiotViet shows
  // as "hạch toán vào kết quả kinh doanh": a category pointed at revenue or
  // expense reaches the P&L, one pointed at a balance-sheet account does not.
  // Collecting an invoice is NOT income — the revenue was recognised when the
  // invoice was issued, so the receipt only clears Accounts Receivable.
  const cashGlMappingData = [
    { category: 'SALES_RECEIPT' as const, gl: '1100', affectsPandL: false },
    { category: 'CUSTOMER_REFUND_IN' as const, gl: '1100', affectsPandL: false },
    { category: 'SUPPLIER_REFUND_IN' as const, gl: '2000', affectsPandL: false },
    { category: 'LOAN_IN' as const, gl: '2200', affectsPandL: false },
    { category: 'CAPITAL_IN' as const, gl: '3000', affectsPandL: false },
    { category: 'OTHER_RECEIPT' as const, gl: '4900', affectsPandL: true },
    { category: 'PURCHASE_PAYMENT' as const, gl: '2000', affectsPandL: false },
    { category: 'SALARY_PAYMENT' as const, gl: '6100', affectsPandL: true },
    { category: 'RENT_PAYMENT' as const, gl: '6200', affectsPandL: true },
    { category: 'UTILITY_PAYMENT' as const, gl: '6300', affectsPandL: true },
    { category: 'TRANSPORT_PAYMENT' as const, gl: '6500', affectsPandL: true },
    { category: 'MARKETING_PAYMENT' as const, gl: '6400', affectsPandL: true },
    { category: 'CUSTOMER_REFUND_OUT' as const, gl: '1100', affectsPandL: false },
    { category: 'LOAN_REPAYMENT' as const, gl: '2200', affectsPandL: false },
    { category: 'OTHER_PAYMENT' as const, gl: '6000', affectsPandL: true },
  ];
  // TRANSFER_IN / TRANSFER_OUT are deliberately absent: a chuyển quỹ debits one
  // fund's cash account and credits the other's, so it needs no counter-account
  // and can never touch the income statement.

  for (const m of cashGlMappingData) {
    await prisma.cashGlMapping.upsert({
      where: { tenantId_category: { tenantId: tenant.id, category: m.category } },
      update: {},
      create: {
        tenantId: tenant.id,
        category: m.category,
        glAccountId: glMap[m.gl],
        affectsPandL: m.affectsPandL,
      },
    });
  }
  console.log(`✅ ${cashGlMappingData.length} cash → GL category mappings seeded`);

  // 5f-4. Accounting periods (chốt sổ). The two months before the current one
  // are CLOSED so a back-dated phiếu is rejected out of the box; the current
  // month is OPEN. A date with no row at all is treated as open.
  const monthStart = (offset: number) =>
    new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + offset, 1));
  const monthEnd = (offset: number) =>
    new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + offset + 1, 0));

  const periodData = [
    { offset: -2, status: 'CLOSED' as const },
    { offset: -1, status: 'OPEN' as const },
    { offset: 0, status: 'OPEN' as const },
  ];

  for (const p of periodData) {
    const start = monthStart(p.offset);
    await prisma.accountingPeriod.upsert({
      where: { tenantId_periodStart: { tenantId: tenant.id, periodStart: start } },
      update: {},
      create: {
        tenantId: tenant.id,
        name: start.toISOString().slice(0, 7),
        periodStart: start,
        periodEnd: monthEnd(p.offset),
        status: p.status,
        closedAt: p.status === 'CLOSED' ? new Date() : null,
        closedBy: p.status === 'CLOSED' ? adminUser.id : null,
        note: p.status === 'CLOSED' ? 'Đã chốt sổ' : null,
      },
    });
  }
  console.log(`✅ ${periodData.length} accounting periods seeded (1 closed)`);

  // 5g. Customers
  const customerData = [
    { name: 'ABC Trading Co.', email: 'info@abctrading.com', phone: '0901234567', address: '123 Nguyen Hue St, District 1, HCMC' },
    { name: 'XYZ Retail Ltd.', email: 'contact@xyzretail.vn', phone: '0909876543', address: '456 Le Loi St, District 3, HCMC' },
    { name: 'TechPro Solutions', email: 'sales@techpro.vn', phone: '0912345678', address: '789 Tran Hung Dao, District 5, HCMC' },
    { name: 'Minh Phat Company', email: 'info@minhphat.vn', phone: '0934567890', address: '321 Ly Thuong Kiet, Ha Noi' },
    { name: 'Anh Nguyen Distributor', email: 'order@anhnguyen.vn', phone: '0978901234', address: '654 Le Duan, Da Nang' },
  ];

  const createdCustomers: Array<{ id: string; name: string }> = [];
  for (const c of customerData) {
    const existing = await prisma.customer.findFirst({
      where: { tenantId: tenant.id, name: c.name },
    });
    if (!existing) {
      const created = await prisma.customer.create({
        data: { tenantId: tenant.id, ...c },
      });
      createdCustomers.push({ id: created.id, name: created.name });
    } else {
      createdCustomers.push({ id: existing.id, name: existing.name });
    }
  }
  console.log(`✅ ${createdCustomers.length} customers seeded`);

  // 5h. Suppliers
  const supplierData = [
    { name: 'Global Tech Supply Co.', email: 'sales@globaltech.com', phone: '0281234567', address: '12 Pasteur, District 1, HCMC' },
    { name: 'VietNam Materials Ltd.', email: 'info@vnmaterials.vn', phone: '0287654321', address: '34 Hai Ba Trung, District 3, HCMC' },
    { name: 'Asia Office Solutions', email: 'order@asiaoffice.vn', phone: '0241234567', address: '56 Hang Bai, Hoan Kiem, Ha Noi' },
    { name: 'Sunshine Apparel Corp.', email: 'contact@sunshineapparel.vn', phone: '0289876543', address: '78 Nguyen Van Linh, District 7, HCMC' },
  ];

  const createdSuppliers: Array<{ id: string; name: string }> = [];
  for (const s of supplierData) {
    const existing = await prisma.supplier.findFirst({
      where: { tenantId: tenant.id, name: s.name },
    });
    if (!existing) {
      const created = await prisma.supplier.create({
        data: { tenantId: tenant.id, ...s },
      });
      createdSuppliers.push({ id: created.id, name: created.name });
    } else {
      createdSuppliers.push({ id: existing.id, name: existing.name });
    }
  }
  console.log(`✅ ${createdSuppliers.length} suppliers seeded`);

  // 5i. Commission Tiers
  await prisma.commissionTier.createMany({
    data: [
      { tenantId: tenant.id, name: 'Entry Level', minRevenue: 0, maxRevenue: 50000000, rate: 0.01 },
      { tenantId: tenant.id, name: 'Intermediate', minRevenue: 50000000, maxRevenue: 200000000, rate: 0.025 },
      { tenantId: tenant.id, name: 'Senior', minRevenue: 200000000, maxRevenue: 500000000, rate: 0.04 },
      { tenantId: tenant.id, name: 'Executive', minRevenue: 500000000, maxRevenue: null, rate: 0.06 },
    ],
    skipDuplicates: true,
  });
  console.log(`✅ Commission tiers seeded`);

  // ── 6. Seed Transactional Data ──────────────────────────────────────────

  const today = new Date();
  const getDate = (daysAgo: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() - daysAgo);
    return d;
  };

  // 6a. Sales Orders
  const salesOrdersData = [
    { orderDate: getDate(30), customer: createdCustomers[0], status: 'CONFIRMED' as const, lines: [
      { itemIdx: 0, qty: 5 },   // Laptop Pro 15"
      { itemIdx: 1, qty: 20 },  // Wireless Mouse
    ]},
    { orderDate: getDate(25), customer: createdCustomers[1], status: 'INVOICED' as const, lines: [
      { itemIdx: 2, qty: 10 },  // LED Monitor
      { itemIdx: 3, qty: 15 },  // Mechanical Keyboard
    ]},
    { orderDate: getDate(20), customer: createdCustomers[2], status: 'DRAFT' as const, lines: [
      { itemIdx: 4, qty: 30 },  // USB-C Hub
      { itemIdx: 0, qty: 3 },   // Laptop Pro 15"
    ]},
    { orderDate: getDate(15), customer: createdCustomers[0], status: 'PARTIALLY_INVOICED' as const, lines: [
      { itemIdx: 5, qty: 100 }, // A4 Paper
      { itemIdx: 6, qty: 50 },  // Ballpoint Pen
    ]},
    { orderDate: getDate(10), customer: createdCustomers[3], status: 'CONFIRMED' as const, lines: [
      { itemIdx: 15, qty: 8 },  // Office Desk
      { itemIdx: 16, qty: 8 },  // Ergonomic Chair
    ]},
    { orderDate: getDate(7), customer: createdCustomers[4], status: 'CANCELLED' as const, lines: [
      { itemIdx: 18, qty: 20 }, // T-Shirts
      { itemIdx: 19, qty: 15 }, // Denim Jeans
    ]},
    { orderDate: getDate(5), customer: createdCustomers[2], status: 'DRAFT' as const, lines: [
      { itemIdx: 1, qty: 100 },  // Wireless Mouse
      { itemIdx: 4, qty: 50 },   // USB-C Hub
    ]},
    { orderDate: getDate(3), customer: createdCustomers[1], status: 'CONFIRMED' as const, lines: [
      { itemIdx: 7, qty: 200 },  // Sticky Notes
      { itemIdx: 8, qty: 50 },   // File Folder
    ]},
  ];

  const createdSalesOrders: Array<{ id: string; soNumber: number }> = [];
  for (let i = 0; i < salesOrdersData.length; i++) {
    const so = salesOrdersData[i];
    const existing = await prisma.salesOrder.findFirst({
      where: { tenantId: tenant.id, customerId: so.customer.id, orderDate: so.orderDate },
    });
    if (!existing) {
      const created = await prisma.salesOrder.create({
        data: {
          tenantId: tenant.id,
          customerId: so.customer.id,
          orderDate: so.orderDate,
          status: so.status,
          lines: {
            create: so.lines.map((l) => ({
              itemId: createdItems[l.itemIdx].id,
              quantity: l.qty,
              unitPrice: createdItems[l.itemIdx].price,
            })),
          },
        },
      });
      createdSalesOrders.push({ id: created.id, soNumber: i + 1 });
    } else {
      createdSalesOrders.push({ id: existing.id, soNumber: i + 1 });
    }
  }
  console.log(`✅ ${salesOrdersData.length} sales orders seeded`);

  // 6b. Sales Invoices
  const salesInvoicesData = [
    { invoiceDate: getDate(28), customer: createdCustomers[0], soIdx: 0, totalAmount: 136999.85, status: 'PAID' as const },
    { invoiceDate: getDate(23), customer: createdCustomers[1], soIdx: 1, totalAmount: 127499.35, status: 'PAID' as const },
    { invoiceDate: getDate(12), customer: createdCustomers[0], soIdx: 3, totalAmount: 34998.50, status: 'PARTIALLY_PAID' as const },
    { invoiceDate: getDate(2), customer: createdCustomers[2], soIdx: null, totalAmount: 250000.00, status: 'UNPAID' as const },
  ];

  // We also create direct invoices (not linked to SO)
  // SO invoices linked to SO line items
  for (let i = 0; i < 3; i++) {
    const inv = salesInvoicesData[i];
    const existing = await prisma.salesInvoice.findFirst({
      where: { tenantId: tenant.id, customerId: inv.customer.id, invoiceDate: inv.invoiceDate },
    });
    if (!existing) {
      const so = createdSalesOrders[inv.soIdx!];
      await prisma.salesInvoice.create({
        data: {
          tenantId: tenant.id,
          soId: so.id,
          customerId: inv.customer.id,
          invoiceDate: inv.invoiceDate,
          totalAmount: inv.totalAmount,
          status: inv.status,
          lines: {
            create: (await prisma.salesOrderLine.findMany({ where: { soId: so.id } })).map((l) => ({
              itemId: l.itemId,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
            })),
          },
        },
      });
    }
  }

  // Direct invoice (no SO)
  const directInv = salesInvoicesData[3];
  const existingDirect = await prisma.salesInvoice.findFirst({
    where: { tenantId: tenant.id, customerId: directInv.customer.id, invoiceDate: directInv.invoiceDate },
  });
  if (!existingDirect) {
    await prisma.salesInvoice.create({
      data: {
        tenantId: tenant.id,
        customerId: directInv.customer.id,
        invoiceDate: directInv.invoiceDate,
        totalAmount: directInv.totalAmount,
        status: directInv.status,
        lines: {
          create: [
            { itemId: createdItems[12].id, quantity: 50, unitPrice: createdItems[12].price }, // PVC Granules
            { itemId: createdItems[10].id, quantity: 30, unitPrice: createdItems[10].price }, // Aluminum Ingot
          ],
        },
      },
    });
  }
  console.log(`✅ ${salesInvoicesData.length} sales invoices seeded`);

  // 6c. Purchase Orders
  const purchaseOrdersData = [
    { orderDate: getDate(35), supplier: createdSuppliers[0], status: 'RECEIVED' as const, lines: [
      { itemIdx: 0, qty: 10 },  // Laptop Pro
      { itemIdx: 1, qty: 100 }, // Wireless Mouse
    ]},
    { orderDate: getDate(28), supplier: createdSuppliers[1], status: 'RECEIVED' as const, lines: [
      { itemIdx: 9, qty: 500 },  // Steel Sheet
      { itemIdx: 10, qty: 300 }, // Aluminum Ingot
    ]},
    { orderDate: getDate(18), supplier: createdSuppliers[2], status: 'PARTIALLY_RECEIVED' as const, lines: [
      { itemIdx: 5, qty: 500 },  // A4 Paper
      { itemIdx: 6, qty: 200 },  // Ballpoint Pen
      { itemIdx: 7, qty: 300 },  // Sticky Notes
    ]},
    { orderDate: getDate(8), supplier: createdSuppliers[0], status: 'SENT' as const, lines: [
      { itemIdx: 2, qty: 15 },  // LED Monitor
      { itemIdx: 3, qty: 30 },  // Mechanical Keyboard
    ]},
    { orderDate: getDate(2), supplier: createdSuppliers[3], status: 'DRAFT' as const, lines: [
      { itemIdx: 18, qty: 100 }, // T-Shirts
      { itemIdx: 19, qty: 60 },  // Denim Jeans
    ]},
  ];

  const createdPurchaseOrders: Array<{ id: string }> = [];
  for (let i = 0; i < purchaseOrdersData.length; i++) {
    const po = purchaseOrdersData[i];
    const existing = await prisma.purchaseOrder.findFirst({
      where: { tenantId: tenant.id, supplierId: po.supplier.id, orderDate: po.orderDate },
    });
    if (!existing) {
      const created = await prisma.purchaseOrder.create({
        data: {
          tenantId: tenant.id,
          supplierId: po.supplier.id,
          orderDate: po.orderDate,
          status: po.status,
          lines: {
            create: po.lines.map((l) => ({
              itemId: createdItems[l.itemIdx].id,
              quantity: l.qty,
              unitPrice: createdItems[l.itemIdx].price * 0.7, // Purchase price = 70% of selling price
            })),
          },
        },
      });
      createdPurchaseOrders.push({ id: created.id });
    } else {
      createdPurchaseOrders.push({ id: existing.id });
    }
  }
  console.log(`✅ ${purchaseOrdersData.length} purchase orders seeded`);

  // 6d. Purchase Invoices
  const purchaseInvoicesData = [
    { invoiceDate: getDate(33), supplier: createdSuppliers[0], poIdx: 0, totalAmount: 184998.30, status: 'PAID' as const },
    { invoiceDate: getDate(26), supplier: createdSuppliers[1], poIdx: 1, totalAmount: 34494.50, status: 'PAID' as const },
    { invoiceDate: getDate(15), supplier: createdSuppliers[2], poIdx: 2, totalAmount: 11998.00, status: 'PARTIALLY_PAID' as const },
    { invoiceDate: getDate(5), supplier: createdSuppliers[0], poIdx: 3, totalAmount: 20999.85, status: 'UNPAID' as const },
  ];

  for (let i = 0; i < purchaseInvoicesData.length; i++) {
    const inv = purchaseInvoicesData[i];
    const existing = await prisma.purchaseInvoice.findFirst({
      where: { tenantId: tenant.id, supplierId: inv.supplier.id, invoiceDate: inv.invoiceDate },
    });
    if (!existing) {
      const po = createdPurchaseOrders[inv.poIdx];
      await prisma.purchaseInvoice.create({
        data: {
          tenantId: tenant.id,
          poId: po.id,
          supplierId: inv.supplier.id,
          invoiceDate: inv.invoiceDate,
          totalAmount: inv.totalAmount,
          status: inv.status,
          lines: {
            create: (await prisma.purchaseOrderLine.findMany({ where: { poId: po.id } })).map((l) => ({
              itemId: l.itemId,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
            })),
          },
        },
      });
    }
  }
  console.log(`✅ ${purchaseInvoicesData.length} purchase invoices seeded`);

  // 6e. Inventory Transactions
  const inventoryTxnsData = [
    // Purchase receipts (stock in)
    { itemIdx: 0, toWh: mainWhId, qty: 10, txnDate: getDate(33), type: 'PURCHASE_RECEIPT' as const },
    { itemIdx: 1, toWh: mainWhId, qty: 100, txnDate: getDate(33), type: 'PURCHASE_RECEIPT' as const },
    { itemIdx: 9, toWh: mainWhId, qty: 500, txnDate: getDate(25), type: 'PURCHASE_RECEIPT' as const },
    { itemIdx: 10, toWh: secWhId, qty: 300, txnDate: getDate(25), type: 'PURCHASE_RECEIPT' as const },
    { itemIdx: 5, toWh: mainWhId, qty: 500, txnDate: getDate(16), type: 'PURCHASE_RECEIPT' as const },
    { itemIdx: 6, toWh: mainWhId, qty: 200, txnDate: getDate(16), type: 'PURCHASE_RECEIPT' as const },
    // Sales shipments (stock out)
    { itemIdx: 0, fromWh: mainWhId, qty: -5, txnDate: getDate(28), type: 'SALES_SHIPMENT' as const },
    { itemIdx: 1, fromWh: mainWhId, qty: -20, txnDate: getDate(28), type: 'SALES_SHIPMENT' as const },
    { itemIdx: 2, fromWh: mainWhId, qty: -10, txnDate: getDate(23), type: 'SALES_SHIPMENT' as const },
    { itemIdx: 3, fromWh: mainWhId, qty: -15, txnDate: getDate(23), type: 'SALES_SHIPMENT' as const },
    { itemIdx: 5, fromWh: mainWhId, qty: -100, txnDate: getDate(12), type: 'SALES_SHIPMENT' as const },
    { itemIdx: 6, fromWh: mainWhId, qty: -50, txnDate: getDate(12), type: 'SALES_SHIPMENT' as const },
    // Transfer
    { itemIdx: 1, fromWh: mainWhId, toWh: retailWhId, qty: 20, txnDate: getDate(10), type: 'TRANSFER' as const },
    { itemIdx: 4, fromWh: mainWhId, toWh: retailWhId, qty: 15, txnDate: getDate(10), type: 'TRANSFER' as const },
    // Adjustment
    { itemIdx: 1, toWh: mainWhId, qty: 2, txnDate: getDate(5), type: 'ADJUSTMENT' as const },
    // Return
    { itemIdx: 16, fromWh: mainWhId, qty: -1, txnDate: getDate(3), type: 'RETURN' as const },
  ];

  let txnCount = 0;
  for (const txn of inventoryTxnsData) {
    await prisma.inventoryTxn.create({
      data: {
        tenantId: tenant.id,
        itemId: createdItems[txn.itemIdx].id,
        fromWhId: txn.fromWh || (txn.qty < 0 ? mainWhId : null),
        toWhId: txn.toWh || (txn.qty > 0 ? mainWhId : null),
        quantity: Math.abs(txn.qty),
        txnDate: txn.txnDate,
        txnType: txn.type,
      },
    });
    txnCount++;
  }
  console.log(`✅ ${txnCount} inventory transactions seeded`);

  // 6f. Serial Numbers (for electronics items)
  const serialItems = [0, 1, 2, 3]; // Items that typically have serial numbers
  let serialCount = 0;
  for (const itemIdx of serialItems) {
    for (let j = 0; j < 5; j++) {
      const serialCode = `${createdItems[itemIdx].name.substring(0, 3).toUpperCase()}-${String(j + 1).padStart(4, '0')}-${Date.now()}`;
      const existing = await prisma.serialNumber.findFirst({
        where: { tenantId: tenant.id, serialCode },
      });
      if (!existing) {
        await prisma.serialNumber.create({
          data: {
            tenantId: tenant.id,
            itemId: createdItems[itemIdx].id,
            serialCode,
            status: j < 3 ? 'AVAILABLE' : 'SOLD',
          },
        });
        serialCount++;
      }
    }
  }
  console.log(`✅ ${serialCount} serial numbers seeded`);

  // 6g. Journal Entries
  const journalEntriesData = [
    { entryDate: getDate(28), description: 'Sales revenue - SO#1', lines: [
      { accountCode: '4000', credit: 136999.85 },
      { accountCode: '1100', debit: 136999.85 },
    ]},
    { entryDate: getDate(23), description: 'Sales revenue - SO#2', lines: [
      { accountCode: '4000', credit: 127499.35 },
      { accountCode: '1100', debit: 127499.35 },
    ]},
    { entryDate: getDate(33), description: 'Purchase of inventory - PO#1', lines: [
      { accountCode: '1200', debit: 184998.30 },
      { accountCode: '2000', credit: 184998.30 },
    ]},
    { entryDate: getDate(25), description: 'Purchase of raw materials - PO#2', lines: [
      { accountCode: '1200', debit: 34494.50 },
      { accountCode: '2000', credit: 34494.50 },
    ]},
    { entryDate: getDate(28), description: 'COGS - SO#1 shipment', lines: [
      { accountCode: '5000', debit: 70000.00 },
      { accountCode: '1200', credit: 70000.00 },
    ]},
    { entryDate: getDate(23), description: 'COGS - SO#2 shipment', lines: [
      { accountCode: '5000', debit: 65000.00 },
      { accountCode: '1200', credit: 65000.00 },
    ]},
    { entryDate: getDate(31), description: 'Monthly rent expense', lines: [
      { accountCode: '6200', debit: 25000.00 },
      { accountCode: '1000', credit: 25000.00 },
    ]},
    { entryDate: getDate(31), description: 'Monthly salary expense', lines: [
      { accountCode: '6100', debit: 85000.00 },
      { accountCode: '1000', credit: 85000.00 },
    ]},
  ];

  for (const je of journalEntriesData) {
    await prisma.journalEntry.create({
      data: {
        tenantId: tenant.id,
        entryDate: je.entryDate,
        description: je.description,
        lines: {
          create: je.lines.map((l) => ({
            accountId: glMap[l.accountCode],
            debit: l.debit || 0,
            credit: l.credit || 0,
          })),
        },
      },
    });
  }
  console.log(`✅ ${journalEntriesData.length} journal entries seeded`);

  // 6h. Cash Transactions (phiếu thu / phiếu chi)
  //
  // Codes keep the legacy RCPT-/PAY- prefixes on purpose: the running system
  // mints PT-YYYYMMDD-NNN / PC-YYYYMMDD-NNN from `document_counters`, so seeded
  // history can never collide with a number the app is about to issue.
  //
  // Every row names the quỹ it moves through — a movement with no fund cannot be
  // reconciled against a till count or a bank statement.
  const cashTxnsData = [
    { code: 'RCPT-0001', type: 'RECEIPT' as const, method: 'BANK_TRANSFER' as const, category: 'SALES_RECEIPT' as const, amount: 136999.85, customer: createdCustomers[0], bank: 'Vietcombank', fund: 'QUY-VCB', txnDate: getDate(28), note: 'Payment for SO#1 invoice' },
    { code: 'RCPT-0002', type: 'RECEIPT' as const, method: 'BANK_TRANSFER' as const, category: 'SALES_RECEIPT' as const, amount: 127499.35, customer: createdCustomers[1], bank: 'Vietcombank', fund: 'QUY-VCB', txnDate: getDate(23), note: 'Payment for SO#2 invoice' },
    { code: 'RCPT-0003', type: 'RECEIPT' as const, method: 'CASH' as const, category: 'SALES_RECEIPT' as const, amount: 15000.00, customer: createdCustomers[0], bank: null, fund: 'QUY-TM', txnDate: getDate(12), note: 'Partial payment for SO#4' },
    { code: 'PAY-0001', type: 'PAYMENT' as const, method: 'BANK_TRANSFER' as const, category: 'PURCHASE_PAYMENT' as const, amount: 184998.30, supplier: createdSuppliers[0], bank: 'Techcombank', fund: 'QUY-TCB', txnDate: getDate(31), note: 'Payment for PO#1 invoice' },
    { code: 'PAY-0002', type: 'PAYMENT' as const, method: 'BANK_TRANSFER' as const, category: 'PURCHASE_PAYMENT' as const, amount: 34494.50, supplier: createdSuppliers[1], bank: 'Techcombank', fund: 'QUY-TCB', txnDate: getDate(24), note: 'Payment for PO#2 invoice' },
    { code: 'PAY-0003', type: 'PAYMENT' as const, method: 'BANK_TRANSFER' as const, category: 'RENT_PAYMENT' as const, amount: 25000.00, supplier: null, bank: 'Vietcombank', fund: 'QUY-VCB', txnDate: getDate(29), note: 'Monthly office rent' },
    { code: 'PAY-0004', type: 'PAYMENT' as const, method: 'BANK_TRANSFER' as const, category: 'SALARY_PAYMENT' as const, amount: 85000.00, supplier: null, bank: 'Vietcombank', fund: 'QUY-VCB', txnDate: getDate(30), note: 'Monthly salaries' },
    { code: 'PAY-0005', type: 'PAYMENT' as const, method: 'CASH' as const, category: 'UTILITY_PAYMENT' as const, amount: 5500.00, supplier: null, bank: null, fund: 'QUY-TM', txnDate: getDate(28), note: 'Electricity & water bill' },
    { code: 'RCPT-0004', type: 'RECEIPT' as const, method: 'CASH' as const, category: 'OTHER_RECEIPT' as const, amount: 3000.00, customer: null, bank: null, fund: 'QUY-TM', txnDate: getDate(26), note: 'Sale of scrap materials' },
    { code: 'PAY-0006', type: 'PAYMENT' as const, method: 'BANK_TRANSFER' as const, category: 'TRANSPORT_PAYMENT' as const, amount: 8200.00, supplier: null, bank: 'Techcombank', fund: 'QUY-TCB', txnDate: getDate(22), note: 'Logistics & shipping fees' },
    { code: 'RCPT-0005', type: 'RECEIPT' as const, method: 'CASH' as const, category: 'CAPITAL_IN' as const, amount: 20000.00, customer: null, bank: null, fund: 'QUY-TM-HCM', txnDate: getDate(20), note: 'Cấp vốn ban đầu cho quỹ CN HCM' },
  ];

  // `seq` and `balanceAfter` are the denormalised running ledger the app assigns
  // under a row lock. Seeding them by hand means walking each fund's movements
  // in date order, which is also the order the API would have created them in.
  const bySeqDate = [...cashTxnsData].sort((a, b) => a.txnDate.getTime() - b.txnDate.getTime());
  const runningSeq: Record<string, number> = {};
  const runningBalance: Record<string, number> = {};
  cashAccounts.forEach((c) => {
    runningSeq[c.code] = 0;
    runningBalance[c.code] = Number(c.openingBalance);
  });

  let cashTxnsCreated = 0;
  for (const txn of bySeqDate) {
    const fund = fundMap[txn.fund];
    runningSeq[txn.fund] += 1;
    runningBalance[txn.fund] +=
      txn.type === 'RECEIPT' ? txn.amount : -txn.amount;

    const existing = await prisma.cashTransaction.findFirst({
      where: { tenantId: tenant.id, code: txn.code },
    });
    if (!existing) {
      await prisma.cashTransaction.create({
        data: {
          tenantId: tenant.id,
          code: txn.code,
          type: txn.type,
          method: txn.method,
          category: txn.category,
          amount: txn.amount,
          cashAccountId: fund.id,
          branchId: fund.branchId,
          seq: runningSeq[txn.fund],
          balanceAfter: runningBalance[txn.fund].toFixed(4),
          customerId: txn.customer?.id || null,
          supplierId: txn.supplier?.id || null,
          bankAccountId: txn.bank ? bankMap[txn.bank] : null,
          note: txn.note,
          txnDate: txn.txnDate,
          createdBy: adminUser.id,
        },
      });
      cashTxnsCreated += 1;
    }
  }
  console.log(
    `✅ ${cashTxnsData.length} cash transactions seeded (${cashTxnsCreated} new)`,
  );

  // ── 7. Summary ──────────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════');
  console.log('🎉 SEED COMPLETED SUCCESSFULLY!');
  console.log('═══════════════════════════════════════════');
  console.log('📊 Data Summary:');
  console.log(`   Permissions     : ${permissionData.length}`);
  console.log(`   Roles           : 5`);
  console.log(`   Users           : ${demoUsers.length + 1}`);
  console.log(`   Units           : ${units.length}`);
  console.log(`   Categories      : ${categories.length}`);
  console.log(`   Items           : ${createdItems.length}`);
  console.log(`   Warehouses      : ${warehouses.length}`);
  console.log(`   GL Accounts     : ${glAccounts.length}`);
  console.log(`   Bank Accounts   : ${bankAccounts.length}`);
  console.log(`   Branches        : ${branches.length}`);
  console.log(`   Quỹ (funds)     : ${cashAccounts.length}`);
  console.log(`   Cash→GL Mappings: ${cashGlMappingData.length}`);
  console.log(`   Periods         : ${periodData.length}`);
  console.log(`   Customers       : ${createdCustomers.length}`);
  console.log(`   Suppliers       : ${createdSuppliers.length}`);
  console.log(`   Commission Tiers: 4`);
  console.log(`   Sales Orders    : ${salesOrdersData.length}`);
  console.log(`   Sales Invoices  : ${salesInvoicesData.length}`);
  console.log(`   Purchase Orders : ${purchaseOrdersData.length}`);
  console.log(`   Purchase Invoices: ${purchaseInvoicesData.length}`);
  console.log(`   Inventory Txns  : ${txnCount}`);
  console.log(`   Serial Numbers  : ${serialCount}`);
  console.log(`   Journal Entries : ${journalEntriesData.length}`);
  console.log(`   Cash Txns       : ${cashTxnsData.length}`);
  console.log('\n📋 Login Credentials:');
  console.log('   Tenant    : demo-company');
  console.log('   Super Admin: admin@demo-company.com / Admin@1234');
  console.log('   Sales Mgr : sales@demo-company.com / Test@1234');
  console.log('   Purch Mgr : purchase@demo-company.com / Test@1234');
  console.log('   User 1    : user1@demo-company.com / Test@1234');
  console.log('   User 2    : user2@demo-company.com / Test@1234');
  console.log('   Admin 2   : admin2@demo-company.com / Test@1234');
  console.log('═══════════════════════════════════════════\n');
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });