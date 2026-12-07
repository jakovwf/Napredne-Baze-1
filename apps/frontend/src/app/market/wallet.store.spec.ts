import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { WalletStore } from './wallet.store';

describe('WalletStore', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  it('load preuzima stanje, set ga menja, clear briše', async () => {
    const store = TestBed.inject(WalletStore);
    const p = store.load();
    http.expectOne('/api/wallet').flush({ balance: 500 });
    await p;
    expect(store.balance()).toBe(500);

    store.set(501);
    expect(store.balance()).toBe(501);
    store.clear();
    expect(store.balance()).toBeNull();
  });

  it('odgovor koji stigne posle odjave se odbacuje', async () => {
    const store = TestBed.inject(WalletStore);
    const p = store.load();
    store.clear();
    http.expectOne('/api/wallet').flush({ balance: 500 });
    await p;
    expect(store.balance()).toBeNull();
  });
});
