import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const tables = [
    'tenant', 'user', 'role', 'permission', 'userRole', 'rolePermission', 'refreshToken',
    'customer', 'supplier', 'unit', 'category', 'item', 'warehouse',
    'glAccount', 'journalEntry', 'journalLine',
    'salesOrder', 'salesOrderLine', 'salesInvoice', 'salesInvoiceLine',
    'purchaseOrder', 'purchaseOrderLine', 'purchaseInvoice', 'purchaseInvoiceLine',
    'inventoryTxn', 'serialNumber', 'bankAccount', 'cashTransaction', 'commissionTier',
  ];

  const counts: Record<string, number> = {};

  for (const table of tables) {
    const model = (prisma as any)[table];
    if (model && typeof model.count === 'function') {
      const count = await model.count();
      counts[table] = count;
    }
  }

  console.log('\n📊 Database Record Counts:');
  console.log('═══════════════════════════════');
  for (const [table, count] of Object.entries(counts).sort()) {
    console.log(`   ${table.padEnd(25)} ${String(count).padStart(5)}`);
  }
  console.log('═══════════════════════════════\n');

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
