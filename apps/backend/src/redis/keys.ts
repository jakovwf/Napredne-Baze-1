export const RedisKeys = {
  canvasMain: (): string => 'canvas:main',
  canvasVersion: (): string => 'canvas:version',
  canvasStatus: (): string => 'canvas:status',
  configCanvas: (): string => 'config:canvas',

  cooldown: (uid: string): string => `cooldown:${uid}`,

  session: (sid: string): string => `session:${sid}`,
  onlineUsers: (): string => 'online:users',

  zonesActive: (): string => 'zones:active',
  zone: (id: string): string => `zone:${id}`,
  zonesUpdates: (): string => 'zones:updates',

  streamMoves: (): string => 'stream:moves',
  streamEvents: (): string => 'stream:events',
  canvasUpdates: (): string => 'canvas:updates',
  chatGlobal: (): string => 'chat:global',

  walletBalances: (): string => 'wallet:balances',
  walletLoaded: (): string => 'wallet:loaded',

  rlChat: (uid: string): string => `rl:chat:${uid}`,
  rlRegister: (ip: string): string => `rl:register:${ip}`,

  lockRecovery: (): string => 'lock:recovery',
  lockSnapshot: (): string => 'lock:snapshot',
  lockZoneScheduler: (): string => 'lock:zone-scheduler',
} as const;
