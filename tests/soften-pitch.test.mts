/**
 * Row 427: the narrator is slightly subdued. Run with: npx tsx tests/soften-pitch.test.mts
 * A made-up voice whose pitch glides over an octave must come back with a narrower glide and the same length.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { softenPitch } from '../scripts/lib/soften-pitch';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch-'));
const wav = path.join(dir, 'a.wav');
/** Highest and lowest tone frequency, from zero crossings of the low-passed signal in 50 ms steps. */
const spanSemitones = () => {
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', wav, '-af', 'lowpass=f=250,lowpass=f=250', '-ar', '24000', '-ac', '1', '-f', 's16le', '-']);
  const x = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 2)));
  const hz: number[] = [];
  for (let i = 4800; i + 2400 < x.length - 4800; i += 1200) {
    const at: number[] = [];
    for (let j = i + 1; j < i + 2400; j++) if (x[j - 1] < 0 && x[j] >= 0) at.push(j);
    if (at.length > 2) hz.push((24000 * (at.length - 1)) / (at[at.length - 1] - at[0]));
  }
  hz.sort((a, b) => a - b);
  return { semitones: 12 * Math.log2(hz[Math.floor(hz.length * 0.95)] / hz[Math.floor(hz.length * 0.05)]), samples: x.length };
};
try {
  const f = '2*PI*(160*t-40/PI*cos(PI*t))';
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `aevalsrc=0.3*sin(${f})+0.15*sin(2*(${f}))+0.08*sin(3*(${f})):s=24000:d=4`, wav]);
  const before = spanSemitones();
  softenPitch(wav, { range: 0.75, shift: 0 });
  const after = spanSemitones();
  const kept = after.semitones / before.semitones;
  assert.ok(kept > 0.65 && kept < 0.85, `kept ${kept.toFixed(2)} of the swing, expected about 0.75`);
  assert.ok(Math.abs(after.samples - before.samples) < 240, 'length changed');
  assert.throws(() => softenPitch(wav, { range: 0, shift: 0 }), /out of bounds/);
  console.log(`3 passed (kept ${kept.toFixed(2)} of ${before.semitones.toFixed(1)} semitones)`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
