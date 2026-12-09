-- numberOfKeys: 9
--
-- buy_pixels: kupovina piksela od sistema kao jedna atomična operacija. između provere stanja
-- i upisa vlasništva nijedna druga komanda ne može da se ubaci, pa dva korisnika ne mogu da kupe
-- isti piksel i niko ne može da potroši više nego što ima. redis nema rollback, zato se sve
-- provere rade pre prvog upisa: kupovina je sve ili ništa.
--
-- KEYS: 1 canvas:status    2 config:canvas   3 wallet:balances   4 heat:cells
--       5 pixels:owners    6 pixels:user:{uid}                   7 zones:active
--       8 stream:events    9 market:updates (pub/sub kanal)
-- ARGV: 1 uid  2 username  3 x1  4 y1  5 x2  6 y2  7 nowMs
--       8 maxTotal (najviša ukupna cena koju kupac prihvata)
--       9 startCredits  10 heatCellSize  11 basePrice  12 trajanje vlasništva (ms)
--       13 najviše piksela po kupovini  14 najviše piksela po korisniku  15 txId
--
-- cena piksela: basePrice + floor(sqrt(potezi u njegovoj heatmap ćeliji)); ista formula kao
-- pixelPrice() u shared paketu
--
-- povratna vrednost:
--   {'OK', ukupnaCena, krediti, istekMs, brojPiksela}
--   {'ERR_NOT_READY'} | {'ERR_INVALID_RECT'} | {'ERR_TOO_LARGE'} | {'ERR_ZONE_LOCKED', zoneId}
--   {'ERR_TAKEN', x, y} | {'ERR_PRICE_CHANGED', ukupnaCena}
--   {'ERR_INSUFFICIENT', ukupnaCena, krediti} | {'ERR_OWNED_LIMIT', vecPosedujes}

-- dok traje oporavak, krediti, heat i vlasništva možda još nisu vraćeni iz Cassandre
if redis.call('GET', KEYS[1]) ~= 'ready' then return {'ERR_NOT_READY'} end
local cfg = redis.call('HMGET', KEYS[2], 'width', 'height')
local width, height = tonumber(cfg[1]), tonumber(cfg[2])
if not width or not height then return {'ERR_NOT_READY'} end

local function isInt(v) return v ~= nil and v == math.floor(v) end
local x1, y1, x2, y2 = tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6])
if not (isInt(x1) and isInt(y1) and isInt(x2) and isInt(y2))
   or x1 < 0 or y1 < 0 or x2 >= width or y2 >= height or x1 > x2 or y1 > y2 then
  return {'ERR_INVALID_RECT'}
end
local count = (x2 - x1 + 1) * (y2 - y1 + 1)
if count > tonumber(ARGV[13]) then return {'ERR_TOO_LARGE'} end

-- zona drugog korisnika: kupovina bi zaobišla zaključavanje, jer vlasnik piksela sme da boji i u
-- tuđoj zoni. dva pravougaonika se preklapaju ako se preklapaju i po x i po y
local now = tonumber(ARGV[7])
for _, m in ipairs(redis.call('ZRANGEBYSCORE', KEYS[7], '(' .. ARGV[7], '+inf')) do
  local id, ax1, ay1, ax2, ay2, owner =
    string.match(m, '([^|]+)|(%d+)|(%d+)|(%d+)|(%d+)|([^|]+)')
  if id and owner ~= ARGV[1] and x1 <= tonumber(ax2) and tonumber(ax1) <= x2
     and y1 <= tonumber(ay2) and tonumber(ay1) <= y2 then
    return {'ERR_ZONE_LOCKED', id}
  end
end

-- svaki piksel mora biti slobodan; usput se računa cena (heat se čita jednom po ćeliji)
local cellSize, basePrice = tonumber(ARGV[10]), tonumber(ARGV[11])
local fields, heatOf, total = {}, {}, 0
for y = y1, y2 do
  for x = x1, x2 do
    local field = x .. ':' .. y
    -- polje kome je istekao rok se ovde već ne vidi (HEXISTS ga ne računa)
    if redis.call('HEXISTS', KEYS[5], field) == 1 then return {'ERR_TAKEN', x, y} end
    local cell = math.floor(x / cellSize) .. ':' .. math.floor(y / cellSize)
    local heat = heatOf[cell]
    if heat == nil then
      heat = tonumber(redis.call('HGET', KEYS[4], cell)) or 0
      heatOf[cell] = heat
    end
    total = total + basePrice + math.floor(math.sqrt(heat))
    fields[#fields + 1] = field
  end
end

-- cena je u međuvremenu porasla preko onoga što kupac prihvata
if total > tonumber(ARGV[8]) then return {'ERR_PRICE_CHANGED', total} end

-- novi korisnik dobija početne kredite (isto kao u place_pixel.lua i wallet_balance.lua)
redis.call('HSETNX', KEYS[3], ARGV[1], ARGV[9])
local balance = tonumber(redis.call('HGET', KEYS[3], ARGV[1]))
if balance < total then return {'ERR_INSUFFICIENT', total, balance} end

-- ograničenje: broji se samo vlasništvo koje još traje
local owned = redis.call('ZCOUNT', KEYS[6], '(' .. ARGV[7], '+inf')
if owned + count > tonumber(ARGV[14]) then return {'ERR_OWNED_LIMIT', owned} end

-- od ove tačke nema ranijeg povratka: izvršavaju se svi upisi
local expiresAt = string.format('%.0f', now + tonumber(ARGV[12]))
balance = redis.call('HINCRBY', KEYS[3], ARGV[1], -total)
-- istekla vlasništva ovog korisnika se čiste usput
redis.call('ZREMRANGEBYSCORE', KEYS[6], '-inf', ARGV[7])
local value = ARGV[1] .. '|' .. expiresAt .. '|' .. ARGV[2]
for _, field in ipairs(fields) do
  -- HSET na postojeće polje skida istek, ali ovde polje ne postoji; istek se postavlja odmah
  redis.call('HSET', KEYS[5], field, value)
  redis.call('HPEXPIREAT', KEYS[5], expiresAt, 'FIELDS', 1, field)
  redis.call('ZADD', KEYS[6], expiresAt, field)
end

-- događaj za worker koji upisuje vlasništvo, stanje kredita i istoriju u cassandru
redis.call('XADD', KEYS[8], '*',
  'type', 'pixels_purchased', 'txId', ARGV[15], 'uid', ARGV[1], 'username', ARGV[2],
  'x1', ARGV[3], 'y1', ARGV[4], 'x2', ARGV[5], 'y2', ARGV[6],
  'pixels', count, 'total', total, 'balance', balance,
  'purchasedAt', ARGV[7], 'expiresAt', expiresAt)
-- obaveštenje svim api instancama (one ga šalju klijentima kao market:purchased)
redis.call('PUBLISH', KEYS[9], cjson.encode({
  x1 = x1, y1 = y1, x2 = x2, y2 = y2,
  ownerId = ARGV[1], ownerName = ARGV[2], expiresAt = tonumber(expiresAt),
}))
return {'OK', total, balance, tonumber(expiresAt), count}
