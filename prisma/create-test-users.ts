import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

async function main() {
  const prisma = new PrismaClient();

  const tenant = await prisma.tenant.findUnique({ where: { slug: 'demo-company' } });
  if (!tenant) {
    console.log('❌ Tenant not found. Run seed first: npm run db:seed');
    return;
  }

  const roles = await prisma.role.findMany();
  const roleMap: Record<string, string> = {};
  roles.forEach((r) => { roleMap[r.name] = r.id; });

  const passwordHash = await bcrypt.hash('Test@1234', 12);

  const users = [
    { email: 'sales@demo-company.com', firstName: 'Sales', lastName: 'Manager', roles: ['sales_manager'] },
    { email: 'purchase@demo-company.com', firstName: 'Purchase', lastName: 'Manager', roles: ['purchase_manager'] },
    { email: 'user1@demo-company.com', firstName: 'Alice', lastName: 'Johnson', roles: ['user'] },
    { email: 'user2@demo-company.com', firstName: 'Bob', lastName: 'Smith', roles: ['user'] },
    { email: 'admin2@demo-company.com', firstName: 'Jane', lastName: 'Doe', roles: ['admin'] },
  ];

  for (const u of users) {
    const existing = await prisma.user.findUnique({
      where: { tenantId_email: { tenantId: tenant.id, email: u.email } },
    });
    if (existing) {
      console.log(`⏭️  Skipped (exists): ${u.email}`);
      continue;
    }
    await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: u.email,
        firstName: u.firstName,
        lastName: u.lastName,
        passwordHash,
        roles: {
          create: u.roles.map((r) => ({ roleId: roleMap[r] })),
        },
      },
    });
    console.log(`✅ Created: ${u.email} / Test@1234`);
  }

  // Show all users
  const allUsers = await prisma.user.findMany({
    where: { tenantId: tenant.id },
    select: { email: true, firstName: true, lastName: true },
    orderBy: { createdAt: 'asc' },
  });
  console.log('\n📋 All users in demo-company:');
  allUsers.forEach((u) => console.log(`   - ${u.firstName} ${u.lastName} <${u.email}>`));

  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });