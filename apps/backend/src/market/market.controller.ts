import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type {
  LedgerItem,
  MarketBuyError,
  MarketBuyResponse,
  MarketErrorBody,
  MarketQuoteResponse,
  OwnedPixel,
  PublicUser,
} from '@pixelboard/shared';
import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';
import { CurrentUser, SessionGuard } from '../auth/session.guard';
import { MarketService, type BuyResult } from './market.service';

/** pravougaonik iz query string-a (GET /market/quote) */
export class RectQuery {
  @Type(() => Number) @IsInt() @Min(0) x1!: number;
  @Type(() => Number) @IsInt() @Min(0) y1!: number;
  @Type(() => Number) @IsInt() @Min(0) x2!: number;
  @Type(() => Number) @IsInt() @Min(0) y2!: number;
}

export class BuyDto {
  @IsInt() @Min(0) x1!: number;
  @IsInt() @Min(0) y1!: number;
  @IsInt() @Min(0) x2!: number;
  @IsInt() @Min(0) y2!: number;
  /** najviša ukupna cena koju kupac prihvata */
  @IsInt() @Min(1) maxTotal!: number;
}

const ERRORS: Record<MarketBuyError, { status: HttpStatus; message: string }> =
  {
    NOT_READY: {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      message: 'Platno se oporavlja, pokušaj ponovo',
    },
    INVALID_RECT: {
      status: HttpStatus.BAD_REQUEST,
      message: 'Pravougaonik mora biti unutar platna',
    },
    TOO_LARGE: {
      status: HttpStatus.BAD_REQUEST,
      message: 'Odjednom se kupuje najviše 100 piksela',
    },
    ADMIN: {
      status: HttpStatus.FORBIDDEN,
      message: 'Admin ne kupuje piksele, sme da boji bilo koji',
    },
    ZONE_LOCKED: {
      status: HttpStatus.CONFLICT,
      message: 'Deo pravougaonika je u tuđoj zaključanoj zoni',
    },
    TAKEN: {
      status: HttpStatus.CONFLICT,
      message: 'Neki piksel je već kupljen',
    },
    PRICE_CHANGED: {
      status: HttpStatus.CONFLICT,
      message: 'Cena je u međuvremenu porasla',
    },
    INSUFFICIENT_FUNDS: {
      status: HttpStatus.PAYMENT_REQUIRED,
      message: 'Nemaš dovoljno kredita',
    },
    OWNED_LIMIT: {
      status: HttpStatus.CONFLICT,
      message: 'Dostigao si ograničenje broja posedovanih piksela',
    },
  };

function marketError(
  code: MarketBuyError,
  extra: Partial<MarketErrorBody> = {},
): HttpException {
  const { status, message } = ERRORS[code];
  const body: MarketErrorBody = { statusCode: status, code, message, ...extra };
  return new HttpException(body, status);
}

/** pikseli koje korisnik kupuje od sistema; cena zavisi od heatmape (api) */
@Controller('market')
export class MarketController {
  constructor(private readonly market: MarketService) {}

  /** cena pravougaonika unapred (javno) */
  @Get('quote')
  async quote(@Query() q: RectQuery): Promise<MarketQuoteResponse> {
    const res = await this.market.quote(q);
    if (!res.ok) throw marketError(res.error);
    return res.quote;
  }

  /** svi kupljeni pikseli koji još traju (javno) */
  @Get('owned')
  owned(): Promise<OwnedPixel[]> {
    return this.market.owned();
  }

  /** istorija transakcija kredita prijavljenog korisnika */
  @Get('ledger')
  @UseGuards(SessionGuard)
  ledger(@CurrentUser() user: PublicUser): Promise<LedgerItem[]> {
    return this.market.ledger(user.id);
  }

  @Post('buy')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(SessionGuard)
  async buy(
    @CurrentUser() user: PublicUser,
    @Body() dto: BuyDto,
  ): Promise<MarketBuyResponse> {
    const res: BuyResult = await this.market.buy(
      user,
      { x1: dto.x1, y1: dto.y1, x2: dto.x2, y2: dto.y2 },
      dto.maxTotal,
    );
    if (!res.ok) {
      // polja koja nisu postavljena ispadaju iz JSON-a
      throw marketError(res.error, {
        total: res.total,
        balance: res.balance,
        x: res.x,
        y: res.y,
        owned: res.owned,
      });
    }
    return {
      pixels: res.pixels,
      total: res.total,
      balance: res.balance,
      expiresAt: res.expiresAt,
    };
  }
}
