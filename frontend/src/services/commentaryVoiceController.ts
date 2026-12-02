import type { Locale } from '../lib/i18n/i18n.tsx';
import type { CommentaryAudioPlayer } from './commentaryAudioPlayer.ts';
import { CommentaryTtsClient, type ICommentaryTtsClient } from './commentaryTtsClient.ts';

export class CommentaryVoiceController {
  private readonly audio: CommentaryAudioPlayer;
  private readonly ttsClient: ICommentaryTtsClient;
  private inFlightController: AbortController | null = null;
  private prefetchControllers = new Set<AbortController>();
  private disposed = false;

  constructor(audio: CommentaryAudioPlayer, ttsClient: ICommentaryTtsClient = new CommentaryTtsClient()) {
    this.audio = audio;
    this.ttsClient = ttsClient;
  }

  trySpeak(text: string, locale: Locale): void {
    try {
      if (this.disposed || this.audio.isMuted || !text.trim()) return;

      this.inFlightController?.abort();
      const controller = new AbortController();
      this.inFlightController = controller;

      void this.speakWithNeuralFallback(text, locale, controller);
    } catch {
      this.audio.reportFailure('speech-queue', 'Could not queue commentary speech');
    }
  }

  prefetch(text: string, locale: Locale): void {
    if (this.disposed || this.audio.isMuted || !text.trim()) return;
    const controller = new AbortController();
    this.prefetchControllers.add(controller);
    void this.ttsClient
      .synthesizeAsync(text, locale, controller.signal)
      .catch(() => {})
      .finally(() => {
        this.prefetchControllers.delete(controller);
      });
  }

  cancelPending(): void {
    this.inFlightController?.abort();
    this.inFlightController = null;
    for (const controller of this.prefetchControllers) {
      controller.abort();
    }
    this.prefetchControllers.clear();
    this.audio.stop();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPending();
  }

  private async speakWithNeuralFallback(text: string, locale: Locale, controller: AbortController): Promise<void> {
    try {
      const audioBytes = await this.ttsClient.synthesizeAsync(text, locale, controller.signal);
      if (this.disposed || controller.signal.aborted || this.audio.isMuted) return;

      if (audioBytes.length > 0) {
        this.audio.enqueue(audioBytes);
        return;
      }
    } catch {
      if (this.disposed || controller.signal.aborted || this.audio.isMuted) return;
    } finally {
      if (this.inFlightController === controller) {
        this.inFlightController = null;
      }
    }

    this.audio.enqueueSpeech(CommentaryTtsClient.sanitize(text, locale), locale);
  }
}
