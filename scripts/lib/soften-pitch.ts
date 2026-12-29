/**
 * Runs soften_pitch.py on a narration WAV (row 427: Andrew found ballad "way too excited" and picked the slightly
 * subdued take). Praat lives in a private Python environment under node_modules/.cache, made on first use, so the
 * cloud routine needs no extra setup step. A failure stops the narration: an episode in the livelier voice, next to
 * three subdued ones, is not something anyone would notice until it was posted.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const PRAAT = 'praat-parselmouth==0.4.7';
const ENV_DIR = path.resolve(__dirname, '..', '..', 'node_modules', '.cache', 'wordlore-praat');
const PYTHON = path.join(ENV_DIR, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
const hasPraat = () => {
  try { execFileSync(PYTHON, ['-c', 'import parselmouth'], { stdio: 'ignore' }); return true; } catch { return false; }
};

function ensurePraat(): void {
  if (fs.existsSync(PYTHON) && hasPraat()) return;
  const system = process.platform === 'win32' ? 'python' : 'python3';
  console.log('  installing the pitch tool (first run only)');
  try {
    try {
      execFileSync(system, ['-m', 'venv', ENV_DIR], { stdio: 'pipe' });
    } catch {
      // Debian images ship python3 without ensurepip; virtualenv brings its own pip.
      execFileSync(system, ['-m', 'pip', 'install', '-q', '--break-system-packages', 'virtualenv'], { stdio: 'pipe' });
      execFileSync(system, ['-m', 'virtualenv', '-q', '--clear', ENV_DIR], { stdio: 'pipe' });
    }
    execFileSync(PYTHON, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', PRAAT], { stdio: 'pipe' });
  } catch (e) {
    const detail = String((e as { stderr?: Buffer }).stderr ?? e).trim().slice(-400);
    throw new Error(`could not install ${PRAAT}, which the subdued narrator needs (python3 with pip): ${detail}`);
  }
}

export function softenPitch(wavPath: string, pitch: { range: number; shift: number }): void {
  if (!(pitch.range > 0 && pitch.range <= 1) || !(Math.abs(pitch.shift) <= 3)) {
    throw new Error(`narration pitch is out of bounds: range ${pitch.range} (0 to 1), shift ${pitch.shift} (-3 to 3)`);
  }
  ensurePraat();
  execFileSync(PYTHON, [path.join(__dirname, 'soften_pitch.py'), wavPath, String(pitch.range), String(pitch.shift)], { stdio: ['ignore', 'ignore', 'inherit'] });
}
