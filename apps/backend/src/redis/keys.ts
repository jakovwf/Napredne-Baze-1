/** katalog redis ključeva; ključevi se nigde ne kucaju ručno, samo kroz ovu mapu */
export const RedisKeys = {
  // platno
  canvasMain: (): string => 'canvas:main',
  canvasVersion: (): string => 'canvas:version',
  canvasStatus: (): string => 'canvas:status',
  configCanvas: (): string => 'config:canvas',

  // cooldown
  cooldown: (uid: string): string => `cooldown:${uid}`,

  // sesije i online status
  session: (sid: string): string => `session:${sid}`,
  onlineUsers: (): string => 'online:users',

  // zone
  zonesActive: (): string => 'zones:active',
  zone: (id: string): string => `zone:${id}`,
  zonesUpdates: (): string => 'zones:updates', // pub/sub kanal

  // streamovi i pub/sub
  streamMoves: (): string => 'stream:moves',
  streamEvents: (): string => 'stream:events',
  canvasUpdates: (): string => 'canvas:updates', // pub/sub kanal
  chatGlobal: (): string => 'chat:global',

  // marketplace
  walletBalances: (): string => 'wallet:balances', // hash: userId → krediti
  heatCells: (): string => 'heat:cells', // hash: "cx:cy" → broj poteza
  marketLoaded: (): string => 'market:loaded', // krediti, heat i vlasništva su učitani iz Cassandre
  // hash "x:y" → "vlasnikId|istekMs|vlasnikIme", svako polje ističe samo (HPEXPIREAT)
  pixelOwners: (): string => 'pixels:owners',
  marketUpdates: (): string => 'market:updates', // pub/sub kanal: kupovine i oglasi
  // ZSET oglasa: član "x:y", score = cena po pikselu; prodavac je trenutni vlasnik piksela
  marketListings: (): string => 'market:listings',
  // prefiks ključa piksela korisnika, za skripte koje ključ grade same
  userPixelsPrefix: (): string => 'pixels:user:',
  // ZSET piksela jednog korisnika, score = istek; služi za ograničenje broja piksela
  userPixels: (uid: string): string => `pixels:user:${uid}`,

  // rate limit
  rlChat: (uid: string): string => `rl:chat:${uid}`,
  rlRegister: (ip: string): string => `rl:register:${ip}`,

  // distribuirani lock-ovi
  lockRecovery: (): string => 'lock:recovery',
  lockSnapshot: (): string => 'lock:snapshot',
  lockZoneScheduler: (): string => 'lock:zone-scheduler',
} as const;
