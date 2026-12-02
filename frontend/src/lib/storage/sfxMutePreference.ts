const SFX_MUTE_KEY = 'gameSfx.muted';

export function getSfxMutedPreference(): boolean {
  try {
    return window.localStorage.getItem(SFX_MUTE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setSfxMutedPreference(muted: boolean): void {
  try {
    window.localStorage.setItem(SFX_MUTE_KEY, String(muted));
  } catch {
    // Keep mute state available for the current page if browser storage is unavailable.
  }
}
