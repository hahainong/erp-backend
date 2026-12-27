/**
 * @file public.decorator.ts
 * @description Route decorator that marks an endpoint as publicly accessible,
 * bypassing the global {@link JwtAuthGuard}.
 *
 * Usage:
 * ```typescript
 * @Public()
 * @Post('login')
 * login(@Body() dto: LoginDto) { ... }
 * ```
 *
 * The guard reads the `IS_PUBLIC_KEY` metadata via NestJS `Reflector` and
 * short-circuits authentication when the flag is `true`.
 *
 * @module Common/Decorators
 */
import { SetMetadata } from '@nestjs/common';

/** Metadata key used by {@link JwtAuthGuard} to detect public routes. */
export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Marks a controller method (or entire controller) as publicly accessible.
 * The global JWT guard will skip token validation for decorated routes.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
