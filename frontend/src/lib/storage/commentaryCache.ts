import type { Locale } from '../i18n/i18n';

const CACHE_INDEX_KEY = 'robo-cestinha-commentary-cache:index';
const CACHE_KEY_PREFIX = 'robo-cestinha-commentary-cache:v1';
const MAX_CACHED_ENTRIES = 12;

function getCacheKey(matchId: string, locale: Locale): string {
  return [CACHE_KEY_PREFIX, matchId, locale].map(encodeURIComponent).join(':');
}

function readIndex(): string[] {
  try {
    const raw = window.localStorage.getItem(CACHE_INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function writeIndex(keys: string[]): void {
  try {
    window.localStorage.setItem(CACHE_INDEX_KEY, JSON.stringify(keys));
  } catch {
    // Ignore storage quota errors.
  }
}

export function getCachedMatchCommentary(matchId: string, locale: Locale): Map<number, string> | null {
  if (!matchId) return null;
  try {
    const key = getCacheKey(matchId, locale);
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;

    const map = new Map<number, string>();
    for (const entry of parsed) {
      if (Array.isArray(entry) && typeof entry[0] === 'number' && typeof entry[1] === 'string' && entry[1].trim()) {
        map.set(entry[0], entry[1]);
      }
    }
    return map.size > 0 ? map : null;
  } catch {
    return null;
  }
}

export function saveCachedMatchCommentary(
  matchId: string,
  locale: Locale,
  commentary: ReadonlyMap<number, string>,
): void {
  if (!matchId || commentary.size === 0) return;
  try {
    const key = getCacheKey(matchId, locale);
    const entries = [...commentary.entries()].filter(([, text]) => text.trim().length > 0);
    if (entries.length === 0) return;

    const index = readIndex().filter((existingKey) => existingKey !== key);
    index.push(key);
    while (index.length > MAX_CACHED_ENTRIES) {
      const evicted = index.shift();
      if (evicted) window.localStorage.removeItem(evicted);
    }

    window.localStorage.setItem(key, JSON.stringify(entries));
    writeIndex(index);
  } catch {
    // Ignore browser storage unavailability or quota errors.
  }
}
