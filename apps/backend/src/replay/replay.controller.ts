import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Res,
} from '@nestjs/common';
import {
  REPLAY_HEADERS,
  REPLAY_MOVES_DEFAULT_LIMIT,
  REPLAY_MOVES_MAX_LIMIT,
  type ReplayMovesPage,
  type ReplayRange,
} from '@pixelboard/shared';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import type { Response } from 'express';
import { ReplayService, decodeMovesCursor } from './replay.service';

/** najveći ms koji Date prihvata */
const MAX_MS = 8_640_000_000_000_000;

export class SnapshotQuery {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MS)
  at!: number;
}

export class MovesQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_MS)
  from?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(REPLAY_MOVES_MAX_LIMIT)
  limit?: number;

  @IsOptional()
  @IsString()
  cursor?: string;
}

/** replay crteža kroz vreme; javno (i za goste) */
@Controller('replay')
export class ReplayController {
  constructor(private readonly replay: ReplayService) {}

  @Get('range')
  range(): Promise<ReplayRange> {
    return this.replay.range();
  }

  /** početna slika za trenutak `at`: isti format kao GET /canvas, plus vreme i kursor */
  @Get('snapshot')
  async snapshot(
    @Query() { at }: SnapshotQuery,
    @Res() res: Response,
  ): Promise<void> {
    const snap = await this.replay.snapshotAt(at);
    res
      .status(200)
      .set({
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Canvas-Version': String(snap.version),
        'X-Canvas-Width': String(snap.width),
        'X-Canvas-Height': String(snap.height),
        [REPLAY_HEADERS.snapshotAt]: String(snap.takenAt),
        [REPLAY_HEADERS.cursor]: snap.cursor,
      })
      .send(snap.data);
  }

  /** potezi posle `from` (ili posle kursora), rastuće, [ms, x, y, boja] */
  @Get('moves')
  moves(
    @Query() { from, limit = REPLAY_MOVES_DEFAULT_LIMIT, cursor }: MovesQuery,
  ): Promise<ReplayMovesPage> {
    if (cursor !== undefined) {
      const after = decodeMovesCursor(cursor);
      if (!after) throw new BadRequestException('cursor nije ispravan');
      return this.replay.moves(after, limit);
    }
    if (from === undefined)
      throw new BadRequestException('potreban je from ili cursor');
    // seq -1: uključuje i poteze u samom ms `from`
    return this.replay.moves({ placedAt: new Date(from), seq: -1 }, limit);
  }
}
