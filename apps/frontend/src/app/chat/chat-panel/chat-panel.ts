import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { CHAT_MAX_LENGTH } from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { ChatStore } from '../chat.store';

const STICK_PX = 40;
const COLLAPSED_KEY = 'pb.chat.collapsed';
const NARROW_QUERY = '(max-width: 767px)';

function isNarrow(): boolean {
  return window.matchMedia(NARROW_QUERY).matches;
}

@Component({
  selector: 'app-chat-panel',
  imports: [DatePipe, MatButton, RouterLink],
  templateUrl: './chat-panel.html',
  styleUrl: './chat-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.open]': 'chat.open()' },
})
export class ChatPanel {
  protected readonly chat = inject(ChatStore);
  protected readonly auth = inject(AuthStore);
  protected readonly maxLength = CHAT_MAX_LENGTH;
  protected readonly text = signal('');

  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private stick = true;

  constructor() {
    this.chat.setOpen(!isNarrow() && localStorage.getItem(COLLAPSED_KEY) !== '1');
    afterRenderEffect(() => {
      this.chat.messages();
      const el = this.list()?.nativeElement;
      if (el && this.stick) el.scrollTop = el.scrollHeight;
    });
  }

  protected onScroll(el: HTMLElement): void {
    this.stick = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
  }

  protected toggle(): void {
    this.stick = true;
    this.chat.toggle();
    if (!isNarrow()) localStorage.setItem(COLLAPSED_KEY, this.chat.open() ? '0' : '1');
  }

  protected onInput(value: string): void {
    this.text.set(value);
    if (this.chat.error()) this.chat.clearError();
  }

  protected async submit(): Promise<void> {
    if (this.chat.sending()) return;
    this.stick = true;
    if (await this.chat.send(this.text())) this.text.set('');
  }
}
