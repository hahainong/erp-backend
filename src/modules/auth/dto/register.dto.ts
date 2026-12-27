import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsString,
  MinLength,
  MaxLength,
  IsNotEmpty,
} from 'class-validator';

/**
 * Data Transfer Object (DTO) for user registration.
 * Contains all the necessary fields to register a new user within a tenant.
 */
export class RegisterDto {
  /**
   * The slug of the tenant to which the new user will belong.
   * @example 'acme-corp'
   */
  @ApiProperty({ example: 'acme-corp' })
  @IsString()
  @IsNotEmpty()
  tenantSlug: string;

  /**
   * The email address for the new user. Must be unique within the tenant.
   * @example 'john@acme.com'
   */
  @ApiProperty({ example: 'john@acme.com' })
  @IsEmail()
  email: string;

  /**
   * The first name of the new user.
   * @example 'John'
   */
  @ApiProperty({ example: 'John' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName: string;

  /**
   * The last name of the new user.
   * @example 'Doe'
   */
  @ApiProperty({ example: 'Doe' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName: string;

  /**
   * The password for the new user. Must be at least 8 characters long.
   * @example 'P@ssw0rd!'
   * @minLength 8
   */
  @ApiProperty({ example: 'P@ssw0rd!', minLength: 8 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password: string;
}
