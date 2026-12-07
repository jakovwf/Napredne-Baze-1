-- numberOfKeys: 6
--
-- lock_zone: provera i kreiranje zone kao jedna atomična operacija. između provere preklapanja
-- i upisa nijedna druga komanda ne može da se ubaci, pa dve istovremene zone na istom mestu
-- ne mogu da prođu obe. sve provere su pre prvog upisa (redis nema rollback).
--
-- KEYS: 1 zones:active   2 zone:{id}   3 config:canvas   4 canvas:status
--       5 stream:events  6 zones:updates (pub/sub kanal)
-- ARGV: 1 id  2 ownerId  3 ownerName  4 x1  5 y1  6 x2  7 y2  8 nowMs  9 durationMs
--       10 maxArea  11 maxPerUser  12 maxActive
--
-- zones:active: score = istek (ms), član = "id|x1|y1|x2|y2|ownerId" (format koji čita place_pixel.lua)
--
-- povratna vrednost:
--   {'OK', expiresAt}
--   {'ERR_NOT_READY'} | {'ERR_INVALID_COORDS'} | {'ERR_TOO_LARGE'}
--   {'ERR_USER_LIMIT'} | {'ERR_TOTAL_LIMIT'} | {'ERR_OVERLAP', zoneId}

-- dok traje oporavak zone iz Cassandre još nisu vraćene, pa provera preklapanja ne bi bila tačna
if redis.call('GET', KEYS[4]) ~= 'ready' then return {'ERR_NOT_READY'} end
local cfg = redis.call('HMGET', KEYS[3], 'width', 'height')
local width, height = tonumber(cfg[1]), tonumber(cfg[2])
if not width or not height then return {'ERR_NOT_READY'} end

local function isInt(v) return v ~= nil and v == math.floor(v) end
local x1, y1, x2, y2 = tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6]), tonumber(ARGV[7])
if not (isInt(x1) and isInt(y1) and isInt(x2) and isInt(y2))
   or x1 < 0 or y1 < 0 or x2 >= width or y2 >= height or x1 > x2 or y1 > y2 then
  return {'ERR_INVALID_COORDS'}
end
if (x2 - x1 + 1) * (y2 - y1 + 1) > tonumber(ARGV[10]) then return {'ERR_TOO_LARGE'} end

-- aktivne zone (istekle, a još neobrisane, se ne računaju)
local now = tonumber(ARGV[8])
local active = redis.call('ZRANGEBYSCORE', KEYS[1], '(' .. ARGV[8], '+inf')
local mine, overlapId = 0, nil
for _, m in ipairs(active) do
  local id, ax1, ay1, ax2, ay2, owner =
    string.match(m, '([^|]+)|(%d+)|(%d+)|(%d+)|(%d+)|([^|]+)')
  if id then
    if owner == ARGV[2] then mine = mine + 1 end
    -- dva pravougaonika se preklapaju ako se preklapaju i po x i po y
    if not overlapId and x1 <= tonumber(ax2) and tonumber(ax1) <= x2
       and y1 <= tonumber(ay2) and tonumber(ay1) <= y2 then
      overlapId = id
    end
  end
end
if mine >= tonumber(ARGV[11]) then return {'ERR_USER_LIMIT'} end
if #active >= tonumber(ARGV[12]) then return {'ERR_TOTAL_LIMIT'} end
if overlapId then return {'ERR_OVERLAP', overlapId} end

-- od ove tačke nema ranijeg povratka: izvršavaju se svi upisi
local expiresAt = now + tonumber(ARGV[9])
local member = ARGV[1] .. '|' .. ARGV[4] .. '|' .. ARGV[5] .. '|' .. ARGV[6] .. '|' .. ARGV[7] .. '|' .. ARGV[2]

-- detalji zone
redis.call('HSET', KEYS[2],
  'id', ARGV[1], 'ownerId', ARGV[2], 'ownerName', ARGV[3],
  'x1', ARGV[4], 'y1', ARGV[5], 'x2', ARGV[6], 'y2', ARGV[7],
  'lockedAt', ARGV[8], 'expiresAt', expiresAt, 'member', member)
-- rezerva: hash nestaje sam sat posle isteka i ako scheduler ne radi
redis.call('PEXPIREAT', KEYS[2], expiresAt + 3600000)
-- aktivna zona, score = istek
redis.call('ZADD', KEYS[1], expiresAt, member)
-- događaj za worker koji ga upisuje u cassandru
redis.call('XADD', KEYS[5], '*',
  'type', 'zone_locked', 'zoneId', ARGV[1], 'ownerId', ARGV[2], 'ownerName', ARGV[3],
  'x1', ARGV[4], 'y1', ARGV[5], 'x2', ARGV[6], 'y2', ARGV[7],
  'lockedAt', ARGV[8], 'expiresAt', expiresAt)
-- obaveštenje svim api instancama (one ga šalju klijentima kao zone:locked)
redis.call('PUBLISH', KEYS[6], cjson.encode({
  type = 'locked',
  zone = {
    id = ARGV[1], ownerId = ARGV[2], ownerName = ARGV[3],
    x1 = x1, y1 = y1, x2 = x2, y2 = y2, lockedAt = now, expiresAt = expiresAt,
  },
}))
return {'OK', expiresAt}
