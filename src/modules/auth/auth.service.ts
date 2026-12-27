import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';

import { PrismaService } from '../../database/prisma.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { JwtPayload } from './strategies/jwt.strategy';

const BCRYPT_ROUNDS = 12;

/**
 * Service responsible for user authentication, registration, login, token refreshing, and logout.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Registers a new user with the provided details.
   *
   * It checks for tenant existence and activity, ensures the email is unique within the tenant,
   * hashes the password, assigns a default 'user' role, and creates the user in the database.
   *
   * @param dto - The data transfer object containing user registration details.
   * @returns An object with a success message and the created user's ID, email, first name, and last name.
   * @throws NotFoundException if the tenant is not found.
   * @throws BadRequestException if the tenant is inactive or the email is already registered.
   */
  async register(dto: RegisterDto) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { slug: dto.tenantSlug },
    });
    if (!tenant) throw new NotFoundException('Tenant not found');
    if (!tenant.isActive) throw new BadRequestException('Tenant is inactive');

    const existing = await this.prisma.user.findUnique({
      where: { tenantId_email: { tenantId: tenant.id, email: dto.email } },
    });
    if (existing) throw new BadRequestException('Email already registered for this tenant');

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    // Assign default 'user' role
    const defaultRole = await this.prisma.role.findUnique({ where: { name: 'user' } });

    const user = await this.prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: dto.email,
        firstName: dto.firstName,
        lastName: dto.lastName,
        passwordHash,
        roles: defaultRole
          ? { create: { roleId: defaultRole.id } }
          : undefined,
      },
      select: { id: true, email: true, firstName: true, lastName: true },
    });

    this.logger.log(`New user registered: ${user.email} (tenant: ${tenant.slug})`);
    return { message: 'Registration successful', user };
  }

  /**
   * Authenticates a user and generates JWT access and refresh tokens.
   *
   * It verifies tenant and user activity, validates the provided password against the stored hash,
   * fetches user roles and permissions, and then generates a new pair of JWT tokens.
   *
   * @param dto - The data transfer object containing user login credentials.
   * @returns An object containing the access token, refresh token, and token type.
   * @throws UnauthorizedException if credentials are invalid or the user/tenant is inactive.
   */
  async login(dto: LoginDto) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { slug: dto.tenantSlug },
    });
    if (!tenant || !tenant.isActive) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const user = await this.prisma.user.findUnique({
      where: { tenantId_email: { tenantId: tenant.id, email: dto.email } },
      include: {
        roles: {
          include: {
            role: {
              include: { permissions: { include: { permission: true } } },
            },
          },
        },
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const passwordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const roles = user.roles.map((ur) => ur.role.name);
    const permissions = [
      ...new Set(
        user.roles.flatMap((ur) =>
          ur.role.permissions.map(
            (rp) => `${rp.permission.resource}:${rp.permission.action}`,
          ),
        ),
      ),
    ];

    const tokens = await this.generateTokens(user.id, user.email, tenant.id, roles, permissions);

    this.logger.log(`User logged in: ${user.email}`);
    return tokens;
  }

  /**
   * Refreshes a user's access token using a valid refresh token.
   *
   * It verifies the refresh token's validity, checks if it's stored and not revoked,
   * revokes the old refresh token (token rotation), and issues a new pair of tokens.
   * Implements refresh token reuse detection for enhanced security.
   *
   * @param refreshToken - The refresh token string.
   * @returns An object containing the new access token, refresh token, and token type.
   * @throws UnauthorizedException if the refresh token is invalid, expired, or reused.
   */
  async refresh(refreshToken: string) {
    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify(refreshToken, {
        secret: this.config.get('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const tokenHash = this.hashToken(refreshToken);
    const stored = await this.prisma.refreshToken.findFirst({
      where: {
        userId: payload.sub,
        tokenHash,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    if (!stored) {
      // Possible token reuse — revoke all tokens for this user (security measure)
      await this.prisma.refreshToken.updateMany({
        where: { userId: payload.sub, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token reuse detected — please login again');
    }

    // Rotate: revoke old, issue new
    await this.prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        roles: {
          include: {
            role: {
              include: { permissions: { include: { permission: true } } },
            },
          },
        },
      },
    });

    if (!user || !user.isActive) throw new UnauthorizedException('User not found');

    const roles = user.roles.map((ur) => ur.role.name);
    const permissions = [
      ...new Set(
        user.roles.flatMap((ur) =>
          ur.role.permissions.map(
            (rp) => `${rp.permission.resource}:${rp.permission.action}`,
          ),
        ),
      ),
    ];

    return this.generateTokens(user.id, user.email, user.tenantId, roles, permissions);
  }

  /**
   * Logs out a user by revoking their refresh token(s).
   *
   * If a specific refresh token is provided, only that token is revoked. If no token is provided,
   * all refresh tokens for the given user are revoked, effectively logging them out from all devices.
   *
   * @param userId - The ID of the user to log out.
   * @param refreshToken - Optional. The specific refresh token to revoke.
   * @returns A success message.
   */
  async logout(userId: string, refreshToken?: string) {
    if (refreshToken) {
      const tokenHash = this.hashToken(refreshToken);
      await this.prisma.refreshToken.updateMany({
        where: { userId, tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    } else {
      // Logout from all devices
      await this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    return { message: 'Logged out successfully' };
  }

  /**
   * Generates a new pair of JWT access and refresh tokens for a given user.
   *
   * This private helper method signs the JWT payload with configured secrets and expiration times,
   * and persists the hashed refresh token in the database.
   *
   * @param userId - The ID of the user.
   * @param email - The email of the user.
   * @param tenantId - The ID of the tenant the user belongs to.
   * @param roles - An array of roles assigned to the user.
   * @param permissions - An array of permissions assigned to the user.
   * @returns An object containing the generated access token, refresh token, and token type.
   */
  private async generateTokens(
    userId: string,
    email: string,
    tenantId: string,
    roles: string[],
    permissions: string[],
  ) {
    const payload: JwtPayload = { sub: userId, email, tenantId, roles, permissions };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: this.config.get('JWT_ACCESS_SECRET'),
        expiresIn: this.config.get('JWT_ACCESS_EXPIRES_IN', '15m'),
      }),
      this.jwtService.signAsync(payload, {
        secret: this.config.get('JWT_REFRESH_SECRET'),
        expiresIn: this.config.get('JWT_REFRESH_EXPIRES_IN', '7d'),
      }),
    ]);

    // Persist hashed refresh token
    const refreshExpiresIn = this.config.get('JWT_REFRESH_EXPIRES_IN', '7d');
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7); // align with JWT_REFRESH_EXPIRES_IN

    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: this.hashToken(refreshToken),
        expiresAt,
      },
    });

    return { accessToken, refreshToken, tokenType: 'Bearer' };
  }

  /**
   * Hashes a given token using SHA256 algorithm.
   *
   * This private helper method is used to securely store refresh tokens in the database
   * by storing their hash instead of the token itself.
   *
   * @param token - The token string to hash.
   * @returns The SHA256 hash of the token.
   */
  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }
}
