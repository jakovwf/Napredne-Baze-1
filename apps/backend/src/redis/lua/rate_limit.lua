-- numberOfKeys: 1
--
-- rate limit sa fiksnim prozorom: brojač po korisniku koji sam ističe posle prozora.
-- INCR i PEXPIRE su u istoj skripti, pa su atomični: ključ nikad ne ostaje bez roka
-- (inače bi korisnik ostao blokiran zauvek ako proces padne između dve komande).
--
-- KEYS: 1 rl:chat:{uid} ili rl:register:{ip}
-- ARGV: 1 limit (broj dozvoljenih u prozoru)  2 windowMs
--
-- povratna vrednost: {1, 0} dozvoljeno | {0, preostaloMs} odbijeno

local n = redis.call('INCR', KEYS[1])
if n == 1 then
  -- prvi zahtev u prozoru postavlja rok
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
if n > tonumber(ARGV[1]) then
  return {0, redis.call('PTTL', KEYS[1])}
end
return {1, 0}
