-- numberOfKeys: 4
--
-- unlock_zone: oslobađanje zone, i ručno (vlasnik ili admin) i pri isteku (scheduler). isti
-- put za sve slučajeve: brisanje iz Redisa, događaj u stream:events i obaveštenje klijentima,
-- atomično.
--
-- KEYS: 1 zones:active  2 zone:{id}  3 stream:events  4 zones:updates (pub/sub kanal)
-- ARGV: 1 id  2 requesterId (prazno za istek)  3 reason ('manual' | 'expired')  4 nowMs
--       5 role (uloga onog ko traži, prazno za istek)
--
-- povratna vrednost:
--   {'OK', reason}   reason je 'admin' kad admin otključa tuđu zonu
--   {'ERR_NOT_FOUND'} | {'ERR_NOT_OWNER'} | {'ERR_NOT_EXPIRED'}

local raw = redis.call('HGETALL', KEYS[2])
if #raw == 0 then return {'ERR_NOT_FOUND'} end
local h = {}
for i = 1, #raw, 2 do h[raw[i]] = raw[i + 1] end

local now = tonumber(ARGV[4])
local expired = tonumber(h.expiresAt) <= now
local reason = ARGV[3]
if reason == 'manual' then
  if h.ownerId ~= ARGV[2] then
    -- tuđu zonu sme da otključa samo admin
    if ARGV[5] ~= 'admin' then return {'ERR_NOT_OWNER'} end
    reason = 'admin'
  end
  -- zona je već istekla, scheduler je samo još nije pokupio
  if expired then reason = 'expired' end
elseif not expired then
  return {'ERR_NOT_EXPIRED'}
end
-- istekla zona je oslobođena u trenutku isteka, a ne kad ju je scheduler video
local releasedAt = expired and h.expiresAt or ARGV[4]

redis.call('ZREM', KEYS[1], h.member)
redis.call('DEL', KEYS[2])
redis.call('XADD', KEYS[3], '*',
  'type', 'zone_released', 'zoneId', h.id, 'ownerId', h.ownerId, 'ownerName', h.ownerName,
  'x1', h.x1, 'y1', h.y1, 'x2', h.x2, 'y2', h.y2,
  'lockedAt', h.lockedAt, 'expiresAt', h.expiresAt, 'releasedAt', releasedAt, 'reason', reason)
redis.call('PUBLISH', KEYS[4], cjson.encode({ type = 'released', id = h.id, reason = reason }))
return {'OK', reason}
