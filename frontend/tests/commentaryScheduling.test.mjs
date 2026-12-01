import assert from 'node:assert/strict';
import test from 'node:test';
import {
  interleaveFallbackFrames,
  sampleCommentaryFrames,
} from '../src/pages/MatchBroadcast/commentaryFrameSampling.ts';
import { pickFallback } from '../src/pages/MatchBroadcast/commentarySnapshot.ts';

test('samples twelve LLM lines across a thousand-frame game', () => {
  const eventFrames = Array.from({ length: 101 }, (_, index) => index * 10);
  const llmFrames = sampleCommentaryFrames(eventFrames, 1000);

  assert.equal(llmFrames.length, 12);
  assert.ok(llmFrames[0] <= 60);
  assert.ok(llmFrames.at(-1) >= 940);
  assert.ok(llmFrames.every((frame, index) => index === 0 || frame - llmFrames[index - 1] > 60));
});

test('places twelve fallback slots between the LLM slots through the end of the game', () => {
  const llmFrames = sampleCommentaryFrames(
    Array.from({ length: 101 }, (_, index) => index * 10),
    1000,
  );
  const fallbackFrames = interleaveFallbackFrames(llmFrames, 1000);

  assert.equal(fallbackFrames.length, 12);
  for (let index = 0; index < llmFrames.length; index += 1) {
    const nextLlmFrame = llmFrames[index + 1] ?? 1000;
    assert.ok(llmFrames[index] < fallbackFrames[index]);
    assert.ok(fallbackFrames[index] < nextLlmFrame);
  }
});

test('uses distinct fallback lines across a game and permits reuse in a new game', () => {
  const usedLines = new Set();
  const pickedLines = [];

  for (let index = 0; index < 12; index += 1) {
    const line = pickFallback(100, 1000, 0, 'en-US', () => 0, usedLines);
    assert.ok(line);
    assert.ok(!usedLines.has(line));
    usedLines.add(line);
    pickedLines.push(line);
  }

  assert.equal(new Set(pickedLines).size, 12);

  const nextGameLine = pickFallback(100, 1000, 0, 'en-US', () => 0, new Set());
  assert.equal(nextGameLine, pickedLines[0]);
});

test('returns null rather than repeating after the generic fallback pool is exhausted', () => {
  const usedLines = new Set();
  for (let index = 0; index < 12; index += 1) {
    const line = pickFallback(500, 1000, 10, 'en-US', () => 0, usedLines);
    assert.ok(line);
    usedLines.add(line);
  }

  assert.equal(pickFallback(500, 1000, 10, 'en-US', () => 0, usedLines), null);
});
