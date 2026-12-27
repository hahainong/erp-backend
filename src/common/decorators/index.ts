/**
 * @file index.ts
 * @description Barrel export for all custom NestJS parameter and route decorators.
 *
 * Exported decorators:
 * - {@link CurrentUser}   — injects the full authenticated user object.
 * - {@link CurrentTenant} — injects the caller's `tenantId` string.
 * - {@link Public}        — marks a route as publicly accessible (no JWT required).
 * - {@link Permissions}   — declares required `resource:action` permissions.
 * - {@link QueryBoolean}  — optional boolean query param that honours `?flag=false`.
 *
 * @module Common/Decorators
 */
export * from './current-user.decorator';
export * from './current-tenant.decorator';
export * from './public.decorator';
export * from './permissions.decorator';
export * from './query-boolean.decorator';
