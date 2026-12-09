-- numberOfKeys: 6
--
-- list_pixels: vlasnik stavlja svoje piksele na prodaju (cena veća od 0) ili ih skida sa prodaje
-- (cena 0). atomično, jer vlasništvo ne sme da se promeni između provere i upisa oglasa: tuđi
-- piksel ne može da se stavi na prodaju, a kupljen piksel ne sme da zadrži stari oglas.
--
-- KEYS: 1 canvas:status  2 config:canvas  3 pixels:owners  4 market:listings (ZSET)
--       5 stream:events  6 market:updates (pub/sub kanal)
-- ARGV: 1 uid  2 username  3 x1  4 y1  5 x2  6 y2  7 cena po pikselu (0 = skini sa prodaje)
--       8 najviše piksela  9 nowMs  10 txId
--
-- povratna vrednost:
--   {'OK', brojPiksela}
--   {'ERR_NOT_READY'} | {'ERR_INVALID_RECT'} | {'ERR_TOO_LARGE'} | {'ERR_INVALID_PRICE'}
--   {'ERR_NOT_OWNER', x, y}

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
if count > tonumber(ARGV[8]) then return {'ERR_TOO_LARGE'} end

local price = tonumber(ARGV[7])
if not isInt(price) or price < 0 then return {'ERR_INVALID_PRICE'} end

-- svaki piksel mora biti njegov (polje kome je istekao rok se ovde ne vidi)
local fields = {}
for y = y1, y2 do
  for x = x1, x2 do
    local field = x .. ':' .. y
    local current = redis.call('HGET', KEYS[3], field)
    if not current or string.match(current, '^([^|]+)') ~= ARGV[1] then
      return {'ERR_NOT_OWNER', x, y}
    end
    fields[#fields + 1] = field
  end
end

for _, field in ipairs(fields) do
  if price > 0 then
    -- ZADD na postojeći član samo menja cenu
    redis.call('ZADD', KEYS[4], price, field)
  else
    redis.call('ZREM', KEYS[4], field)
  end
end

-- događaj za worker koji upisuje oglase u cassandru (cena 0 briše)
redis.call('XADD', KEYS[5], '*',
  'type', 'pixels_listed', 'txId', ARGV[10], 'uid', ARGV[1], 'username', ARGV[2],
  'x1', ARGV[3], 'y1', ARGV[4], 'x2', ARGV[5], 'y2', ARGV[6],
  'pixels', count, 'price', price, 'listedAt', ARGV[9])
-- obaveštenje svim api instancama (one ga šalju klijentima kao market:listed)
redis.call('PUBLISH', KEYS[6], cjson.encode({
  type = 'listed', x1 = x1, y1 = y1, x2 = x2, y2 = y2,
  sellerId = ARGV[1], sellerName = ARGV[2], price = price,
}))
return {'OK', count}
