/**
 * Row 598: episodes render on GitHub from narration made elsewhere, with no OpenAI key.
 * Run with: env -u OPENAI_API_KEY npx tsx tests/ready-narration.test.mts
 *
 * Holds what would otherwise only show in a finished video: a script edited after its recording, a recording in the
 * wrong voice, or a missing line must stop the render. Also that the workflow stays manual, keyless and read-only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

delete process.env.OPENAI_API_KEY; // importing must work on a machine with no key
const { assertReadyNarration, buildScripts, narrationSettings, saveReadyNarration } = await import('../scripts/generate-narration');

const root = path.join(import.meta.dirname, '..');
const draft = path.join(root, 'src/lib/wordlore-content/drafts/2026-12-28/cloud.json');
const input = JSON.parse(fs.readFileSync(draft, 'utf-8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-'));
const audio = path.join(tmp, 'audio');
const ready = path.join(tmp, 'ready');
fs.mkdirSync(path.join(audio, 'voiceover'), { recursive: true });
for (const { beat } of buildScripts(input)) fs.writeFileSync(path.join(audio, 'voiceover', `beat-${beat}.wav`), Buffer.alloc(4000));
const manifest = path.join(ready, 'narration.json');
let n = 0;
const test = (name: string, fn: () => void) => {
  fs.rmSync(ready, { recursive: true, force: true });
  saveReadyNarration(draft, audio, ready);
  fn();
  n++;
  console.log(`ok ${name}`);
};
const edit = (fn: (m: Record<string, unknown>) => void) => {
  const m = JSON.parse(fs.readFileSync(manifest, 'utf-8'));
  fn(m);
  fs.writeFileSync(manifest, JSON.stringify(m));
};

try {
  test('a recording of this script in the channel voice is accepted', () => {
    assertReadyNarration(input, ready);
    assert.equal(JSON.parse(fs.readFileSync(manifest, 'utf-8')).settings.voice, narrationSettings().voice);
  });
  test('a script edited after its recording is refused', () => {
    assert.throws(() => assertReadyNarration({ ...input, hook: `${input.hook} Really.` }, ready), /beat 1 does not match/);
  });
  test('a recording in another voice or pace is refused', () => {
    edit((m) => { m.settings = { ...narrationSettings(), voice: 'cedar' }; });
    assert.throws(() => assertReadyNarration(input, ready), /voice "cedar"/);
    edit((m) => { m.settings = { ...narrationSettings(), speed: 1 }; });
    assert.throws(() => assertReadyNarration(input, ready), /speed 1/);
  });
  test('a recording without the subdued pitch setting is refused', () => {
    edit((m) => { m.settings = { ...narrationSettings(), pitch: undefined }; });
    assert.throws(() => assertReadyNarration(input, ready), /made with pitch undefined/);
  });
  test('a missing or empty line is refused', () => {
    fs.writeFileSync(path.join(ready, 'beat-6.wav'), '');
    assert.throws(() => assertReadyNarration(input, ready), /beat-6/);
    fs.rmSync(path.join(ready, 'beat-6.wav'));
    assert.throws(() => assertReadyNarration(input, ready), /beat-6/);
  });
  test('the workflow is manual only, holds no secret and cannot write to the repo', () => {
    const yml = fs.readFileSync(path.join(root, '.github/workflows/render-episodes.yml'), 'utf-8').replace(/^\s*#.*$/gm, '');
    const on = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:'));
    assert.match(on, /workflow_dispatch:/);
    assert.doesNotMatch(on, /pull_request|push:|schedule:/);
    assert.doesNotMatch(yml, /secrets\.|contents: write/);
    assert.match(yml, /permissions:\n {2}contents: read/);
  });
  console.log(`${n} passed`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
