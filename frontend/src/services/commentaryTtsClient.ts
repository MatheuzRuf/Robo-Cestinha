export interface ICommentaryTtsClient {
  synthesizeAsync(text: string, signal?: AbortSignal): Promise<Uint8Array>;
}

export class CommentaryTtsException extends Error {
  readonly statusCode: number;
  readonly reason: string;

  constructor(statusCode: number, reason: string) {
    super(`TTS request failed (${statusCode}): ${reason}`);
    this.name = 'CommentaryTtsException';
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

export class CommentaryTtsClient implements ICommentaryTtsClient {
  static readonly BASE_URL = 'https://text.pollinations.ai/openai';
  static readonly MODEL = 'openai-audio';
  static readonly VOICE = 'nova';
  static readonly FORMAT = 'mp3';
  static readonly TIMEOUT_SECONDS = 15;
  static readonly MAX_INPUT_CHARS = 220;
  static readonly MAX_RESPONSE_BYTES = 2_000_000;

  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  static sanitize(text: string): string {
    let sanitized = text
      .replace(/[*#_`]/g, '')
      .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{FE0F}]/gu, '')
      .replace(/\u{200D}|\u{20E3}/gu, '')
      .replace(/(^|\s)["']+|["']+(?=\s|$)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (sanitized.length > CommentaryTtsClient.MAX_INPUT_CHARS) {
      const truncated = sanitized.slice(0, CommentaryTtsClient.MAX_INPUT_CHARS);
      const lastSpace = truncated.lastIndexOf(' ');
      sanitized = truncated.slice(0, lastSpace > 0 ? lastSpace : CommentaryTtsClient.MAX_INPUT_CHARS).trim();
    }

    return sanitized;
  }

  async synthesizeAsync(text: string, signal?: AbortSignal): Promise<Uint8Array> {
    const sanitized = CommentaryTtsClient.sanitize(text);
    if (!sanitized) return new Uint8Array();

    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, CommentaryTtsClient.TIMEOUT_SECONDS * 1000);
    const abortRequest = () => controller.abort();

    if (signal?.aborted) {
      controller.abort();
    } else {
      signal?.addEventListener('abort', abortRequest, { once: true });
    }

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(CommentaryTtsClient.BASE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: CommentaryTtsClient.MODEL,
            messages: [
              {
                role: 'user',
                content: `Read this basketball commentary line exactly as written, in an excited sports-announcer voice: "${sanitized}"`,
              },
            ],
            modalities: ['text', 'audio'],
            audio: { voice: CommentaryTtsClient.VOICE, format: CommentaryTtsClient.FORMAT },
          }),
          signal: controller.signal,
        });
      } catch {
        throw new CommentaryTtsException(-1, timedOut ? 'Request timed out' : 'Network request failed');
      }

      if (!response.ok) {
        throw new CommentaryTtsException(response.status, `HTTP ${response.status}`);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new CommentaryTtsException(
          timedOut ? -1 : response.status,
          timedOut ? 'Request timed out' : 'Malformed response',
        );
      }

      const audioData = getAudioData(payload);
      if (!audioData) {
        throw new CommentaryTtsException(response.status, 'Audio data missing');
      }

      let binaryAudio: string;
      try {
        binaryAudio = atob(audioData);
      } catch {
        throw new CommentaryTtsException(response.status, 'Invalid audio data');
      }

      if (binaryAudio.length === 0) {
        throw new CommentaryTtsException(response.status, 'Audio data is empty');
      }
      if (binaryAudio.length > CommentaryTtsClient.MAX_RESPONSE_BYTES) {
        throw new CommentaryTtsException(response.status, 'Audio response too large');
      }

      return Uint8Array.from(binaryAudio, (character) => character.charCodeAt(0));
    } catch (error) {
      if (error instanceof CommentaryTtsException) throw error;
      throw new CommentaryTtsException(-1, timedOut ? 'Request timed out' : 'Network request failed');
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abortRequest);
    }
  }
}

function getAudioData(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('choices' in payload)) return null;

  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;

  const choice = choices[0];
  if (typeof choice !== 'object' || choice === null || !('message' in choice)) return null;

  const message = choice.message;
  if (typeof message !== 'object' || message === null || !('audio' in message)) return null;

  const audio = message.audio;
  if (typeof audio !== 'object' || audio === null || !('data' in audio)) return null;

  return typeof audio.data === 'string' && audio.data.length > 0 ? audio.data : null;
}
