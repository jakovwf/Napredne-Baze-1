import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { ChatSendAck } from '@pixelboard/shared';
import type { CanvasServer, CanvasSocket } from '../canvas/canvas.gateway';
import { ChatService } from './chat.service';

/**
 * chat:send → chat:message svim klijentima. korisnika u socket.data postavlja middleware
 * iz CanvasGateway-a (svi gateway-i dele isti Socket.IO server).
 */
@WebSocketGateway()
export class ChatGateway {
  @WebSocketServer() server!: CanvasServer;

  constructor(private readonly chat: ChatService) {}

  @SubscribeMessage('chat:send')
  async onSend(
    @ConnectedSocket() socket: CanvasSocket,
    @MessageBody() payload: unknown,
  ): Promise<ChatSendAck> {
    const user = socket.data.user;
    if (!user) return { ok: false, error: 'UNAUTHORIZED' };

    const text = (payload as { text?: unknown } | null)?.text;
    const res = await this.chat.send(user, text);
    if (!res.ok) {
      return res.retryInMs
        ? { ok: false, error: res.error, retryInMs: res.retryInMs }
        : { ok: false, error: res.error };
    }
    // običan emit ide kroz redis adapter, pa stiže klijentima na svim api instancama
    this.server.emit('chat:message', res.message);
    return { ok: true };
  }
}
