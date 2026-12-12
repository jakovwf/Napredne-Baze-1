import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { SocketService } from '../../socket/socket';

@Component({
  selector: 'app-online-count',
  templateUrl: './online-count.html',
  styleUrl: './online-count.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OnlineCount {
  protected readonly socket = inject(SocketService);
}
