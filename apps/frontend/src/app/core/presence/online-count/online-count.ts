import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { SocketService } from '../../socket/socket';

/** "Online: N" u toolbar-u; broj dolazi sa servera kroz presence:count */
@Component({
  selector: 'app-online-count',
  templateUrl: './online-count.html',
  styleUrl: './online-count.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OnlineCount {
  protected readonly socket = inject(SocketService);
}
