-- numberOfKeys: 9

local status = redis.call('GET', KEYS[2])
if status ~= 'ready' then return {'ERR_NOT_READY'} end

local isAdmin = ARGV[7] == 'admin'
local cfg = redis.call('HMGET', KEYS[7], 'width', 'height', 'cooldown_ms')
local width, height = tonumber(cfg[1]), tonumber(cfg[2])
local cooldownMs = tonumber(cfg[3]) or 0
if not width or not height then return {'ERR_NOT_READY'} end

local x, y = tonumber(ARGV[3]), tonumber(ARGV[4])
if not x or not y or x ~= math.floor(x) or y ~= math.floor(y)
   or x < 0 or y < 0 or x >= width or y >= height then
  return {'ERR_INVALID_COORDS'}
end

if not isAdmin then
  local ttl = redis.call('PTTL', KEYS[3])
  if ttl > 0 then return {'ERR_COOLDOWN', ttl} end

  local zones = redis.call('ZRANGEBYSCORE', KEYS[4], '(' .. ARGV[6], '+inf')
  for _, m in ipairs(zones) do
    local id, x1, y1, x2, y2, owner =
      string.match(m, '([^|]+)|(%d+)|(%d+)|(%d+)|(%d+)|([^|]+)')
    if id and x >= tonumber(x1) and x <= tonumber(x2)
       and y >= tonumber(y1) and y <= tonumber(y2) and owner ~= ARGV[1] then
      return {'ERR_ZONE_LOCKED', id}
    end
  end
end

local idx = y * width + x
redis.call('BITFIELD', KEYS[1], 'SET', 'u8', '#' .. idx, ARGV[5])

local appliedCooldown = 0
if not isAdmin and cooldownMs > 0 then
  redis.call('SET', KEYS[3], '1', 'PX', cooldownMs)
  appliedCooldown = cooldownMs
end

local version = redis.call('INCR', KEYS[6])
local move = {'uid', ARGV[1], 'u', ARGV[2], 'x', ARGV[3], 'y', ARGV[4], 'c', ARGV[5]}

local balance = -1
if not isAdmin then
  redis.call('HSETNX', KEYS[9], ARGV[1], ARGV[8])
  balance = redis.call('HINCRBY', KEYS[9], ARGV[1], ARGV[9])
  move[#move + 1] = 'bal'
  move[#move + 1] = tostring(balance)
end

local streamId = redis.call('XADD', KEYS[5], '*', unpack(move))

redis.call('PUBLISH', KEYS[8], version .. ',' .. ARGV[3] .. ',' .. ARGV[4] .. ',' .. ARGV[5])
return {'OK', streamId, version, appliedCooldown, balance}
