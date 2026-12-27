import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../../database/prisma.service';

/**
 * Interface representing the payload of a JWT (JSON Web Token).
 * Contains essential user and tenant information for authorization.
 */
export interface JwtPayload {
  sub: string;       // user id
  email: string;
  tenantId: string;
  roles: string[];
  permissions: string[];
}

/**
 * JWT Strategy for Passport.js authentication.
 *
 * This strategy is responsible for extracting the JWT from the request, verifying its signature,
 * and validating the payload. It uses the `JWT_ACCESS_SECRET` from the configuration.
 * The `validate` method ensures the user still exists and is active in the database.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('JWT_ACCESS_SECRET') as string,
    });
  }

  /**
   * Validates the JWT payload.
   *
   * This method is called after the JWT has been successfully verified. It checks if the user
   * associated with the `sub` (user ID) in the payload still exists and is active in the database.
   * If the user is valid, it returns an object that will be attached to `req.user`.
   *
   * @param payload - The decoded JWT payload.
   * @returns An object containing user ID, email, tenant ID, roles, and permissions.
   * @throws UnauthorizedException if the user account is disabled or not found.
   */
  async validate(payload: JwtPayload) {
    // Verify the user still exists and is active (important for revocation)
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, isActive: true, tenantId: true },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('User account is disabled or not found');
    }

    // Return value is attached to request.user
    return {
      userId: payload.sub,
      email: payload.email,
      tenantId: payload.tenantId,
      roles: payload.roles,
      permissions: payload.permissions,
    };
  }
}
