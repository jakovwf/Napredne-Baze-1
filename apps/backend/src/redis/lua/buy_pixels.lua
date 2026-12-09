-- numberOfKeys: 10
--
-- buy_pixels: kupovina piksela (od sistema ili od drugih korisnika) kao jedna atomična operacija. između provere stanja
-- i upisa vlasništva nijedna druga komanda ne može da se ubaci, pa dva korisnika ne mogu da kupe
-- isti piksel i niko ne može da potroši više nego što ima. redis nema rollback, zato se sve
-- provere rade pre prvog upisa: kupovina je sve ili ništa.
--
-- KEYS: 1 canvas:status    2 config:canvas   3 wallet:balances   4 heat:cells
--       5 pixels:owners    6 pixels:user:{uid}                   7 zones:active
--       8 stream:events    9 market:updates (pub/sub kanal)
--       10 market:listings (ZSET: član "x:y", score cena po pikselu)
-- ARGV: 1 uid  2 username  3 x1  4 y1  5 x2  6 y2  7 nowMs
--       8 maxTotal (najviša ukupna cena koju kupac prihvata)
--       9 startCredits  10 heatCellSize  11 basePrice  12 trajanje vlasništva (ms)
--       13 najviše piksela po kupovini  14 najviše piksela po korisniku  15 txId
--       16 prefiks ključa piksela korisnika ("pixels:user:")
--
-- cena slobodnog piksela: basePrice + floor(sqrt(potezi u njegovoj heatmap ćeliji)); ista formula
-- kao pixelPrice() u shared paketu. tuđ piksel se kupuje samo ako je na oglasu, po ceni oglasa;
-- kupac plaća prodavcu, a vlasništvo dobija ceo novi period. jedna kupovina sme da meša slobodne
-- piksele i oglase više prodavaca, i dalje sve ili ništa.
--
-- skripta ZREM-uje piksele prodavaca iz ZSET-a pixels:user:{prodavac}, čiji ključ sama gradi iz
-- prefiksa (ARGV[16]), pa radi na jednoj Redis instanci, ali ne na Cluster-u
--
-- povratna vrednost:
--   {'OK', ukupnaCena, krediti, istekMs, brojPiksela, odKorisnika}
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

-- svaki piksel mora biti slobodan ili na oglasu; usput se računa cena (heat se čita jednom po ćeliji)
local cellSize, basePrice = tonumber(ARGV[10]), tonumber(ARGV[11])
local fields, heatOf, total = {}, {}, 0
local sales, sellerIds, resale = {}, {}, 0
for y = y1, y2 do
  for x = x1, x2 do
    local field = x .. ':' .. y
    -- polje kome je istekao rok se ovde već ne vidi (HGET vraća false), pa je piksel slobodan
    local current = redis.call('HGET', KEYS[5], field)
    if current then
      local sellerId, sellerName = string.match(current, '^([^|]+)|%d+|(.*)$')
      local listed = redis.call('ZSCORE', KEYS[10], field)
      -- svoj piksel se ne kupuje, a tuđ samo ako je na oglasu
      if not sellerId or sellerId == ARGV[1] or not listed then return {'ERR_TAKEN', x, y} end
      local price = tonumber(listed)
      total = total + price
      resale = resale + 1
      local s = sales[sellerId]
      if not s then
        s = {uid = sellerId, username = sellerName, amount = 0, pixels = 0, fields = {}}
        sales[sellerId] = s
        sellerIds[#sellerIds + 1] = sellerId
      end
      s.amount = s.amount + price
      s.pixels = s.pixels + 1
      s.fields[#s.fields + 1] = field
    else
      local cell = math.floor(x / cellSize) .. ':' .. math.floor(y / cellSize)
      local heat = heatOf[cell]
      if heat == nil then
        heat = tonumber(redis.call('HGET', KEYS[4], cell)) or 0
        heatOf[cell] = heat
      end
      total = total + basePrice + math.floor(math.sqrt(heat))
    end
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

-- prodavci dobijaju novac i gube piksele (i novi prodavac dobija početne kredite)
local salesOut = {}
for _, sellerId in ipairs(sellerIds) do
  local s = sales[sellerId]
  redis.call('HSETNX', KEYS[3], sellerId, ARGV[9])
  s.balance = redis.call('HINCRBY', KEYS[3], sellerId, s.amount)
  local userKey = ARGV[16] .. sellerId
  for _, field in ipairs(s.fields) do redis.call('ZREM', userKey, field) end
  salesOut[#salesOut + 1] = {
    uid = s.uid, username = s.username, amount = s.amount, pixels = s.pixels, balance = s.balance,
  }
end

-- istekla vlasništva ovog korisnika se čiste usput
redis.call('ZREMRANGEBYSCORE', KEYS[6], '-inf', ARGV[7])
local value = ARGV[1] .. '|' .. expiresAt .. '|' .. ARGV[2]
for _, field in ipairs(fields) do
  -- HSET skida istek polja koje je imalo prethodnog vlasnika; novi istek se postavlja odmah
  redis.call('HSET', KEYS[5], field, value)
  redis.call('HPEXPIREAT', KEYS[5], expiresAt, 'FIELDS', 1, field)
  redis.call('ZADD', KEYS[6], expiresAt, field)
  -- oglas (prodat ili zaostao od isteklog vlasnika) više ne važi
  redis.call('ZREM', KEYS[10], field)
end

-- događaj za worker koji upisuje vlasništvo, stanje kredita i istoriju u cassandru
redis.call('XADD', KEYS[8], '*',
  'type', 'pixels_purchased', 'txId', ARGV[15], 'uid', ARGV[1], 'username', ARGV[2],
  'x1', ARGV[3], 'y1', ARGV[4], 'x2', ARGV[5], 'y2', ARGV[6],
  'pixels', count, 'total', total, 'balance', balance,
  'purchasedAt', ARGV[7], 'expiresAt', expiresAt)
-- prodaje korisnicima (JSON, jer stream polja su ravna); cjson prazan niz kodira kao {}, pa se
-- polje piše samo kad ima prodaja
if #salesOut > 0 then
  redis.call('XADD', KEYS[8], '*', 'type', 'pixels_sales', 'txId', ARGV[15], 'buyer', ARGV[2],
    'purchasedAt', ARGV[7], 'sales', cjson.encode(salesOut))
end
-- obaveštenje svim api instancama (one ga šalju klijentima kao market:purchased)
redis.call('PUBLISH', KEYS[9], cjson.encode({
  type = 'purchased', x1 = x1, y1 = y1, x2 = x2, y2 = y2,
  ownerId = ARGV[1], ownerName = ARGV[2], expiresAt = tonumber(expiresAt),
}))
return {'OK', total, balance, tonumber(expiresAt), count, resale}
