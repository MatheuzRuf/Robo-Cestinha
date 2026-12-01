import assert from 'node:assert/strict';
import test from 'node:test';
import { CommentaryTtsClient, CommentaryTtsException } from '../src/services/commentaryTtsClient.ts';

test('sanitizes markdown, surrounding quotes, emojis, and whitespace', () => {
  assert.equal(CommentaryTtsClient.sanitize('**"OMG" 🔥 it\'s a miracle!\n'), "OMG it's a miracle!");
  assert.equal(CommentaryTtsClient.sanitize('   '), '');
});

test('returns empty bytes without making a request for empty sanitized text', async () => {
  let requests = 0;
  const client = new CommentaryTtsClient(async () => {
    requests += 1;
    return new Response();
  });

  assert.deepEqual(await client.synthesizeAsync('   '), new Uint8Array());
  assert.equal(requests, 0);
});

test('posts the expected request and decodes the audio bytes', async () => {
  let requestUrl;
  let requestOptions;
  const expectedAudio = Uint8Array.from([0x49, 0x44, 0x33, 0x01, 0x02]);
  const audioData = Buffer.from(expectedAudio).toString('base64');
  const client = new CommentaryTtsClient(async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return Response.json({
      choices: [{ message: { audio: { data: audioData } } }],
    });
  });

  const actual = await client.synthesizeAsync('LeBron has twenty points tonight!');

  assert.equal(requestUrl, CommentaryTtsClient.BASE_URL);
  assert.equal(requestOptions.method, 'POST');
  assert.equal(requestOptions.headers['Content-Type'], 'application/json');
  assert.equal('Authorization' in requestOptions.headers, false);
  assert.deepEqual(JSON.parse(requestOptions.body), {
    model: 'openai-audio',
    messages: [
      {
        role: 'user',
        content:
          'Read this basketball commentary line exactly as written, in an excited sports-announcer voice: "LeBron has twenty points tonight!"',
      },
    ],
    modalities: ['text', 'audio'],
    audio: { voice: 'nova', format: 'mp3' },
  });
  assert.deepEqual(actual, expectedAudio);
});

test('throws a status-bearing exception when the API does not succeed', async () => {
  const client = new CommentaryTtsClient(async () => new Response('', { status: 503 }));

  await assert.rejects(client.synthesizeAsync('Score!'), (error) => {
    assert.ok(error instanceof CommentaryTtsException);
    assert.equal(error.statusCode, 503);
    assert.equal(error.reason, 'HTTP 503');
    return true;
  });
});

test('rejects missing and oversized audio data', async () => {
  const missingAudioClient = new CommentaryTtsClient(async () => Response.json({ choices: [] }));
  await assert.rejects(missingAudioClient.synthesizeAsync('Score!'), {
    name: 'CommentaryTtsException',
    statusCode: 200,
    reason: 'Audio data missing',
  });

  const oversizedAudio = Buffer.alloc(CommentaryTtsClient.MAX_RESPONSE_BYTES + 1).toString('base64');
  const oversizedAudioClient = new CommentaryTtsClient(async () =>
    Response.json({ choices: [{ message: { audio: { data: oversizedAudio } } }] }),
  );
  await assert.rejects(oversizedAudioClient.synthesizeAsync('Score!'), {
    name: 'CommentaryTtsException',
    statusCode: 200,
    reason: 'Audio response too large',
  });
});
