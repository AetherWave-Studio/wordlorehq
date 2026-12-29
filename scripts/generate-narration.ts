/**
 * generate-narration.ts — vendored into the wordlorehq repo from the local skill.
 *
 * Reads a Wordlore input JSON, stitches per-beat narration scripts per the
 * formulas in the Wordlore brand spec, calls the OpenAI voice in channel.config.json,
 * writes per-beat WAVs, measures their durations, concatenates them into a
 * single `remotion/assets/audio/voiceover.mp3`, and returns the duration array
 * for the render step to use as `beatDurationsSec`.
 *
 * Usage:
 *   OPENAI_API_KEY=sk-... npx tsx scripts/generate-narration.ts examples/nightmare.json
 *
 * Requires:
 *   - OPENAI_API_KEY in env
 *   - ffmpeg + ffprobe on PATH
 *   - npm install openai
 */

import OpenAI from 'openai';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import type { WordloreInput } from '../remotion/Composition';
import { channel } from '../src/lib/channel';
import { isRealtimeModel, realtimeLineToWav } from './lib/realtime-tts';
import { softenPitch } from './lib/soften-pitch';

// Load .env, overriding the shell env. On Andrew's workstation the shell
// OPENAI_API_KEY is stale/revoked; the valid key lives in a gitignored .env.
// This must run before the OpenAI client is constructed below. It is a no-op
// for the cloud routine (no .env present; key comes from routine env vars).
dotenv.config({ override: true });

// Built on first use: a render from ready narration imports this file on a
// machine with no key, and the constructor throws without one.
let client: OpenAI | undefined;
const openai = () => (client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY }));

// ---- Per-beat script stitching (formulas from the Wordlore brand spec) ----

interface BeatScript {
  beat: number;
  text: string;
}

export const buildScripts = (input: WordloreInput): BeatScript[] => {
  const useTease = !input.outro || input.outro.type === 'tease';
  const outroLine =
    useTease && input.outro?.nextWord
      ? `Every word has a story. Tomorrow: ${input.outro.nextWord}.`
      : `Every word has a story. Drop a word in the comments. I'll dig it up.`;

  return [
    { beat: 1, text: input.hook },
    {
      beat: 2,
      text: `${input.word}. ${input.partOfSpeech}. ${input.definition}.`,
    },
    { beat: 3, text: input.modernAnchor },
    {
      beat: 4,
      text: `From ${input.origin.language}, around ${input.origin.era}, the word was ${input.origin.originalWord} - ${input.origin.originalMeaning}.`,
    },
    {
      beat: 5,
      // journey may be a single string OR an array of chunks. The visual
      // layer time-slices the array across the beat; the TTS layer reads
      // them back-to-back as one continuous narration so the audio doesn't
      // have gaps the viewer wouldn't expect from a single voice take.
      text: Array.isArray(input.journey)
        ? input.journey.map((s) => s.trim()).join(' ')
        : input.journey,
    },
    {
      beat: 6,
      text: `Your ${input.payoff.setupWord} ${input.payoff.connector} ${input.payoff.revelation}.`,
    },
    { beat: 7, text: outroLine },
  ];
};

// ---- OpenAI TTS call (model, voice and pace from channel.config.json) ----

/**
 * The narrator for this run: channel.config.json, unless WORDLORE_TTS_MODEL /
 * WORDLORE_TTS_VOICE / WORDLORE_TTS_SPEED override it (row 427: voice samples
 * are rendered with an override, so the brand config on master changes only
 * when Andrew has chosen the new voice).
 */
export function narrationSettings(env: Record<string, string | undefined> = process.env) {
  const n = channel.narration;
  const speed = env.WORDLORE_TTS_SPEED ? Number(env.WORDLORE_TTS_SPEED) : n.speed;
  // review: a mistyped speed must fail loudly, not quietly fall back to the config's pace
  if (!Number.isFinite(speed) || speed < 0.25 || speed > 1.5) throw new Error(`narration speed ${env.WORDLORE_TTS_SPEED ?? n.speed} is not between 0.25 and 1.5`);
  return {
    model: env.WORDLORE_TTS_MODEL || n.model,
    voice: env.WORDLORE_TTS_VOICE || n.voice,
    speed,
    style: env.WORDLORE_TTS_STYLE ?? n.style,
    pitch: n.pitch,
  };
}

