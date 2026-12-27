/**
 * @file current-tenant.decorator.ts
 * @description Parameter decorator that extracts the `tenantId` of the
 * authenticated user from the current HTTP request.
 *
 * The `tenantId` is embedded in the JWT payload by {@link AuthService} at
 * login time and validated on every request by {@link JwtStrategy}.
 *
 * Usage:
 * ```typescript
 * @Get()
 * findAll(@CurrentTenant() tenantId: string) {
 *   return this.customersService.findAll(tenantId);
 * }
 * ```
 *
 * This decorator is the primary mechanism for **tenant isolation** — every
 * service method receives the caller's `tenantId` so that Prisma queries are
 * automatically scoped to the correct tenant's rows.
 *
 * @module Common/Decorators
 */
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * Injects `request.user.tenantId` (a UUID string) into the decorated parameter.
 * Returns `undefined` on unauthenticated requests (public routes).
 */
export const CurrentTenant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    return request.user?.tenantId;
  },
);
