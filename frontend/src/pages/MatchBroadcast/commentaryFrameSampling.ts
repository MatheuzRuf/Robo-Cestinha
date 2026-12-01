const LLM_LINES_PER_GAME = 12;

export function sampleCommentaryFrames(
  frames: readonly number[],
  totalFrames: number = frames.at(-1) ?? 0,
): number[] {
  const sortedFrames = [...new Set(frames)].sort((first, second) => first - second);
  if (sortedFrames.length === 0) return [];

  const sampleCount = Math.min(LLM_LINES_PER_GAME, sortedFrames.length);
  const selected = new Set<number>();
  for (let index = 0; index < sampleCount; index += 1) {
    const targetFrame = ((index + 0.5) / sampleCount) * totalFrames;
    let nearestFrame = sortedFrames[0];
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const frame of sortedFrames) {
      if (selected.has(frame)) continue;
      const distance = Math.abs(frame - targetFrame);
      if (distance < nearestDistance) {
        nearestFrame = frame;
        nearestDistance = distance;
      }
    }
    selected.add(nearestFrame);
  }
  return [...selected].sort((first, second) => first - second);
}

export function interleaveFallbackFrames(
  llmFrames: readonly number[],
  totalFrames: number,
): number[] {
  const orderedFrames = [...new Set(llmFrames)].sort((first, second) => first - second);
  const fallbackFrames = orderedFrames.map((frame, index) => {
    const nextFrame = orderedFrames[index + 1] ?? totalFrames;
    return Math.round((frame + nextFrame) / 2);
  });
  return [...new Set(
    fallbackFrames.filter((frame, index) => frame > orderedFrames[index] && !orderedFrames.includes(frame)),
  )];
}
