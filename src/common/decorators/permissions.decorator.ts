/**
 * @file permissions.decorator.ts
 * @description Route decorator that declares the fine-grained permissions
 * required to access an endpoint.
 *
 * Permissions follow the `{resource}:{action}` naming convention, e.g.:
 * - `sales_order:create`
 * - `customer:read`
 * - `gl_account:update`
 *
 * The {@link PermissionsGuard} reads this metadata via NestJS `Reflector` and
 * compares it against the `permissions` array embedded in the user's JWT.
 * Users with the `super_admin` role bypass all permission checks.
 *
 * Usage:
 * ```typescript
 * @Post()
 * @Permissions('sales_order:create')
 * create(@Body() dto: CreateSalesOrderDto) { ... }
 *
 * // Multiple permissions — user must have ALL of them
 * @Get(':id')
 * @Permissions('sales_order:read', 'customer:read')
 * findOne(...) { ... }
 * ```
 *
 * @module Common/Decorators
 */
import { SetMetadata } from '@nestjs/common';

/** Metadata key used by {@link PermissionsGuard} to retrieve required permissions. */
export const PERMISSIONS_KEY = 'permissions';

/**
 * Declares one or more permissions required to access the decorated route.
 * The guard enforces that the authenticated user holds **all** listed permissions.
 *
 * @param permissions - One or more `resource:action` permission strings.
 */
export const Permissions = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);
