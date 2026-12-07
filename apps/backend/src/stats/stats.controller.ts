import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import {
  STATS_ACTIVITY_DEFAULT_RANGE_MS,
  STATS_ACTIVITY_MAX_RANGE_MS,
  type ActivityResponse,
  type ColorUsageResponse,
  type HeatmapResponse,
} from '@pixelboard/shared';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import { StatsService, dayOf } from './stats.service';

const MAX_MS = 8_640_000_000_000_000;

export class ActivityQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MS)
  from?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MS)
  to?: number;
}

export class ColorsQuery {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'day mora biti YYYY-MM-DD' })
  day?: string;
}

/** stvaran kalendarski datum (odbija npr. 2026-02-30) */
export function isRealDay(day: string): boolean {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(ms) && dayOf(ms) === day;
}

/** statistika aktivnosti; javno (i za goste) */
@Controller('stats')
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  @Get('heatmap')
  heatmap(): Promise<HeatmapResponse> {
    return this.stats.heatmap();
  }

  /** podrazumevano poslednja 24 h; opseg najviše 7 dana */
  @Get('activity')
  activity(@Query() q: ActivityQuery): Promise<ActivityResponse> {
    const to = q.to ?? Date.now();
    const from = q.from ?? to - STATS_ACTIVITY_DEFAULT_RANGE_MS;
    if (from >= to) throw new BadRequestException('from mora biti pre to');
    if (to - from > STATS_ACTIVITY_MAX_RANGE_MS) {
      throw new BadRequestException('opseg je najviše 7 dana');
    }
    return this.stats.activity(from, to);
  }

  /** podrazumevano danas (UTC) */
  @Get('colors')
  colors(
    @Query() { day = dayOf(Date.now()) }: ColorsQuery,
  ): Promise<ColorUsageResponse> {
    if (!isRealDay(day))
      throw new BadRequestException('day nije ispravan datum');
    return this.stats.colors(day);
  }
}
