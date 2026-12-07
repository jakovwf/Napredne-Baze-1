import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { PublicUser } from '@pixelboard/shared';
import type { CookieOptions, Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { RedisKeys } from '../redis/keys';
import { LuaScriptsService } from '../redis/lua-scripts.service';
import { SESSION_COOKIE } from './cookies';
import { LoginDto, RegisterDto } from './dto';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';
import {
  type AuthenticatedRequest,
  CurrentUser,
  SessionGuard,
} from './session.guard';
import { toPublicUser } from './user.types';
import { UsersService } from './users.service';

const BAD_CREDENTIALS = 'Pogrešno korisničko ime ili lozinka';
const REGISTER_WINDOW_MS = 3_600_000;

@Controller('auth')
export class AuthController {
  private readonly cookieSecure: boolean;
  private readonly registerLimit: number;

  constructor(
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly lua: LuaScriptsService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.cookieSecure = config.cookieSecure;
    this.registerLimit = config.registerRateLimit;
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.cookieSecure,
      path: '/',
    };
  }

  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
  ): Promise<PublicUser> {
    // REGISTER_RATE_LIMIT pokušaja po IP adresi na sat (iza nginx-a req.ip je adresa klijenta)
    const [allowed, retryInMs] = (await this.lua.run(
      'rate_limit',
      [RedisKeys.rlRegister(req.ip ?? 'unknown')],
      [this.registerLimit, REGISTER_WINDOW_MS],
    )) as [number, number];
    if (allowed !== 1) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: 'RATE_LIMITED',
          message: 'Previše registracija sa ove adrese, pokušaj kasnije',
          retryInMs: Number(retryInMs),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const hash = await this.passwords.hash(dto.password);
    const result = await this.users.create(dto.username, hash, 'user');
    if (!result.ok) throw new ConflictException('Korisničko ime je zauzeto');
    return result.user;
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublicUser> {
    const found = await this.users.findByUsername(dto.username);
    // isti 401 za nepostojećeg korisnika i pogrešnu lozinku; za nepostojećeg se
    // proverava lažni hash da vreme odgovora bude slično
    const valid = found
      ? await this.passwords.verify(found.passwordHash, dto.password)
      : await this.passwords.verifyDummy(dto.password);
    if (!found || !valid) throw new UnauthorizedException(BAD_CREDENTIALS);

    const user = toPublicUser(found);
    const sid = await this.sessions.create(user);
    res.cookie(SESSION_COOKIE, sid, {
      ...this.cookieOptions(),
      maxAge: this.sessions.ttlMs,
    });
    return user;
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(SessionGuard)
  async logout(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.sessions.destroy(req.sid!);
    res.clearCookie(SESSION_COOKIE, this.cookieOptions());
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@CurrentUser() user: PublicUser): PublicUser {
    return user;
  }
}
