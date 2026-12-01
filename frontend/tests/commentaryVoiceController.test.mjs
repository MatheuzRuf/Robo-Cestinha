import assert from 'node:assert/strict';
import test from 'node:test';
import { CommentaryAudioPlayer } from '../src/services/commentaryAudioPlayer.ts';
import { CommentaryVoiceController } from '../src/services/commentaryVoiceController.ts';

const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

test('plays both selected commentary lines sequentially and without changing their text', async () => {
  const spoken = [];
  const locales = [];
  const finishPlayback = [];
  const audio = new CommentaryAudioPlayer({
    speechPlaybackSink: async (text, locale) => {
      spoken.push(text);
      locales.push(locale);
      await new Promise((resolve) => finishPlayback.push(resolve));
    },
  });
  const voice = new CommentaryVoiceController(audio);
  const firstLine = 'A torcida está de pé!';
  const longLine = `O comentário segue completo mesmo quando é longo: ${'palavra '.repeat(40)}fim.`;

  voice.trySpeak(firstLine, 'pt-BR');
  voice.trySpeak(longLine, 'pt-BR');
  await nextTurn();
  assert.deepEqual(spoken, [firstLine]);

  finishPlayback[0]();
  await nextTurn();
  assert.deepEqual(spoken, [firstLine, longLine]);
  assert.deepEqual(locales, ['pt-BR', 'pt-BR']);
  assert.ok(spoken[1].length > 160);

  finishPlayback[1]();
  await nextTurn();
  voice.dispose();
  audio.dispose();
});

test('speaks the same commentary again after playback is restarted', async () => {
  const spoken = [];
  const audio = new CommentaryAudioPlayer({
    speechPlaybackSink: (text, _locale, signal) =>
      new Promise((resolve) => {
        spoken.push(text);
        signal.addEventListener('abort', resolve, { once: true });
      }),
  });
  const voice = new CommentaryVoiceController(audio);
  const line = 'The crowd is on its feet!';

  voice.trySpeak(line, 'en-US');
  await nextTurn();
  voice.cancelPending();
  voice.trySpeak(line, 'en-US');
  await nextTurn();

  assert.deepEqual(spoken, [line, line]);

  voice.cancelPending();
  voice.dispose();
  audio.dispose();
});

test('does not speak while muted and cancels active speech on mute', async () => {
  const spoken = [];
  let activeSignal;
  const audio = new CommentaryAudioPlayer({
    speechPlaybackSink: (text, _locale, signal) => {
      spoken.push(text);
      activeSignal = signal;
      return new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true });
      });
    },
  });
  const voice = new CommentaryVoiceController(audio);

  audio.setMuted(true);
  voice.trySpeak('Muted line', 'en-US');
  assert.deepEqual(spoken, []);

  audio.setMuted(false);
  voice.trySpeak('Line in progress', 'en-US');
  await nextTurn();
  audio.setMuted(true);
  await nextTurn();
  assert.deepEqual(spoken, ['Line in progress']);
  assert.equal(activeSignal.aborted, true);

  voice.dispose();
  audio.dispose();
});
