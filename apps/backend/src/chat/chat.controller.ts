import { Controller, Get } from '@nestjs/common';
import type { ChatMessagePayload } from '@pixelboard/shared';
import { ChatService } from './chat.service';

@Controller('chat')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  /** poslednjih 50 poruka, hronološki; javno (i gost čita chat) */
  @Get('recent')
  recent(): Promise<ChatMessagePayload[]> {
    return this.chat.recent();
  }
}
