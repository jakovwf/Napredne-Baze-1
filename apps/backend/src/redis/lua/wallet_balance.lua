-- numberOfKeys: 2
--
-- wallet_balance: stanje kredita; korisnik koji ga još nema dobija početne kredite.
-- provera statusa i upis su jedna atomična operacija: posle gubitka Redisa niko ne sme da
-- dobije početne kredite pre nego što se pravo stanje vrati iz Cassandre.
--
-- KEYS: 1 canvas:status  2 wallet:balances
-- ARGV: 1 uid  2 startCredits
--
-- povratna vrednost: stanje, ili -1 dok platno nije spremno

if redis.call('GET', KEYS[1]) ~= 'ready' then return -1 end
redis.call('HSETNX', KEYS[2], ARGV[1], ARGV[2])
return tonumber(redis.call('HGET', KEYS[2], ARGV[1]))
