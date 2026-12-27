import { ApiProperty, ApiPropertyOptional, PartialType, OmitType } from '@nestjs/swagger';
import {
  IsEmail, IsString, IsNotEmpty, MinLength,
  MaxLength, IsOptional, IsArray, IsUUID,
} from 'class-validator';

export class CreateUserDto {
  @ApiProperty() @IsEmail() email!: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) firstName!: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) lastName!: string;
  @ApiProperty() @IsString() @MinLength(8) @MaxLength(128) password!: string;

  @ApiPropertyOptional({ type: [String], description: 'Array of role IDs' })
  @IsOptional() @IsArray() @IsUUID('4', { each: true })
  roleIds?: string[];
}

export class UpdateUserDto extends PartialType(OmitType(CreateUserDto, ['password'] as const)) {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(8) password?: string;
}