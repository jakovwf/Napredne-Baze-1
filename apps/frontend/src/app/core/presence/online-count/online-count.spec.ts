import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SocketService } from '../../socket/socket';
import { OnlineCount } from './online-count';

describe('OnlineCount', () => {
  const online = signal<number | null>(null);

  beforeEach(() => {
    online.set(null);
    TestBed.configureTestingModule({
      imports: [OnlineCount],
      providers: [{ provide: SocketService, useValue: { online } }],
    });
  });

  it('pre prvog presence:count prikazuje crticu, pa broj sa servera', async () => {
    const fixture = TestBed.createComponent(OnlineCount);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent?.trim()).toBe('Online: –');

    online.set(3);
    await fixture.whenStable();
    expect(el.textContent?.trim()).toBe('Online: 3');

    online.set(0);
    await fixture.whenStable();
    expect(el.textContent?.trim()).toBe('Online: 0');
  });
});
