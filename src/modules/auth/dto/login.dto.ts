import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, IsNotEmpty } from 'class-validator';

/**
 * Data Transfer Object (DTO) for user login.
 * Contains the necessary fields for a user to log in to the system.
 */
export class LoginDto {
  /**
   * The slug of the tenant the user belongs to.
   * @example 'acme-corp'
   */
  @ApiProperty({ example: 'acme-corp' })
  @IsString()
  @IsNotEmpty()
  tenantSlug!: string;

  /**
   * The email address of the user.
   * @example 'john@acme.com'
   */
  @ApiProperty({ example: 'john@acme.com' })
  @IsEmail()
  email!: string;

  /**
   * The password of the user.
   * @example 'P@ssw0rd!'
   */
  @ApiProperty({ example: 'P@ssw0rd!' })
  @IsString()
  @IsNotEmpty()
  password!: string;
}

/**
 * Data Transfer Object (DTO) for refreshing access tokens.
 * Contains the refresh token required to obtain a new access token.
 */
export class RefreshTokenDto {
  /**
   * The refresh token string.
   */
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  refreshToken!: string;
}

