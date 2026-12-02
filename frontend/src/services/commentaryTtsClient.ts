import { API_BASE_URL } from '../config/api';
import type { Locale } from '../lib/i18n/i18n';

export interface ICommentaryTtsClient {
  synthesizeAsync(text: string, locale?: Locale, signal?: AbortSignal): Promise<Uint8Array>;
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
  static readonly TIMEOUT_SECONDS = 10;
  static readonly MAX_INPUT_CHARS = 260;
  static readonly MAX_RESPONSE_BYTES = 2_000_000;
  static readonly MAX_CACHE_ENTRIES = 120;

  private readonly fetchImpl: typeof fetch;
  private readonly cache = new Map<string, Uint8Array>();

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  static sanitize(text: string, locale: Locale = 'en-US'): string {
    const isPt = locale.toLowerCase().startsWith('pt');
    const approx = isPt ? 'cerca de' : 'about';
    const minutes = isPt ? 'minutos' : 'minutes';
    const seconds = isPt ? 'segundos' : 'seconds';
    const points = isPt ? 'pontos' : 'points';
    const versus = isPt ? 'contra' : 'versus';
    const scoreJoiner = isPt ? 'a' : 'to';
    const quarters = isPt
      ? ['primeiro quarto', 'segundo quarto', 'terceiro quarto', 'quarto quarto']
      : ['first quarter', 'second quarter', 'third quarter', 'fourth quarter'];

    let sanitized = text
      .replace(/[*#_`]/g, '')
      .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{FE0F}]/gu, '')
      .replace(/\u{200D}|\u{20E3}/gu, '')
      .replace(/~\s*(\d+)/g, `${approx} $1`)
      .replace(/\bapprox\.?\s*(\d+)/gi, `${approx} $1`)
      .replace(/~/g, '')
      .replace(/\b(\d+)\s*mins?\.?\b/gi, `$1 ${minutes}`)
      .replace(/\b(\d+)\s*secs?\.?\b/gi, `$1 ${seconds}`)
      .replace(/\b(\d+)\s*pts\.?\b/gi, `$1 ${points}`)
      .replace(/\b3\s*-?\s*pts?\b/gi, isPt ? 'bola de três' : 'three-pointer')
      .replace(/\b2\s*-?\s*pts?\b/gi, isPt ? 'bola de dois' : 'two-pointer')
      .replace(/\bQ([1-4])\b/g, (_, quarter: string) => quarters[Number(quarter) - 1] ?? `Q${quarter}`)
      .replace(/\bvs\.?\b/gi, versus)
      .replace(/\b(\d+)\s*[-–—]\s*(\d+)\b(?!\s*(?:point|pt|ponto))/gi, `$1 ${scoreJoiner} $2`)
      .replace(/\s*[—–]\s*/g, ', ')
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

  async synthesizeAsync(text: string, locale: Locale = 'en-US', signal?: AbortSignal): Promise<Uint8Array> {
    const sanitized = CommentaryTtsClient.sanitize(text, locale);
    if (!sanitized) return new Uint8Array();

    const cacheKey = `${locale}::${sanitized}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached;
    }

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
        response = await this.fetchImpl(`${API_BASE_URL}/commentary/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: sanitized, locale }),
          signal: controller.signal,
        });
      } catch {
        throw new CommentaryTtsException(-1, timedOut ? 'Request timed out' : 'Network request failed');
      }

      if (!response.ok) {
        throw new CommentaryTtsException(response.status, `HTTP ${response.status}`);
      }

      const buffer = await response.arrayBuffer();
      if (buffer.byteLength === 0) {
        throw new CommentaryTtsException(response.status, 'Audio data is empty');
      }
      if (buffer.byteLength > CommentaryTtsClient.MAX_RESPONSE_BYTES) {
        throw new CommentaryTtsException(response.status, 'Audio response too large');
      }

      const bytes = new Uint8Array(buffer);
      this.storeCache(cacheKey, bytes);
      return bytes;
    } catch (error) {
      if (error instanceof CommentaryTtsException) throw error;
      throw new CommentaryTtsException(-1, timedOut ? 'Request timed out' : 'Network request failed');
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abortRequest);
    }
  }

  private storeCache(key: string, audio: Uint8Array): void {
    this.cache.set(key, audio);
    if (this.cache.size > CommentaryTtsClient.MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }
}
