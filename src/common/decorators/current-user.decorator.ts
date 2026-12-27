/**
 * @file current-user.decorator.ts
 * @description Parameter decorator that extracts the authenticated user object
 * from the current HTTP request.
 *
 * The user object is populated by {@link JwtStrategy.validate} after a
 * successful JWT verification and has the shape:
 * ```typescript
 * {
 *   userId:      string;   // UUID of the authenticated user
 *   email:       string;
 *   tenantId:    string;   // UUID of the user's tenant
 *   roles:       string[]; // e.g. ['sales_manager']
 *   permissions: string[]; // e.g. ['sales_order:create', 'customer:read']
 * }
 * ```
 *
 * Usage:
 * ```typescript
 * @Get('me')
 * getMe(@CurrentUser() user: JwtPayload) {
 *   return this.usersService.findOne(user.tenantId, user.userId);
 * }
 * ```
 *
 * @module Common/Decorators
 */
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * Injects the full `request.user` object set by the JWT strategy.
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
