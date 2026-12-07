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

/** koliko piksela od dna se još smatra "na dnu" (auto-scroll) */
const STICK_PX = 40;

/** sklopivi chat panel preko platna; gost čita, prijavljen korisnik piše */
@Component({
  selector: 'app-chat-panel',
  imports: [DatePipe, MatButton, RouterLink],
  templateUrl: './chat-panel.html',
  styleUrl: './chat-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatPanel {
  protected readonly chat = inject(ChatStore);
  protected readonly auth = inject(AuthStore);
  protected readonly maxLength = CHAT_MAX_LENGTH;
  protected readonly text = signal('');

  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  /** auto-scroll samo dok je korisnik na dnu liste (ne prekida čitanje starijih poruka) */
  private stick = true;

  constructor() {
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
