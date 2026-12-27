/**
 * @file query-boolean.decorator.ts
 * @description Makes an optional `boolean` query parameter behave the way callers
 * expect: `?flag=false` means false.
 *
 * `ValidationPipe({ transform: true, transformOptions: { enableImplicitConversion: true } })`
 * converts a query string to the property's design type with plain `Boolean(value)`,
 * and `Boolean('false') === true`. Every string except `''` therefore arrives as
 * `true`, so a `?includeVoided=false` style filter can never be switched off over
 * HTTP. Reading the RAW value off `obj[key]` sidesteps that conversion.
 *
 * Absent keys are left alone, so a class property initialiser (`= true`) still
 * provides the default — class-transformer only visits keys present on the source.
 *
 * @module Common/Decorators
 */
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

const TRUE = new Set(['true', '1', 'yes', 'on']);
const FALSE = new Set(['false', '0', 'no', 'off', '']);

/**
 * `@QueryBoolean()` = `@IsOptional() @IsBoolean()` plus tolerant string coercion.
 * Anything outside the two vocabularies above is passed through untouched so
 * `@IsBoolean()` still reports it as a validation error.
 */
export function QueryBoolean(): PropertyDecorator {
  const coerce = Transform(({ obj, key }) => {
    const raw = obj?.[key];
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw !== 0;
    if (typeof raw !== 'string') return raw;

    const normalised = raw.trim().toLowerCase();
    if (TRUE.has(normalised)) return true;
    if (FALSE.has(normalised)) return false;

    return raw;
  });

  const decorators: PropertyDecorator[] = [IsOptional(), IsBoolean(), coerce];

  return (target, propertyKey) => {
    for (const decorate of decorators) decorate(target, propertyKey);
  };
}
