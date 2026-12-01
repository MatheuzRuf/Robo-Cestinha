import assert from 'node:assert/strict';
import test from 'node:test';
import { CommentaryAudioPlayer } from '../src/services/commentaryAudioPlayer.ts';

const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

test('keeps only the active clip and freshest queued clip when the queue fills', async () => {
  const played = [];
  const finishPlayback = [];
  const player = new CommentaryAudioPlayer({
    playbackSink: async (audio) => {
      played.push(audio[0]);
      await new Promise((resolve) => finishPlayback.push(resolve));
    },
  });

  for (let clip = 1; clip <= 5; clip += 1) player.enqueue(Uint8Array.of(clip));

  assert.deepEqual(played, [1]);
  finishPlayback[0]();
  await nextTurn();
  assert.deepEqual(played, [1, 5]);

  finishPlayback[1]();
  await nextTurn();
  player.dispose();
});

test('muting stops the active clip, clears pending clips, and drops muted enqueues', async () => {
  const played = [];
  const player = new CommentaryAudioPlayer({
    playbackSink: (audio, signal) =>
      new Promise((resolve) => {
        played.push(audio[0]);
        signal.addEventListener('abort', resolve, { once: true });
      }),
  });
  const muteChanges = [];
  player.subscribeMutedChanged((muted) => muteChanges.push(muted));
  player.enqueue(Uint8Array.of(1));
  player.enqueue(Uint8Array.of(2));

  player.setMuted(true);
  player.enqueue(Uint8Array.of(3));
  await nextTurn();
  assert.deepEqual(played, [1]);
  assert.deepEqual(muteChanges, [true]);

  player.setMuted(false);
  player.enqueue(Uint8Array.of(4));
  await nextTurn();
  assert.deepEqual(played, [1, 4]);
  assert.deepEqual(muteChanges, [true, false]);
  player.dispose();
});

test('passes queued speech to the browser sink without changing the commentary text', async () => {
  const spoken = [];
  const languages = [];
  const player = new CommentaryAudioPlayer({
    speechPlaybackSink: async (text, locale) => {
      spoken.push(text);
      languages.push(locale);
    },
  });
  const commentary = '**LeBron marcou vinte pontos esta noite! 🔥**';

  player.enqueueSpeech(commentary, 'pt-BR');
  await nextTurn();

  assert.deepEqual(spoken, [commentary]);
  assert.deepEqual(languages, ['pt-BR']);
  player.dispose();
});
