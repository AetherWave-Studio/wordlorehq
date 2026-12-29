/**
 * Row 427: narration on OpenAI's Realtime API, before tts-1-hd shuts down on 2027-01-06.
 * Run with: node node_modules/tsx/dist/cli.mjs tests/realtime-tts.test.mts
 *
 * Holds what nothing else would notice breaking: long lines are spoken in chunks (the model reads ~900 chars and says
 * done); a misread line is spoken again and NEVER kept (a wrong word in an episode is worse than no episode); a busy
 * 503 handshake retries; a bad key stops at once; a gpt-realtime-* model takes the realtime path; the env override
 * used for voice samples works and the brand config on master still says tts-1-hd / fable until Andrew picks.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chunkText, wordSimilarity, speakChunk, isRealtimeModel, buildInstructions, REALTIME_VOICES, type SpeakFn } from '../scripts/lib/realtime-tts';

let n = 0;
const tests: Array<[string, () => void | Promise<void>]> = [];
const test = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);
const pcm = Buffer.alloc(4800);

test('chunkText keeps short lines whole and splits long ones at sentence ends, under the limit', () => {
  assert.deepEqual(chunkText('  Every word   has a story. '), ['Every word has a story.']);
  const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
  const parts = chunkText(long, 200);
  assert.ok(parts.length > 1);
  for (const p of parts) { assert.ok(p.length <= 200, p); assert.match(p, /\.$/); }
  assert.equal(parts.join(' '), long);
});

test('wordSimilarity: a faithful read scores high; a truncated or paraphrased one low; spoken numbers are fair', () => {
  const src = 'From Portuguese, around the fifteenth century, the word was coco - a grinning face.';
  assert.ok(wordSimilarity(src, 'From Portuguese around the fifteenth century the word was coco, a grinning face.') > 0.95);
  assert.ok(wordSimilarity(src, 'From Portuguese, around the fifteenth century.') < 0.75);
  assert.ok(wordSimilarity(src, 'This word comes from an old language and means a face.') < 0.6);
  assert.ok(wordSimilarity('In 1751, a Swedish chemist named it.', 'In seventeen fifty-one, a Swedish chemist named it.') >= 0.6);
});

test('speakChunk: a 503 handshake retries, then the good take is returned', async () => {
  let calls = 0;
  const speak: SpeakFn = async (text) => { calls++; if (calls < 3) throw Object.assign(new Error('busy'), { handshake: true, status: 503 }); return { pcm, transcript: text, model: 'm' }; };
  const r = await speakChunk('Every word has a story.', 'ballad', 0.85, 'gpt-realtime-2.1-mini', 'k', 'i', speak, [1, 1, 1]);
  assert.equal(calls, 3);
  assert.equal(r.transcript, 'Every word has a story.');
});

test('speakChunk: a 401 stops at once (no retry storm)', async () => {
  let calls = 0;
  const speak: SpeakFn = async () => { calls++; throw Object.assign(new Error('nope'), { handshake: true, status: 401 }); };
  await assert.rejects(speakChunk('Every word has a story.', 'ballad', 0.85, 'gpt-realtime-2.1-mini', 'k', 'i', speak, [1, 1, 1]));
  assert.equal(calls, 1);
});

test('speakChunk: a misread line is spoken again, and kept only once it is read right', async () => {
  let calls = 0;
  const line = 'Nickel is, literally, a goblin.';
  const speak: SpeakFn = async () => { calls++; return { pcm, transcript: calls === 1 ? 'Nickel.' : line, model: 'm' }; };
  const r = await speakChunk(line, 'ballad', 0.85, 'm', 'k', 'i', speak, [1]);
  assert.equal(calls, 2);
  assert.equal(r.transcript, line);
});

test('speakChunk: a line never read word for word is refused, never kept', async () => {
  const speak: SpeakFn = async () => ({ pcm, transcript: 'Something else entirely was said here.', model: 'm' });
  await assert.rejects(speakChunk('Nickel is, literally, a goblin.', 'ballad', 0.85, 'm', 'k', 'i', speak, [1]), /word for word/);
});

test('only gpt-realtime-* models take the realtime path; fable is not a realtime voice', () => {
  assert.equal(isRealtimeModel('gpt-realtime-2.1-mini'), true);
  assert.equal(isRealtimeModel('tts-1-hd'), false);
  assert.ok(!(REALTIME_VOICES as readonly string[]).includes('fable'));
});

test('the instructions tell the model to read, not answer, and carry the delivery note', () => {
  const s = buildInstructions('Warm, unhurried documentary narrator.');
  assert.match(s, /word for word/);
  assert.match(s, /Do not add, skip, translate, answer/);
  assert.match(s, /Delivery: Warm, unhurried documentary narrator\./);
});

test('generate-narration dispatches on the model and reads the WORDLORE_TTS_* override', () => {
  const src = readFileSync(new URL('../scripts/generate-narration.ts', import.meta.url), 'utf8');
  assert.match(src, /if \(isRealtimeModel\(n\.model\)\) \{\s*await realtimeLineToWav\(text, outputPath, n\);/);
  assert.match(src, /model: env\.WORDLORE_TTS_MODEL \|\| n\.model/);
  assert.match(src, /voice: env\.WORDLORE_TTS_VOICE \|\| n\.voice/);
});

test('the brand config is unchanged until Andrew picks a voice (row 427)', () => {
  const cfg = JSON.parse(readFileSync(new URL('../channel.config.json', import.meta.url), 'utf8'));
  // When he picks, change both lines and this test together.
  assert.equal(cfg.narration.model, 'tts-1-hd');
  assert.equal(cfg.narration.voice, 'fable');
});

for (const [name, fn] of tests) { await fn(); n++; console.log('ok', name); }
console.log(`${n} passed`);
