/**
 * Row 427: every episode names a music bed that exists, and the render refuses one that does not.
 * Run with: node node_modules/tsx/dist/cli.mjs tests/music-bed.test.mts
 * Why: a missing bed was skipped quietly, so 19 episodes from week 2026-11-30 asked for "warm" and shipped silent.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

process.env.OPENAI_API_KEY ||= 'test-key-not-used';   // render-video imports the narration module, which builds a client
const { assertMusicBed, MUSIC_VARIANTS } = await import('../scripts/render-video');

const root = path.resolve(import.meta.dirname, '..');
const assets = path.join(root, 'remotion', 'assets', 'audio');
let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log('ok', name); };

test('each allowed variant has its file on disk', () => {
  for (const v of MUSIC_VARIANTS) assert.ok(existsSync(path.join(assets, `music-bed-${v}.mp3`)), v);
});

test('the render refuses a bed that does not exist', () => {
  assert.throws(() => assertMusicBed('warm', assets), /refusing to render it silent/);
  assert.doesNotThrow(() => assertMusicBed('dark', assets));
});

test('every draft names an existing bed (or none, which means dark)', () => {
  const drafts = path.join(root, 'src', 'lib', 'wordlore-content', 'drafts');
  const bad: string[] = [];
  for (const wk of readdirSync(drafts)) for (const f of readdirSync(path.join(drafts, wk))) {
    if (!f.endsWith('.json')) continue;
    const v = JSON.parse(readFileSync(path.join(drafts, wk, f), 'utf8')).musicVariant ?? 'dark';
    if (!(MUSIC_VARIANTS as readonly string[]).includes(v)) bad.push(`${wk}/${f}: ${v}`);
  }
  assert.deepEqual(bad, []);
});

test('the routine prompt says dark or light only', () => {
  assert.match(readFileSync(path.join(root, '.wordlore-context', 'routine-prompt.md'), 'utf8'), /`musicVariant` is `"dark"` or `"light"`, nothing else/);
});

console.log(`${n} passed`);
