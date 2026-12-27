import { Body, Controller, HttpCode, HttpStatus, Post, Version } from '@nestjs/common';
import { ApiOperation, ApiTags, ApiResponse } from '@nestjs/swagger';

import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RefreshTokenDto } from './dto/login.dto';

@ApiTags('Auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /**
   * Registers a new user within a specific tenant.
   *
   * @param dto - The registration data.
   * @returns A success message and the created user's basic information.
   */
  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Register a new user within a tenant' })
  @ApiResponse({ status: 201, description: 'User successfully registered.' })
  @ApiResponse({ status: 400, description: 'Invalid registration data or email already in use.' })
  @ApiResponse({ status: 404, description: 'Tenant not found.' })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  /**
   * Logs in a user and provides JWT access and refresh tokens.
   *
   * @param dto - The login credentials.
   * @returns An object containing access token, refresh token, and token type.
   */
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login and receive JWT tokens' })
  @ApiResponse({ status: 200, description: 'User successfully logged in and tokens provided.' })
  @ApiResponse({ status: 401, description: 'Invalid credentials.' })
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  /**
   * Refreshes an expired access token using a valid refresh token.
   *
   * @param refreshTokenDto - The refresh token.
   * @returns An object containing new access token, refresh token, and token type.
   */
  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh access token using refresh token' })
  @ApiResponse({ status: 200, description: 'Access token successfully refreshed.' })
  @ApiResponse({ status: 401, description: 'Invalid or expired refresh token.' })
  refresh(@Body() refreshTokenDto: RefreshTokenDto) {
    return this.authService.refresh(refreshTokenDto.refreshToken);
  }

  /**
   * Logs out the current user by revoking their refresh token.
   *
   * @param user - The authenticated user's information.
   * @param refreshToken - Optional. The specific refresh token to revoke. If not provided, logs out from all devices.
   * @returns A success message.
   */
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Logout (revoke refresh token)' })
  @ApiResponse({ status: 200, description: 'Successfully logged out.' })
  logout(
    @CurrentUser() user: any,
    @Body('refreshToken') refreshToken?: string,
  ) {
    return this.authService.logout(user.userId, refreshToken);
  }

  /**
   * Logs out the user from all devices by revoking all their refresh tokens.
   *
   * @param user - The authenticated user's information.
   * @returns A success message.
   */
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Logout from all devices' })
  @ApiResponse({ status: 200, description: 'Successfully logged out from all devices.' })
  logoutAll(@CurrentUser() user: any) {
    return this.authService.logout(user.userId);
  }
}
