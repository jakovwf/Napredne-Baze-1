import { isOriginAllowed, loadConfig } from './config';

const base = {
  APP_ROLE: 'api',
  REDIS_URL: 'redis://localhost:6379',
  CASSANDRA_CONTACT_POINTS: 'localhost',
  CASSANDRA_DC: 'dc1',
  CASSANDRA_KEYSPACE: 'ks',
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: 'tajna-lozinka',
};

describe('konfiguracija', () => {
  it('produkcija odbija podrazumevanu admin lozinku', () => {
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        ADMIN_PASSWORD: 'change-me',
      }),
    ).toThrow(/ADMIN_PASSWORD/);
    expect(loadConfig({ ...base, NODE_ENV: 'production' }).nodeEnv).toBe(
      'production',
    );
  });

  it('ALLOWED_ORIGINS: lista bez razmaka i završne kose crte, podrazumevano prazna', () => {
    expect(loadConfig(base).allowedOrigins).toEqual([]);
    expect(
      loadConfig({
        ...base,
        ALLOWED_ORIGINS: ' https://a.example.com/, https://b.example.com ',
      }).allowedOrigins,
    ).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('TRUST_PROXY: podrazumevano 1, 0 je dozvoljeno, negativno nije', () => {
    expect(loadConfig(base).trustProxy).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: '0' }).trustProxy).toBe(0);
    expect(loadConfig({ ...base, TRUST_PROXY: '2' }).trustProxy).toBe(2);
    expect(() => loadConfig({ ...base, TRUST_PROXY: '-1' })).toThrow(
      /TRUST_PROXY/,
    );
  });

  it('MARKET_OWNERSHIP_MINUTES: podrazumevano 24 h, u konfiguraciji su milisekunde', () => {
    expect(loadConfig(base).market.ownershipMs).toBe(24 * 60 * 60_000);
    expect(
      loadConfig({ ...base, MARKET_OWNERSHIP_MINUTES: '2' }).market.ownershipMs,
    ).toBe(120_000);
    expect(() =>
      loadConfig({ ...base, MARKET_OWNERSHIP_MINUTES: '0' }),
    ).toThrow(/MARKET_OWNERSHIP_MINUTES/);
  });

  it('isOriginAllowed: prazna lista i zahtev bez Origin-a prolaze, ostalo mora biti na listi', () => {
    expect(isOriginAllowed('https://zlo.example', [])).toBe(true);
    expect(isOriginAllowed(undefined, ['https://a.example.com'])).toBe(true);
    expect(
      isOriginAllowed('https://a.example.com', ['https://a.example.com']),
    ).toBe(true);
    expect(
      isOriginAllowed('https://zlo.example', ['https://a.example.com']),
    ).toBe(false);
  });
});
