import type { Locale } from '../lib/i18n/i18n.tsx';
import type { CommentaryAudioPlayer } from './commentaryAudioPlayer.ts';

export class CommentaryVoiceController {
  private readonly audio: CommentaryAudioPlayer;
  private disposed = false;

  constructor(audio: CommentaryAudioPlayer) {
    this.audio = audio;
  }

  trySpeak(text: string, locale: Locale): void {
    try {
      if (this.disposed || this.audio.isMuted || !text.trim()) return;

      this.audio.enqueueSpeech(text, locale);
    } catch {
      this.audio.reportFailure('speech-queue', 'Could not queue commentary speech');
    }
  }

  cancelPending(): void {
    this.audio.stop();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPending();
  }
}
