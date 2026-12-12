-- numberOfKeys: 6

if redis.call('GET', KEYS[6]) ~= 'ready' then return {'ERR_NOT_READY'} end

local now = tonumber(ARGV[4])
local z = redis.call('HMGET', KEYS[2], 'ownerId', 'ownerName', 'x1', 'y1', 'x2', 'y2', 'lockedAt', 'expiresAt', 'member')
local ownerId, ownerName, member = z[1], z[2], z[9]
local expiresAt = tonumber(z[8])
if not ownerId or not member or not expiresAt or expiresAt <= now then return {'ERR_NOT_FOUND'} end
if ownerId ~= ARGV[2] and ARGV[3] ~= 'admin' then return {'ERR_NOT_OWNER'} end

local cost = tonumber(ARGV[6])
if cost > 0 then
  local bal = tonumber(redis.call('HGET', KEYS[3], ARGV[2])) or tonumber(ARGV[7])
  if bal < cost then return {'ERR_NO_CREDITS', bal} end
end

local newExpiresAt = expiresAt + tonumber(ARGV[5])
local newBal = -1
if cost > 0 then
  redis.call('HSETNX', KEYS[3], ARGV[2], ARGV[7])
  newBal = redis.call('HINCRBY', KEYS[3], ARGV[2], -cost)
end

redis.call('HSET', KEYS[2], 'expiresAt', newExpiresAt)
redis.call('PEXPIREAT', KEYS[2], newExpiresAt + 3600000)
redis.call('ZADD', KEYS[1], 'XX', newExpiresAt, member)

local event = {
  'type', 'zone_extended', 'zoneId', ARGV[1], 'ownerId', ownerId, 'ownerName', ownerName,
  'x1', z[3], 'y1', z[4], 'x2', z[5], 'y2', z[6],
  'lockedAt', z[7], 'expiresAt', newExpiresAt,
  'payerId', ARGV[2], 'extraMs', ARGV[5],
}
if cost > 0 then
  event[#event + 1] = 'cost'
  event[#event + 1] = ARGV[6]
  event[#event + 1] = 'balance'
  event[#event + 1] = newBal
end
redis.call('XADD', KEYS[4], '*', unpack(event))
redis.call('PUBLISH', KEYS[5], cjson.encode({
  type = 'locked',
  zone = {
    id = ARGV[1], ownerId = ownerId, ownerName = ownerName,
    x1 = tonumber(z[3]), y1 = tonumber(z[4]), x2 = tonumber(z[5]), y2 = tonumber(z[6]),
    lockedAt = tonumber(z[7]), expiresAt = newExpiresAt,
  },
}))
return {'OK', newExpiresAt, newBal}
