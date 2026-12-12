import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ZONE_DURATIONS_MIN,
  type LockZoneResponse,
  type PublicUser,
  type Zone,
  type ZoneErrorBody,
  type ZoneHistoryPage,
  type ZoneLockError,
  type ZoneUnlockError,
} from '@pixelboard/shared';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Min,
  MaxLength,
} from 'class-validator';
import type { Request } from 'express';
import { SESSION_COOKIE } from '../auth/cookies';
import { CurrentUser, SessionGuard } from '../auth/session.guard';
import { SessionService } from '../auth/session.service';
import {
  decodeCursor,
  ZoneLocksService,
} from '../zone-locks/zone-locks.service';

export class LockZoneDto {
  @IsInt() @Min(0) x1!: number;
  @IsInt() @Min(0) y1!: number;
  @IsInt() @Min(0) x2!: number;
  @IsInt() @Min(0) y2!: number;

  @Type(() => Number)
  @IsIn([...ZONE_DURATIONS_MIN], {
    message: `durationMinutes mora biti jedno od: ${ZONE_DURATIONS_MIN.join(', ')}`,
  })
  durationMinutes!: number;
}

export class ExtendZoneDto {
  @Type(() => Number)
  @IsIn([...ZONE_DURATIONS_MIN], {
    message: `durationMinutes mora biti jedno od: ${ZONE_DURATIONS_MIN.join(', ')}`,
  })
  durationMinutes!: number;
}

export class ZoneHistoryQuery {
  @IsOptional()
  @IsString()
  @MaxLength(8192)
  cursor?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  mine?: string;
}

const ERRORS: Record<
  ZoneLockError | ZoneUnlockError,
  { status: HttpStatus; message: string }
> = {
  NOT_READY: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'Platno se oporavlja, pokušaj ponovo',
  },
  INVALID_COORDS: {
    status: HttpStatus.BAD_REQUEST,
    message: 'Zona mora biti unutar platna',
  },
  TOO_LARGE: { status: HttpStatus.BAD_REQUEST, message: 'Zona je prevelika' },
  OVERLAP: {
    status: HttpStatus.CONFLICT,
    message: 'Zona se preklapa sa aktivnom zonom',
  },
  USER_LIMIT: { status: HttpStatus.CONFLICT, message: 'Već imaš aktivnu zonu' },
  TOTAL_LIMIT: {
    status: HttpStatus.CONFLICT,
    message: 'Previše aktivnih zona, pokušaj kasnije',
  },
  NO_CREDITS: {
    status: HttpStatus.CONFLICT,
    message: 'Nemaš dovoljno kredita za ovu zonu',
  },
  NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    message: 'Zona ne postoji ili je već istekla',
  },
  NOT_OWNER: {
    status: HttpStatus.FORBIDDEN,
    message: 'Samo vlasnik ili admin može da menja zonu',
  },
};

function zoneError(code: ZoneLockError | ZoneUnlockError): HttpException {
  const { status, message } = ERRORS[code];
  const body: ZoneErrorBody = { statusCode: status, code, message };
  return new HttpException(body, status);
}

@Controller('zones')
export class ZonesController {
  constructor(
    private readonly zones: ZoneLocksService,
    private readonly sessions: SessionService,
  ) {}

  @Get()
  active(): Promise<Zone[]> {
    return this.zones.active();
  }

  @Get('history')
  async history(
    @Query() q: ZoneHistoryQuery,
    @Req() req: Request,
  ): Promise<ZoneHistoryPage> {
    let ownerId: string | undefined;
    if (q.mine === 'true') {
      const sid = (req.cookies as Record<string, string> | undefined)?.[
        SESSION_COOKIE
      ];
      const user = sid ? await this.sessions.get(sid) : null;
      if (!user)
        throw new UnauthorizedException('Prijavi se da vidiš svoje zone');
      ownerId = user.id;
    }
    const cursor = q.cursor ? decodeCursor(q.cursor) : undefined;
    if (cursor === null) throw new BadRequestException('cursor nije ispravan');
    try {
      return await this.zones.history({ ownerId, cursor });
    } catch (err) {
      if (cursor?.p) throw new BadRequestException('cursor nije ispravan');
      throw err;
    }
  }

  @Post()
  @UseGuards(SessionGuard)
  async lock(
    @CurrentUser() user: PublicUser,
    @Body() dto: LockZoneDto,
  ): Promise<LockZoneResponse> {
    const res = await this.zones.lock(
      user,
      { x1: dto.x1, y1: dto.y1, x2: dto.x2, y2: dto.y2 },
      dto.durationMinutes * 60_000,
    );
    if (!res.ok) throw zoneError(res.error);
    return { zone: res.zone, balance: res.balance };
  }

  @Patch(':id')
  @UseGuards(SessionGuard)
  async extend(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: PublicUser,
    @Body() dto: ExtendZoneDto,
  ): Promise<LockZoneResponse> {
    const res = await this.zones.extend(id, user, dto.durationMinutes * 60_000);
    if (!res.ok) throw zoneError(res.error);
    return { zone: res.zone, balance: res.balance };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(SessionGuard)
  async unlock(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: PublicUser,
  ): Promise<void> {
    const res = await this.zones.unlock(
      id,
      user.id,
      'manual',
      Date.now(),
      user.role,
    );
    if (!res.ok)
      throw zoneError(res.error === 'NOT_OWNER' ? 'NOT_OWNER' : 'NOT_FOUND');
  }
}