async function generateBeatAudio(text: string, outputPath: string): Promise<void> {
  const n = narrationSettings();
  // Row 427: OpenAI retires tts-1-hd on 2027-01-06. Its replacement speaks only
  // over a Realtime session, so a gpt-realtime-* model takes the other path.
  if (isRealtimeModel(n.model)) {
    await realtimeLineToWav(text, outputPath, n);
    if (n.pitch) softenPitch(outputPath, n.pitch);
    return;
  }
  const response = await openai().audio.speech.create({
    model: n.model,
    voice: n.voice as Parameters<
      OpenAI['audio']['speech']['create']
    >[0]['voice'],
    input: text,
    response_format: 'wav',
    // Configured below 1.0 on purpose. 1.0 reads "rushed/urgent" on
    // contemplative beats; the channel's default lands closer to documentary
    // narrator cadence while staying natural.
    speed: n.speed,
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(outputPath, buffer);
}

// ---- Audio measurement and concatenation via ffmpeg ----

function measureWavDuration(wavPath: string): number {
  const out = execSync(
    `ffprobe -v error -show_entries format=duration -of csv=p=0 "${wavPath}"`,
    { encoding: 'utf-8' }
  );
  return parseFloat(out.trim());
}

/**
 * Apply EBU R128 loudness normalization to a WAV in-place. Run after TTS
 * generation so each per-beat WAV (mounted individually by Composition.tsx
 * at its visual start frame) plays at consistent -16 LUFS, clearly above
 * the music bed (~0.22 gain) and the SFX stack (~0.4–0.6 gain).
 */
function loudnormInPlace(wavPath: string): void {
  const tmp = wavPath + '.norm.wav';
  execSync(
    `ffmpeg -y -hide_banner -loglevel error -i "${wavPath}" ` +
      `-af "loudnorm=I=-16:LRA=11:TP=-1.5" ` +
      `-ar 24000 -ac 1 "${tmp}"`
  );
  fs.renameSync(tmp, wavPath);
}

function concatenateWavsToMp3(wavPaths: string[], outputMp3: string): void {
  const listFile = path.join(path.dirname(outputMp3), '.concat-list.txt');
  const listBody = wavPaths.map((p) => `file '${path.resolve(p)}'`).join('\n');
  fs.writeFileSync(listFile, listBody);
  // Concat WAVs then apply EBU R128 loudness normalization on the way out.
  // -16 LUFS integrated + -1.5 dBTP gets the voiceover up to a level that
  // sits clearly above the music bed (0.25 gain) and on top of the SFX
  // (0.5-0.7 gain) without further per-track gain changes. OpenAI TTS
  // tends to deliver around -23 LUFS which feels quiet next to the SFX.
  execSync(
    `ffmpeg -y -hide_banner -loglevel error -f concat -safe 0 -i "${listFile}" ` +
      `-af "loudnorm=I=-16:LRA=11:TP=-1.5" ` +
      `-c:a libmp3lame -b:a 192k "${outputMp3}"`
  );
  fs.unlinkSync(listFile);
}

// ---- Main pipeline ----

export interface NarrationResult {
  voiceoverPath: string;
  beatDurationsSec: number[];
  beatWavPaths: string[];
}

export async function generateNarration(
  inputPath: string,
  audioDir: string
): Promise<NarrationResult> {
  const input: WordloreInput = JSON.parse(fs.readFileSync(inputPath, 'utf-8'));
  const scripts = buildScripts(input);

  const voiceoverDir = path.join(audioDir, 'voiceover');
  fs.mkdirSync(voiceoverDir, { recursive: true });

  const beatWavPaths: string[] = [];
  for (const { beat, text } of scripts) {
    const wavPath = path.join(voiceoverDir, `beat-${beat}.wav`);
    const preview = text.length > 64 ? `${text.slice(0, 60)}...` : text;
    console.log(`  beat ${beat}: ${preview}`);
    await generateBeatAudio(text, wavPath);
    // Normalize per-beat WAV in-place. Composition.tsx mounts each WAV at
    // its visual start frame independently, so per-file LUFS is what the
    // viewer hears — not whatever the post-concat mix would have been.
    loudnormInPlace(wavPath);
    beatWavPaths.push(wavPath);
  }

  const beatDurationsSec = beatWavPaths.map(measureWavDuration);
  const voiceoverPath = path.join(audioDir, 'voiceover.mp3');
  concatenateWavsToMp3(beatWavPaths, voiceoverPath);

  const totalSec = beatDurationsSec.reduce((a, b) => a + b, 0);
  console.log(`  total VO: ${totalSec.toFixed(2)}s`);

  return { voiceoverPath, beatDurationsSec, beatWavPaths };
}

// ─── Ready narration (row 598) ───────────────────────────────────────────────

/**
 * Narration made on one machine and rendered on another. The voice needs the
 * OpenAI key; the render does not, so GitHub's runner is handed finished WAVs
 * and never sees a key. `narration.json` records the exact lines that were
 * spoken, so a script edited after its recording stops the render instead of
 * shipping captions that disagree with the voice.
 */
export const NARRATION_MANIFEST = 'narration.json';

export function saveReadyNarration(inputPath: string, audioDir: string, outDir: string): void {
  const input: WordloreInput = JSON.parse(fs.readFileSync(inputPath, 'utf-8'));
  const scripts = buildScripts(input);
  fs.mkdirSync(outDir, { recursive: true });
  for (const { beat } of scripts) {
    fs.copyFileSync(path.join(audioDir, 'voiceover', `beat-${beat}.wav`), path.join(outDir, `beat-${beat}.wav`));
  }
  fs.writeFileSync(
    path.join(outDir, NARRATION_MANIFEST),
    `${JSON.stringify({ word: input.word, settings: narrationSettings(), lines: scripts.map((s) => s.text) }, null, 2)}\n`,
  );
}

/** Throws unless readyDir holds a recording of exactly this script, in the channel's voice. */
export function assertReadyNarration(input: WordloreInput, readyDir: string): void {
  const manifestPath = path.join(readyDir, NARRATION_MANIFEST);
  if (!fs.existsSync(manifestPath)) throw new Error(`no ${NARRATION_MANIFEST} in ${readyDir}`);
  const made = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  const want = narrationSettings();
  for (const key of ['model', 'voice', 'speed', 'style', 'pitch'] as const) {
    const [was, now] = [JSON.stringify(made.settings?.[key]), JSON.stringify(want[key])];
    if (was !== now) throw new Error(`ready narration was made with ${key} ${was}, the channel uses ${now}`);
  }
  for (const { beat, text } of buildScripts(input)) {
    if (made.lines?.[beat - 1] !== text) throw new Error(`ready narration for beat ${beat} does not match the script; make it again`);
    const wav = path.join(readyDir, `beat-${beat}.wav`);
    if (!fs.existsSync(wav) || fs.statSync(wav).size < 1000) throw new Error(`ready narration has no beat-${beat}.wav`);
  }
}

/** Put ready narration where the composition reads it, and measure it. No OpenAI call. */
export function useReadyNarration(inputPath: string, readyDir: string, audioDir: string): NarrationResult {
  const input: WordloreInput = JSON.parse(fs.readFileSync(inputPath, 'utf-8'));
  assertReadyNarration(input, readyDir);
  const voiceoverDir = path.join(audioDir, 'voiceover');
  fs.mkdirSync(voiceoverDir, { recursive: true });
  const beatWavPaths = buildScripts(input).map(({ beat }) => {
    const to = path.join(voiceoverDir, `beat-${beat}.wav`);
    fs.copyFileSync(path.join(readyDir, `beat-${beat}.wav`), to);
    return to;
  });
  const voiceoverPath = path.join(audioDir, 'voiceover.mp3');
  concatenateWavsToMp3(beatWavPaths, voiceoverPath);
  return { voiceoverPath, beatWavPaths, beatDurationsSec: beatWavPaths.map(measureWavDuration) };
}

// ─── Trailer narration ───────────────────────────────────────────────────────

/**
 * Hardcoded narration lines for the channel trailer (remotion/Trailer.tsx).
 * One line per visual beat 1-7; Beat 8 is silent (audio fades). Exposed as
 * a constant so the trailer.tsx composition can stay in sync if either
 * side changes.
 */
export const TRAILER_NARRATION_LINES: readonly string[] =
  channel.trailer.narration.map((line) =>
    line
      .replace(/\{name\}/g, channel.name)
      .replace(/\{tagline\}/g, channel.tagline)
      .replace(/\{publishDays\}/g, channel.cadence.publishDays.join(', ')),
  );

export interface TrailerNarrationResult {
  voiceoverPath: string;
  beatWavPaths: string[];
  beatDurationsSec: number[];
}

/**
 * Generate the 7 trailer beat WAVs + a concatenated trailer-voiceover.mp3.
 * Uses the same channel.config.json narration settings as the main
 * narrator, so the trailer voice matches the regular videos. Output paths:
 *
 *   audioDir/trailer-voiceover/beat-{1..7}.wav     (per-beat, mounted by Trailer.tsx)
 *   audioDir/trailer-voiceover.mp3                  (concat artifact, debug/review)
 */
export async function generateTrailerNarration(
  audioDir: string,
): Promise<TrailerNarrationResult> {
  const voiceoverDir = path.join(audioDir, 'trailer-voiceover');
  fs.mkdirSync(voiceoverDir, { recursive: true });

  const beatWavPaths: string[] = [];
  for (let i = 0; i < TRAILER_NARRATION_LINES.length; i++) {
    const beat = i + 1;
    const text = TRAILER_NARRATION_LINES[i];
    const wavPath = path.join(voiceoverDir, `beat-${beat}.wav`);
    console.log(`  trailer beat ${beat}: ${text}`);
    await generateBeatAudio(text, wavPath);
    loudnormInPlace(wavPath);
    beatWavPaths.push(wavPath);
  }

  const beatDurationsSec = beatWavPaths.map(measureWavDuration);
  const voiceoverPath = path.join(audioDir, 'trailer-voiceover.mp3');
  concatenateWavsToMp3(beatWavPaths, voiceoverPath);

  const total = beatDurationsSec.reduce((a, b) => a + b, 0);
  console.log(`  total trailer VO: ${total.toFixed(2)}s`);
  return { voiceoverPath, beatWavPaths, beatDurationsSec };
}

// ---- CLI entry ----

if (require.main === module) {
  const inputPath = process.argv[2];
  const outDir = process.argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);
  if (!inputPath) {
    console.error('Usage: tsx scripts/generate-narration.ts <input.json> [--out=<dir>]');
    process.exit(1);
  }
  if (!process.env.OPENAI_API_KEY) {
    console.error('Error: OPENAI_API_KEY environment variable not set.');
    process.exit(1);
  }
  const audioDir = path.resolve(__dirname, '..', 'remotion', 'assets', 'audio');
  console.log(`Generating narration from ${inputPath}\n`);
  generateNarration(inputPath, audioDir)
    .then((result) => {
      console.log(`\n+ Narration complete`);
      console.log(`  voiceover.mp3 -> ${result.voiceoverPath}`);
      const durationsJson = path.join(audioDir, 'beat-durations.json');
      fs.writeFileSync(
        durationsJson,
        JSON.stringify(result.beatDurationsSec, null, 2)
      );
      console.log(`  beat durations -> ${durationsJson}`);
      if (outDir) {
        saveReadyNarration(inputPath, audioDir, outDir);
        console.log(`  ready narration -> ${outDir}`);
      }
    })
    .catch((err) => {
      console.error('Error during narration generation:', err);
      process.exit(1);
    });
}
