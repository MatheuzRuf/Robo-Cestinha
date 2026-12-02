import type { Locale } from '../lib/i18n/i18n.tsx';

type AudioPlaybackSink = (audio: Uint8Array, signal: AbortSignal) => Promise<void>;
type SpeechPlaybackSink = (text: string, locale: Locale, signal: AbortSignal) => Promise<void>;
type MutedChangedListener = (muted: boolean) => void;
type PlaybackItem = { kind: 'audio'; audio: Uint8Array } | { kind: 'speech'; text: string; locale: Locale };

export class CommentaryAudioPlayer {
  static readonly MAX_QUEUED = 2;

  private queue: PlaybackItem[] = [];
  private muted = false;
  private disposed = false;
  private consuming = false;
  private currentController: AbortController | null = null;
  private readonly failureKinds = new Set<string>();
  private readonly mutedChangedListeners = new Set<MutedChangedListener>();
  private readonly playbackSink: AudioPlaybackSink;
  private readonly speechPlaybackSink: SpeechPlaybackSink;

  constructor(
    options: { muted?: boolean; playbackSink?: AudioPlaybackSink; speechPlaybackSink?: SpeechPlaybackSink } = {},
  ) {
    this.muted = options.muted ?? false;
    this.playbackSink = options.playbackSink ?? playInBrowser;
    this.speechPlaybackSink = options.speechPlaybackSink ?? speakInBrowser;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    try {
      if (this.disposed || muted === this.muted) return;

      this.muted = muted;
      if (muted) {
        this.queue = [];
        this.currentController?.abort();
      }

      for (const listener of this.mutedChangedListeners) {
        try {
          listener(muted);
        } catch {
          this.reportFailure('muted-change-listener', 'Mute change listener failed');
        }
      }
    } catch {
      this.reportFailure('mute', 'Could not change commentary mute state');
    }
  }

  enqueue(audio: Uint8Array): void {
    try {
      if (this.disposed || this.muted || audio.length === 0) return;

      this.enqueueItem({ kind: 'audio', audio: new Uint8Array(audio) });
    } catch {
      this.reportFailure('enqueue', 'Could not queue commentary audio');
    }
  }

  enqueueSpeech(text: string, locale: Locale): void {
    try {
      if (this.disposed || this.muted || !text.trim()) return;
      this.enqueueItem({ kind: 'speech', text, locale });
    } catch {
      this.reportFailure('enqueue-speech', 'Could not queue commentary speech');
    }
  }

  stop(): void {
    try {
      this.queue = [];
      this.currentController?.abort();
    } catch {
      this.reportFailure('stop', 'Could not stop commentary playback');
    }
  }

  subscribeMutedChanged(listener: MutedChangedListener): () => void {
    try {
      this.mutedChangedListeners.add(listener);
      return () => {
        try {
          this.mutedChangedListeners.delete(listener);
        } catch {
          this.reportFailure('muted-change-listener', 'Could not remove mute change listener');
        }
      };
    } catch {
      this.reportFailure('muted-change-listener', 'Could not add mute change listener');
      return () => {};
    }
  }

  reportFailure(kind: string, reason: string): void {
    try {
      if (this.failureKinds.has(kind)) return;
      this.failureKinds.add(kind);
      console.warn(`[CommentaryAudioPlayer] ${reason}`);
    } catch {
      // Logging must not interrupt playback or mute controls.
    }
  }

  dispose(): void {
    try {
      if (this.disposed) return;
      this.disposed = true;
      this.queue = [];
      this.currentController?.abort();
      this.mutedChangedListeners.clear();
    } catch {
      this.reportFailure('dispose', 'Could not dispose commentary audio player');
    }
  }

  private enqueueItem(item: PlaybackItem): void {
    const queuedCount = this.queue.length + (this.currentController ? 1 : 0);
    if (queuedCount >= CommentaryAudioPlayer.MAX_QUEUED) this.queue.shift();
    this.queue.push(item);
    void this.drainQueue();
  }

  private async drainQueue(): Promise<void> {
    if (this.consuming || this.disposed || this.muted) return;
    this.consuming = true;

    try {
      while (!this.disposed && !this.muted && this.queue.length > 0) {
        const audio = this.queue.shift();
        if (!audio) continue;

        const controller = new AbortController();
        this.currentController = controller;
        try {
          if (audio.kind === 'speech') {
            await this.speechPlaybackSink(audio.text, audio.locale, controller.signal);
          } else {
            await this.playbackSink(audio.audio, controller.signal);
          }
        } catch {
          if (!controller.signal.aborted) this.reportFailure('playback', 'Commentary audio playback failed');
        } finally {
          if (this.currentController === controller) this.currentController = null;
        }
      }
    } catch {
      this.reportFailure('consumer', 'Commentary audio queue failed');
    } finally {
      this.consuming = false;
      if (!this.disposed && !this.muted && this.queue.length > 0) void this.drainQueue();
    }
  }
}

function pickBestBrowserVoice(locale: Locale): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const target = locale.toLowerCase();
  const langPrefix = target.split('-')[0] ?? target;
  const matching = voices.filter(
    (voice) => voice.lang.toLowerCase() === target || voice.lang.toLowerCase().startsWith(`${langPrefix}-`),
  );
  const candidates = matching.length > 0 ? matching : voices;
  return (
    candidates.find((voice) => /natural|neural|google|microsoft/i.test(voice.name)) ??
    candidates.find((voice) => !voice.localService) ??
    candidates[0] ??
    null
  );
}

function speakInBrowser(text: string, locale: Locale, signal: AbortSignal): Promise<void> {
  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis === 'undefined' ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    return Promise.reject(new Error('Browser speech synthesis is unavailable'));
  }

  return new Promise<void>((resolve, reject) => {
    let finished = false;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = locale;
    utterance.rate = 1.08;
    utterance.pitch = 1.04;
    utterance.voice = pickBestBrowserVoice(locale);
    const cleanup = () => {
      signal.removeEventListener('abort', stop);
      utterance.onend = null;
      utterance.onerror = null;
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve();
    };
    const fail = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new Error('Browser speech synthesis failed'));
    };
    const stop = () => {
      finish();
      window.speechSynthesis.cancel();
    };

    utterance.onend = finish;
    utterance.onerror = (event) => {
      if (signal.aborted || event.error === 'canceled') {
        finish();
      } else {
        fail();
      }
    };

    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) {
      stop();
      return;
    }

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      fail();
    }
  });
}

async function playInBrowser(audioBytes: Uint8Array, signal: AbortSignal): Promise<void> {
  const objectUrl = URL.createObjectURL(new Blob([Uint8Array.from(audioBytes)], { type: 'audio/mpeg' }));
  let audio: HTMLAudioElement;
  try {
    audio = new Audio(objectUrl);
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }

  await new Promise<void>((resolve, reject) => {
    let finished = false;
    const cleanup = () => {
      signal.removeEventListener('abort', stop);
      audio.removeEventListener('ended', finish);
      audio.removeEventListener('error', fail);
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // Release the object URL even if the browser audio element is already unavailable.
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve();
    };
    const fail = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new Error('Audio playback failed'));
    };
    const stop = () => finish();

    signal.addEventListener('abort', stop, { once: true });
    audio.addEventListener('ended', finish, { once: true });
    audio.addEventListener('error', fail, { once: true });
    if (signal.aborted) {
      stop();
      return;
    }

    try {
      void audio.play().catch(fail);
    } catch {
      fail();
    }
  });
}
