/**
 * @file link-partner.dto.ts
 * @description Body of `POST /api/v1/partners/:id/link` — the explicit
 * operator action that merges an existing `customers` row and/or an existing
 * `suppliers` row into one dual-role Partner identity.
 *
 * The migration deliberately does NOT auto-merge: neither legacy table has a
 * tax code and name matching is unsafe, so a human must confirm the pairing.
 * @module Partners
 */
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class LinkPartnerDto {
  @ApiPropertyOptional({ description: 'Existing customers.customer_id to attach' })
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Existing suppliers.supplier_id to attach' })
  @IsOptional()
  @IsUUID()
  supplierId?: string;
}
