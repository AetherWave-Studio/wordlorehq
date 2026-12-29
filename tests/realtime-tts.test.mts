/**
 * Row 427: narration on OpenAI's Realtime API, before tts-1-hd shuts down on 2027-01-06.
 * Run with: node node_modules/tsx/dist/cli.mjs tests/realtime-tts.test.mts
 *
 * Holds what nothing else would notice breaking: long lines are spoken in chunks (the model reads ~900 chars and says
 * done); a misread line is spoken again and NEVER kept (a wrong word in an episode is worse than no episode); a busy
 * 503 handshake retries; a bad key stops at once; a gpt-realtime-* model takes the realtime path; the env override
 * used for voice samples works and the brand config names the voice Andrew picked (ballad, 2026-12-29).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chunkText, wordSimilarity, endsAsWritten, MIN_SIMILARITY, yearWords, cardinalWords, speakChunk, isRealtimeModel, buildInstructions, REALTIME_VOICES, type SpeakFn } from '../scripts/lib/realtime-tts';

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

test('wordSimilarity: a faithful read passes; a clipped end, added words and a wrong year fail (review of row 427)', () => {
  const src = 'From Portuguese, around the fifteenth century, the word was coco - a grinning face.';
  const ok = (sp: string) => wordSimilarity(src, sp) >= MIN_SIMILARITY && endsAsWritten(src, sp);
  assert.ok(ok('From Portuguese around the fifteenth century the word was coco, a grinning face.'));
  assert.ok(!ok('From Portuguese, around the fifteenth century, the word was coco.'), 'meaning clipped off the end');
  assert.ok(!ok('From Portuguese, around the fifteenth century.'));
  const outro = 'Every word has a story. Tomorrow: Lady.';
  assert.ok(wordSimilarity(outro, 'Sure! Here it is. Every word has a story. Tomorrow: Lady.') < MIN_SIMILARITY, 'a preamble');
  const yr = 'In 1751, a Swedish chemist pulled a new metal out of that ore.';
  assert.ok(wordSimilarity(yr, 'In seventeen fifty-one, a Swedish chemist pulled a new metal out of that ore.') >= MIN_SIMILARITY, 'year style');
  assert.ok(wordSimilarity(yr, 'In one thousand seven hundred fifty-one, a Swedish chemist pulled a new metal out of that ore.') >= MIN_SIMILARITY, 'cardinal style');
  assert.ok(wordSimilarity(yr, 'In seventeen fifteen, a Swedish chemist pulled a new metal out of that ore.') < MIN_SIMILARITY, 'wrong year');
  assert.ok(wordSimilarity('Around the 1600s, in Saxony.', 'Around the sixteen hundreds, in Saxony.') >= MIN_SIMILARITY, '1600s');
});

test('number words: cardinal and year readings', () => {
  assert.deepEqual(yearWords(1751), ['seventeen', 'fifty', 'one']);
  assert.deepEqual(yearWords(1600), ['sixteen', 'hundred']);
  assert.deepEqual(yearWords(1905), ['nineteen', 'oh', 'five']);
  assert.deepEqual(cardinalWords(1503), ['one', 'thousand', 'five', 'hundred', 'three']);
});

test('speakChunk: a failure AFTER the socket opened is retried, not fatal (review of row 427)', async () => {
  let calls = 0;
  const speak: SpeakFn = async (text) => { calls++; if (calls === 1) throw new Error('realtime response incomplete'); return { pcm, transcript: text, model: 'm' }; };
  const r = await speakChunk('Every word has a story.', 'ballad', 1, 'gpt-realtime-2.1-mini', 'k', 'i', speak, [1, 1]);
  assert.equal(calls, 2);
  assert.equal(r.transcript, 'Every word has a story.');
});

test('speakChunk: a 404 (bad model name) moves to the fallback model instead of stopping', async () => {
  process.env.WORDLORE_TTS_FALLBACK_MODEL = 'gpt-realtime-mini';
  const seen: string[] = [];
  const speak: SpeakFn = async (text, _v, _s, m) => { seen.push(m); if (m === 'gpt-realtime-gone') throw Object.assign(new Error('nf'), { handshake: true, status: 404 }); return { pcm, transcript: text, model: m }; };
  const r = await speakChunk('Every word has a story.', 'ballad', 1, 'gpt-realtime-gone', 'k', 'i', speak, [1]);
  delete process.env.WORDLORE_TTS_FALLBACK_MODEL;
  assert.deepEqual(seen, ['gpt-realtime-gone', 'gpt-realtime-mini']);
  assert.equal(r.model, 'gpt-realtime-mini');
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
  assert.match(s, /^# Voice\nWarm, unhurried documentary narrator\.\n/);
});

test('a mistyped speed override fails loudly', async () => {
  process.env.OPENAI_API_KEY ||= 'test-key-not-used';   // the module builds its client at import; no call is made
  const { narrationSettings } = await import('../scripts/generate-narration');
  assert.throws(() => narrationSettings({ WORDLORE_TTS_SPEED: 'fast' }), /not between 0.25 and 1.5/);
  assert.throws(() => narrationSettings({ WORDLORE_TTS_SPEED: '0' }));
  assert.equal(narrationSettings({ WORDLORE_TTS_SPEED: '1.14', WORDLORE_TTS_VOICE: 'ballad', WORDLORE_TTS_MODEL: 'gpt-realtime-2.1-mini' }).speed, 1.14);
  assert.equal(narrationSettings({}).voice, 'ballad');
});

test('generate-narration dispatches on the model and reads the WORDLORE_TTS_* override', () => {
  const src = readFileSync(new URL('../scripts/generate-narration.ts', import.meta.url), 'utf8');
  assert.match(src, /if \(isRealtimeModel\(n\.model\)\) \{\s*await realtimeLineToWav\(text, outputPath, n\);/);
  assert.match(src, /model: env\.WORDLORE_TTS_MODEL \|\| n\.model/);
  assert.match(src, /voice: env\.WORDLORE_TTS_VOICE \|\| n\.voice/);
});

test('the brand config names the voice Andrew picked (row 427)', () => {
  const cfg = JSON.parse(readFileSync(new URL('../channel.config.json', import.meta.url), 'utf8'));
  // ballad at about 126 words a minute, his choice 2026-12-29. Change the config and this test together.
  assert.equal(cfg.narration.model, 'gpt-realtime-2.1-mini');
  assert.equal(cfg.narration.voice, 'ballad');
});

for (const [name, fn] of tests) { await fn(); n++; console.log('ok', name); }
console.log(`${n} passed`);
