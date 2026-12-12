-- numberOfKeys: 7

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

local now = tonumber(ARGV[8])
local active = redis.call('ZRANGEBYSCORE', KEYS[1], '(' .. ARGV[8], '+inf')
local mine, overlapId = 0, nil
for _, m in ipairs(active) do
  local id, ax1, ay1, ax2, ay2, owner =
    string.match(m, '([^|]+)|(%d+)|(%d+)|(%d+)|(%d+)|([^|]+)')
  if id then
    if owner == ARGV[2] then mine = mine + 1 end
    if not overlapId and x1 <= tonumber(ax2) and tonumber(ax1) <= x2
       and y1 <= tonumber(ay2) and tonumber(ay1) <= y2 then
      overlapId = id
    end
  end
end
local isAdmin = ARGV[13] == 'admin'
if not isAdmin and mine >= tonumber(ARGV[11]) then return {'ERR_USER_LIMIT'} end
if #active >= tonumber(ARGV[12]) then return {'ERR_TOTAL_LIMIT'} end
if overlapId then return {'ERR_OVERLAP', overlapId} end

local cost = tonumber(ARGV[14])
if cost > 0 then
  local bal = tonumber(redis.call('HGET', KEYS[7], ARGV[2])) or tonumber(ARGV[15])
  if bal < cost then return {'ERR_NO_CREDITS', bal} end
end

local expiresAt = now + tonumber(ARGV[9])
local member = ARGV[1] .. '|' .. ARGV[4] .. '|' .. ARGV[5] .. '|' .. ARGV[6] .. '|' .. ARGV[7] .. '|' .. ARGV[2]

local newBal = -1
if cost > 0 then
  redis.call('HSETNX', KEYS[7], ARGV[2], ARGV[15])
  newBal = redis.call('HINCRBY', KEYS[7], ARGV[2], -cost)
end

redis.call('HSET', KEYS[2],
  'id', ARGV[1], 'ownerId', ARGV[2], 'ownerName', ARGV[3],
  'x1', ARGV[4], 'y1', ARGV[5], 'x2', ARGV[6], 'y2', ARGV[7],
  'lockedAt', ARGV[8], 'expiresAt', expiresAt, 'member', member)
redis.call('PEXPIREAT', KEYS[2], expiresAt + 3600000)
redis.call('ZADD', KEYS[1], expiresAt, member)
local event = {
  'type', 'zone_locked', 'zoneId', ARGV[1], 'ownerId', ARGV[2], 'ownerName', ARGV[3],
  'x1', ARGV[4], 'y1', ARGV[5], 'x2', ARGV[6], 'y2', ARGV[7],
  'lockedAt', ARGV[8], 'expiresAt', expiresAt,
}
if cost > 0 then
  event[#event + 1] = 'cost'
  event[#event + 1] = ARGV[14]
  event[#event + 1] = 'balance'
  event[#event + 1] = newBal
end
redis.call('XADD', KEYS[5], '*', unpack(event))
redis.call('PUBLISH', KEYS[6], cjson.encode({
  type = 'locked',
  zone = {
    id = ARGV[1], ownerId = ARGV[2], ownerName = ARGV[3],
    x1 = x1, y1 = y1, x2 = x2, y2 = y2, lockedAt = now, expiresAt = expiresAt,
  },
}))
return {'OK', expiresAt, newBal}
