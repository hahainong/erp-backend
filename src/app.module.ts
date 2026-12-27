import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { WinstonModule } from 'nest-winston';
import * as winston from 'winston';

import { DatabaseModule } from './database/database.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { RolesModule } from './modules/roles/roles.module';
import { PermissionsModule } from './modules/permissions/permissions.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { CustomersModule } from './modules/customers/customers.module';
import { SuppliersModule } from './modules/suppliers/suppliers.module';
import { ItemsModule } from './modules/items/items.module';
import { WarehousesModule } from './modules/warehouses/warehouses.module';
import { UnitsModule } from './modules/units/units.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { GlAccountsModule } from './modules/gl-accounts/gl-accounts.module';
import { SalesOrdersModule } from './modules/sales-orders/sales-orders.module';
import { SalesInvoicesModule, PurchaseInvoicesModule, SerialNumbersModule, JournalEntriesModule } from './modules/remaining.modules';
import { PurchaseOrdersModule } from './modules/purchase-orders/purchase-orders.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { BankAccountsModule } from './modules/bank-accounts/bank-accounts.module';
import { CashBookModule } from './modules/cash-book/cash-book.module';
import { CashTransactionsModule } from './modules/cash-transactions/cash-transactions.module';
import { PartnersModule } from './modules/partners/partners.module';
import { ReportsModule } from './modules/reports/reports.module';

@Module({
  imports: [
    // ── Config ──────────────────────────────────────────────────────────
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env' }),

    // ── Logger ──────────────────────────────────────────────────────────
    WinstonModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        transports: [
          new winston.transports.Console({
            format: winston.format.combine(
              winston.format.timestamp(),
              winston.format.colorize(),
              winston.format.printf(
                ({ timestamp, level, message, context }) =>
                  `${timestamp} [${context}] ${level}: ${message}`,
              ),
            ),
          }),
          ...(config.get('NODE_ENV') === 'production'
            ? [
                new winston.transports.File({
                  filename: 'logs/error.log',
                  level: 'error',
                  format: winston.format.combine(
                    winston.format.timestamp(),
                    winston.format.json(),
                  ),
                }),
                new winston.transports.File({
                  filename: 'logs/combined.log',
                  format: winston.format.combine(
                    winston.format.timestamp(),
                    winston.format.json(),
                  ),
                }),
              ]
            : []),
        ],
      }),
    }),

    // ── Rate Limiting ────────────────────────────────────────────────────
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [
        {
          ttl: config.get('THROTTLE_TTL', 60000),
          limit: config.get('THROTTLE_LIMIT', 100),
        },
      ],
    }),

    // ── Infrastructure ───────────────────────────────────────────────────
    DatabaseModule,

    // ── Feature Modules ──────────────────────────────────────────────────
    AuthModule,
    UsersModule,
    RolesModule,
    PermissionsModule,
    TenantsModule,
    CustomersModule,
    SuppliersModule,
    PartnersModule,
    ItemsModule,
    WarehousesModule,
    UnitsModule,
    CategoriesModule,
    GlAccountsModule,
    SalesOrdersModule,
    SalesInvoicesModule,
    PurchaseOrdersModule,
    PurchaseInvoicesModule,
    InventoryModule,
    SerialNumbersModule,
    JournalEntriesModule,
    BankAccountsModule,
    CashBookModule,
    CashTransactionsModule,
    ReportsModule,
  ],
})
export class AppModule {}
