const MAX_COMMENTARY_FRAMES = 2;

export function sampleCommentaryFrames<T>(frames: readonly T[]): T[] {
  if (frames.length === 0) return [];

  if (frames.length <= MAX_COMMENTARY_FRAMES) return [...frames];
  return [frames[0], frames[frames.length - 1]];
}
