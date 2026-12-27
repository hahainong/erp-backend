// src/modules/tenants/dto/create-tenant.dto.ts
import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsNotEmpty, MaxLength, Matches } from 'class-validator';

export class CreateTenantDto {
  @ApiProperty({ example: 'Acme Corporation' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @ApiProperty({ example: 'acme-corp', description: 'URL-safe unique slug' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[a-z0-9-]+$/, {
    message: 'Slug must contain only lowercase letters, numbers, and hyphens',
  })
  slug: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// src/modules/tenants/dto/update-tenant.dto.ts
import { PartialType } from '@nestjs/swagger';

export class UpdateTenantDto extends PartialType(CreateTenantDto) {}
