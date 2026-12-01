const COMMENTARY_MUTE_KEY = 'commentary.muted';

export function getCommentaryMutedPreference(): boolean {
  try {
    return window.localStorage.getItem(COMMENTARY_MUTE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setCommentaryMutedPreference(muted: boolean): void {
  try {
    window.localStorage.setItem(COMMENTARY_MUTE_KEY, String(muted));
  } catch {
    // Keep mute state available for the current page if browser storage is unavailable.
  }
}
