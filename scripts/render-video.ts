/**
 * render-video.ts — vendored into the wordlorehq repo from the local Wordlore skill.
 *
 * End-to-end orchestrator. Given a Wordlore episode JSON:
 *   1. Generates per-beat narration (calls generate-narration)
 *   2. Augments the input with `beatDurationsSec` and `hasAudio: true`
 *   3. Runs Remotion render with the augmented props
 *   4. Writes the YouTube Shorts metadata file alongside the MP4
 *
 * Usage:
 *   npx tsx scripts/render-video.ts <word>                 (look up draft by word)
 *   npx tsx scripts/render-video.ts <path/to/episode.json> (legacy: pass full path)
 *   npx tsx scripts/render-video.ts --trailer              (channel trailer)
 *   npx tsx scripts/render-video.ts <word> --narration=<dir>
 *       (use WAVs already made by generate-narration.ts --out=<dir>; needs no
 *       OPENAI_API_KEY. This is how .github/workflows/render-episodes.yml runs.)
 *
 * Word-lookup mode (cloud routine):
 *   The script reads src/lib/wordlore-content/state.json to find the
 *   currentWeek, then loads
 *   src/lib/wordlore-content/drafts/<currentWeek>/<word>.json.
 *
 * Output:
 *   <OUT_DIR>/episodes/<word>-<YYYY-MM-DD>.mp4
 *   <OUT_DIR>/episodes/<word>-<YYYY-MM-DD>-metadata.txt
 *
 * Where OUT_DIR is:
 *   - process.env.WORDLORE_OUT_DIR if set (matches local-skill convention —
 *     keeps renders out of the repo tree on Andrew's workstation)
 *   - otherwise <REPO_ROOT>/public, so the cloud routine's renders land
 *     directly at public/episodes/<word>-<date>.mp4 ready to commit.
 */

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { generateNarration, generateTrailerNarration, narrationSettings, useReadyNarration } from './generate-narration';
import type { WordloreInput } from '../remotion/Composition';
import type { TrailerInput } from '../remotion/Trailer';
import { coverTimestampMsFrom, beatBounds } from '../remotion/tokens/timing';
/* The real State type, not a local restatement of it. A narrow duplicate
   lived here and silently lacked `covers`; two definitions of one shape is
   how a checker ends up disagreeing with the thing it checks. Type-only, so
   nothing from the content lib is imported at runtime. */
import type { State as StateFile } from '../src/lib/wordlore-content';
import { applyEpisodeRecord } from '../src/lib/wordlore-content/record-render';
import { THUMBNAIL_FRAME } from '../remotion/Thumbnail';
import { applyPattern, channel, hashtags } from '../src/lib/channel';

/**
 * Tail-pad each measured TTS beat then clamp to the soft bounds in
 * remotion/tokens/timing.ts. Without this, a fast TTS narration produces beats
 * that end abruptly (Beat 6 payoff at 2.6s when the brief target is 12-16s)
 * and the whole video reads as rushed. The padding adds breathing room after
 * VO; the clamp enforces the brand's pacing floor.
 */
export const PER_BEAT_TAIL_PAD_SEC = 0.5;
export function applyBeatBounds(measured: number[]): number[] {
  const orderedBounds = [
    beatBounds.beat1Hook,
    beatBounds.beat2WordReveal,
    beatBounds.beat3ModernAnchor,
    beatBounds.beat4OriginSetup,
    beatBounds.beat5Journey,
    beatBounds.beat6Payoff,
    beatBounds.beat7Outro,
  ];
  return measured.map((sec, i) => {
    const { min, max } = orderedBounds[i];
    const padded = sec + PER_BEAT_TAIL_PAD_SEC;
    /* `max` is a pacing target, NOT a hard cut. The voiceover Sequences in
       Composition.tsx carry `from` but no `durationInFrames`, so each beat's
       audio plays its full natural length whatever the scene does. Clamping a
       scene BELOW its own narration therefore does not shorten the narration -
       it slides the remainder on top of the next beat, two voices at once.
       Measured on the whole of week 2026-11-16: every one of the four
       episodes overran beat 5, by 3.60s (sky), 4.82s (algebra), 5.16s
       (shibboleth) and 5.62s (hearse), and that tail landed on beat 6, the
       payoff - the single line the episode exists to deliver. Andrew heard it
       as the text cutting early while the voice ran on into the reveal.
       So: honour `min` as the pacing floor, honour `max` while the audio fits
       inside it, and never return a scene shorter than the audio it has to
       hold. A beat that outgrows its target makes the video longer, which is
       visible and fixable in the script; a beat that outgrows its scene makes
       the video wrong, and is audible only by watching the whole thing. */
    const targeted = Math.max(min, Math.min(max, padded));
    return Math.max(targeted, sec);
  });
}

const REPO_ROOT = path.resolve(__dirname, '..');
const REMOTION_DIR = path.join(REPO_ROOT, 'remotion');
const ASSETS_DIR = path.join(REMOTION_DIR, 'assets', 'audio');
const CONTENT_ROOT = path.join(REPO_ROOT, 'src', 'lib', 'wordlore-content');

// Output destinations. When WORDLORE_OUT_DIR env var is set, rendered videos
// land in dedicated subdirs (episodes/ and trailers/) underneath it — keeps
// rendered MP4 deliverables out of the repo tree on local renders.
// When the env var is unset, both write to public/episodes/ and
// public/trailers/ so the cloud routine's `git add public/episodes/...`
// step picks them up directly.
//
// Typical local setup: WORDLORE_OUT_DIR=E:\Wordlore  →  E:\Wordlore\episodes\*.mp4
//                                                  and  E:\Wordlore\trailers\*.mp4
// Cloud routine (env var unset): repo/public/episodes/*.mp4
const OUT_BASE = process.env.WORDLORE_OUT_DIR ?? path.join(REPO_ROOT, 'public');
const EPISODES_DIR = path.join(OUT_BASE, 'episodes');
const TRAILERS_DIR = path.join(OUT_BASE, 'trailers');


/**
 * Resolve an input argument to a path to the episode JSON.
 * - If the arg ends in `.json` and exists on disk, use it directly.
 * - Otherwise treat it as a bare word: look up state.json to find the current
 *   week, then read src/lib/wordlore-content/drafts/<week>/<word>.json.
 */
function resolveInputPath(arg: string): string {
  // Legacy: passed a JSON path directly
  if (arg.toLowerCase().endsWith('.json')) {
    const asAbs = path.isAbsolute(arg) ? arg : path.resolve(process.cwd(), arg);
    if (fs.existsSync(asAbs)) return asAbs;
    throw new Error(`Episode JSON not found at ${asAbs}`);
  }

  // Word-lookup mode
  const stateRaw = fs.readFileSync(path.join(CONTENT_ROOT, 'state.json'), 'utf-8');
  const state: StateFile = JSON.parse(stateRaw);
  const week = state.currentWeek;
  const wordLower = arg.toLowerCase();
  const wordPath = path.join(CONTENT_ROOT, 'drafts', week, `${wordLower}.json`);
  if (!fs.existsSync(wordPath)) {
    throw new Error(
      `Episode JSON not found at ${wordPath}\n` +
        `  state.json currentWeek = ${week}\n` +
        `  state.json weeks[${week}].words = ${JSON.stringify(
          state.weeks[week]?.words ?? [],
        )}`,
    );
  }
  return wordPath;
}

/**
 * The upload sheet that ships next to the MP4.
 *
 * Title, signature and tags come from channel.config.json so this file and the
 * admin publish page cannot drift apart - they used to, this one writing
 * 'Why "x" actually means "y"' against the locked 'X literally means "y"'.
 */
function buildMetadata(input: WordloreInput): string {
  const wordLower = input.word.toLowerCase();
  const revealLower = input.payoff.revelation.toLowerCase();
  return [
    `TITLE`,
    applyPattern(channel.captions.titlePattern, input.word, input.payoff.revelation),
    ``,
    `DESCRIPTION`,
    `${input.hook} The word ${wordLower} ${input.payoff.connector} ${revealLower}. ${channel.captions.signature}`,
    ``,
    `TAGS`,
    hashtags('youtube', input.word, input.origin.language),
    ``,
    `END SCREEN`,
    input.outro?.nextWord
      ? `Tomorrow: ${input.outro.nextWord}`
      : `Drop a word in the comments.`,
  ].join('\n');
}

/** Smallest plausible episode MP4. A real 70-75s 1080x1920 render is 10-25 MB;
 *  anything under a megabyte means Remotion or the loudnorm pass produced a
 *  stub, and flagging that `done` is the one outcome worse than a failed
 *  render - the dashboard then reports work that does not exist. */
const MIN_PLAUSIBLE_MP4_BYTES = 1_000_000;

/**
 * Record in state.json that this episode rendered, and where its word card sits.
 *
 * Three facts, one write, after the MP4 and thumbnail both exist:
 *   - `renders[word] = "done"`, the dashboard's and the scheduler's claim that
 *     this episode is publishable
 *   - `renderDate`, which is what `episodeVideoFile` builds the filename from
 *   - `covers[word]`, the per-episode TikTok cover timestamp
 *
 * This used to be a hand-edit. routine-prompt.md step 6 asked the routine's
 * agent to open state.json and mark each word `done` after confirming the MP4.
 * On 2026-10-03 that step was skipped: all four episodes rendered, uploaded and
 * committed, `renders` stayed `{}`, and Monday's publish run would have refused
 * the week with "Not every episode is rendered" - the second consecutive missed
 * week. The script already had this file open to write `covers`, which may well
 * be what made the hand-edit look redundant. So it writes all of it now.
 *
 * Failure is logged and swallowed, as the cover write always was: losing the
 * MP4 over a bookkeeping error would be a bad trade. But a swallowed failure
 * here costs a week rather than one cover, so it prints ACTION REQUIRED and
 * the write is read back and confirmed rather than assumed.
 */
function recordEpisodeRendered(
  contentKey: string,
  coverMs: number,
  renderDate: string,
  mp4Path: string,
): void {
  const statePath = path.join(CONTENT_ROOT, 'state.json');

  // Evidence first. `done` is a claim about a file, so check the file.
  let bytes: number;
  try {
    bytes = fs.statSync(mp4Path).size;
  } catch {
    console.warn(`  !! ACTION REQUIRED: ${mp4Path} is not on disk - not marking ${contentKey} done`);
    return;
  }
  if (bytes < MIN_PLAUSIBLE_MP4_BYTES) {
    console.warn(
      `  !! ACTION REQUIRED: ${mp4Path} is only ${(bytes / 1024).toFixed(0)} KB ` +
        `- too small to be a real episode, not marking ${contentKey} done`,
    );
    return;
  }

  try {
    const state: StateFile = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    const { week, warnings } = applyEpisodeRecord(state, { contentKey, coverMs, renderDate });
    for (const w of warnings) console.warn(`  ! ${w}`);
    if (!week) {
      console.warn(`  !! ACTION REQUIRED: no week in state.json holds ${contentKey} - not recorded`);
      return;
    }
    fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

    // Read back, because a silent no-op here is what cost the 10-05 week.
    const after: StateFile = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    const saved = after.weeks?.[week];
    if (saved?.renders?.[contentKey] === 'done' && saved?.covers?.[contentKey] === coverMs) {
      console.log(
        `  state:    ${week} ${contentKey} done, renderDate ${renderDate}, ` +
          `cover ${(coverMs / 1000).toFixed(2)}s`,
      );
    } else {
      console.warn(`  !! ACTION REQUIRED: state.json did not keep ${contentKey} - mark it by hand`);
    }
  } catch (e) {
    console.warn(`  !! ACTION REQUIRED: could not record ${contentKey}: ${(e as Error).message}`);
  }
}

/** The music beds on disk. An episode's musicVariant must name one of them. */
export const MUSIC_VARIANTS = ['dark', 'light'] as const;
/** Row 427: a missing bed used to be skipped quietly. From week 2026-11-30 nineteen episodes asked for "warm", which
 *  does not exist, and shipped with no music. A bed that is not on disk now stops the render, before any TTS spend. */
export function assertMusicBed(variant: string, assetsDir: string): void {
  const file = path.join(assetsDir, `music-bed-${variant}.mp3`);
  if (!(MUSIC_VARIANTS as readonly string[]).includes(variant) || !fs.existsSync(file)) {
    throw new Error(`musicVariant "${variant}" has no music bed (expected one of: ${MUSIC_VARIANTS.join(', ')}). Fix the episode JSON; refusing to render it silent.`);
  }
}

async function renderVideo(inputArg: string, readyNarrationDir?: string): Promise<void> {
  const inputPath = resolveInputPath(inputArg);
  const input: WordloreInput = JSON.parse(fs.readFileSync(inputPath, 'utf-8'));
  const wordSlug = input.word.toLowerCase().replace(/\s+/g, '-');
  const date = new Date().toISOString().slice(0, 10);
  const musicVariant = input.musicVariant ?? 'dark';
  assertMusicBed(musicVariant, ASSETS_DIR);

  console.log(`\n=== Rendering Wordlore: ${input.word} ===\n`);
  console.log(`  input:  ${inputPath}`);
  console.log(`  output: ${EPISODES_DIR}`);

  // 1. Narration
  const nar = narrationSettings();
  console.log(`\n[1/4] ${readyNarrationDir ? `Using ready narration from ${readyNarrationDir}` : 'Generating narration'} (model ${nar.model}, voice ${nar.voice}, speed ${nar.speed})`);
  const { beatDurationsSec: rawDurations } = readyNarrationDir
    ? useReadyNarration(inputPath, readyNarrationDir, ASSETS_DIR)
    : await generateNarration(inputPath, ASSETS_DIR);
  const beatDurationsSec = applyBeatBounds(rawDurations);
  const fmt = (a: number[]) => a.map((x) => x.toFixed(2)).join(', ');
  console.log(`  raw TTS:  [${fmt(rawDurations)}] = ${rawDurations.reduce((a, b) => a + b, 0).toFixed(1)}s`);
  console.log(`  bounded:  [${fmt(beatDurationsSec)}] = ${beatDurationsSec.reduce((a, b) => a + b, 0).toFixed(1)}s`);

  /* Record where THIS episode's word card sits, for the platforms that pick a
   * cover by timestamp. Written here because this is the only place the
   * measured durations exist - they come from the TTS audio and are gone once
   * the render finishes. A channel constant cannot do this job: see
   * coverTimestampMsFrom for the proof that no fixed value is correct for
   * every episode. */
  const coverMs = coverTimestampMsFrom(beatDurationsSec);
  console.log(`  cover:    ${(coverMs / 1000).toFixed(2)}s (midpoint of the word card)`);

  // 2. Probe disk for the other audio assets. The Composition will only
  //    mount Audio components for files this orchestrator confirmed exist —
  //    avoiding 404 render crashes on missing media.
  console.log('\n[2/4] Checking audio asset availability');
  const audioAssets = {
    voiceover: fs.existsSync(path.join(ASSETS_DIR, 'voiceover.mp3')),
    musicBed: fs.existsSync(path.join(ASSETS_DIR, `music-bed-${musicVariant}.mp3`)),
    soundLogo: fs.existsSync(path.join(ASSETS_DIR, 'sound-logo.wav')),
    chime: fs.existsSync(path.join(ASSETS_DIR, 'sfx', 'chime.wav')),
  };
  for (const [name, present] of Object.entries(audioAssets)) {
    console.log(`  ${present ? '+' : '.'} ${name}${present ? '' : ' (missing - will skip)'}`);
  }

  // 3. Prepare augmented props for Remotion
  console.log('\n[3/4] Preparing render props');
  const renderProps: WordloreInput = {
    ...input,
    beatDurationsSec,
    hasAudio: true,
    audioAssets,
  };
  fs.mkdirSync(EPISODES_DIR, { recursive: true });
  const propsPath = path.join(EPISODES_DIR, `${wordSlug}-render-props.json`);
  fs.writeFileSync(propsPath, JSON.stringify(renderProps, null, 2));

  // 4. Remotion render
  // Note: --public-dir is set explicitly so the Composition's staticFile()
  // calls resolve to remotion/assets/ regardless of where remotion.config.ts
  // gets loaded from. Without this, Remotion can latch onto a sibling
  // public/ directory (e.g. the Next.js public/episodes/) and try to serve
  // staticFile('audio/voiceover/beat-1.wav') from there.
  // --ignore-certificate-errors is needed in the cloud routine: outbound
  // HTTPS (e.g. the Google Fonts requests @remotion/google-fonts makes)
  // goes through an agent proxy that MITMs TLS with its own CA, which the
  // headless Chromium Remotion downloads doesn't trust out of the box.
  console.log('\n[4/4] Rendering video with Remotion');
  const outputMp4 = path.join(EPISODES_DIR, `${wordSlug}-${date}.mp4`);
  const publicDir = path.join(REMOTION_DIR, 'assets');
  execSync(
    `npx remotion render index.ts WordloreVideo "${outputMp4}" --props="${propsPath}" --public-dir="${publicDir}" --ignore-certificate-errors`,
    { stdio: 'inherit', cwd: REMOTION_DIR }
  );

  // 4b. Final loudnorm pass on the muxed MP4 — push the full mix to
  // -14 LUFS for social platforms (TikTok/IG/YouTube Shorts target). The
  // per-beat VO normalization in generate-narration.ts gets the dialog to
  // -16 LUFS; this pass lifts the whole composition (VO + music + SFX) to
  // social-platform levels without re-balancing the internal mix coefs.
  console.log('\n[4b] Final loudnorm pass to -14 LUFS for social');
  const tmpNormalized = outputMp4 + '.norm.mp4';
  execSync(
    `ffmpeg -y -hide_banner -loglevel error -i "${outputMp4}" ` +
      `-af "loudnorm=I=-14:TP=-1.5:LRA=11" ` +
      `-c:v copy -c:a aac -b:a 192k "${tmpNormalized}"`
  );
  fs.renameSync(tmpNormalized, outputMp4);

  // 4c. Episode thumbnail — the still every platform shows before playback.
  //
  // Not a frame grab. The video now opens on the same word card (OpeningCover in
  // Composition.tsx) for platforms that take no cover image, but the encoded
  // video frame is softer than a still. Beat durations also vary per episode with narration length, so
  // there is no fixed timestamp where the word is reliably up.
  //
  // WordloreThumbnail renders Beat 2 held at rest instead: the word in gold
  // with its definition, which is the frame that used to be picked by hand.
  console.log('\n[4c] Rendering episode thumbnail');
  const outputThumb = path.join(EPISODES_DIR, `${wordSlug}-${date}.jpg`);
  const thumbPropsPath = path.join(EPISODES_DIR, `${wordSlug}-thumb-props.json`);
  fs.writeFileSync(
    thumbPropsPath,
    JSON.stringify(
      {
        word: renderProps.word,
        pronunciation: renderProps.pronunciation,
        partOfSpeech: renderProps.partOfSpeech,
        definition: renderProps.definition,
      },
      null,
      2,
    ),
  );
  execSync(
    `npx remotion still index.ts WordloreThumbnail "${outputThumb}" --props="${thumbPropsPath}" --frame=${THUMBNAIL_FRAME} --public-dir="${publicDir}" --ignore-certificate-errors`,
    { stdio: 'inherit', cwd: REMOTION_DIR }
  );

  // 5. Metadata
  const metadataPath = path.join(EPISODES_DIR, `${wordSlug}-${date}-metadata.txt`);
  fs.writeFileSync(metadataPath, buildMetadata(input));

  /* 6. Bookkeeping, last, because `done` is a claim about the MP4 above and
   *    this is the first point at which that file exists. Keyed by the CONTENT
   *    key (lowercased word), not wordSlug: wordSlug hyphenates whitespace for
   *    filenames, while state.weeks[].words and the draft filenames do not.
   *    They are identical for one-word episodes and would have diverged
   *    silently on the first two-word one. */
  recordEpisodeRendered(input.word.toLowerCase(), coverMs, date, outputMp4);

  console.log(`\n+ Render complete`);
  console.log(`  Video:    ${outputMp4}`);
  console.log(`  Metadata: ${metadataPath}`);
}

// ─── Trailer pipeline ────────────────────────────────────────────────────────

/**
 * Render the channel trailer (remotion/Trailer.tsx).
 *
 *   1. Generate per-line TTS narration → assets/audio/trailer-voiceover/beat-{1..7}.wav
 *      + concatenated trailer-voiceover.mp3 (debug artifact; Trailer.tsx mounts
 *      the per-beat WAVs directly so visual cadence stays locked even if any
 *      one line runs short).
 *   2. Probe disk for music bed + sound logo (reuses the regular video assets;
 *      no new assets needed for the trailer).
 *   3. Render WordloreTrailer composition.
 *   4. Final -14 LUFS loudnorm pass (same as the main pipeline).
 */
async function renderTrailer(): Promise<void> {
  const date = new Date().toISOString().slice(0, 10);
  console.log(`\n=== Rendering Wordlore Channel Trailer ===\n`);

  // 1. Narration
  const nar = narrationSettings();
  console.log(`[1/4] Generating trailer narration (model ${nar.model}, voice ${nar.voice}, speed ${nar.speed})`);
  await generateTrailerNarration(ASSETS_DIR);

  // 2. Audio asset probe — trailer reuses music-bed-dark.mp3 + sound-logo.wav
  console.log('\n[2/4] Checking audio asset availability');
  const trailerVoiceoverDir = path.join(ASSETS_DIR, 'trailer-voiceover');
  const audioAssets = {
    // All 7 per-beat WAVs must exist for voiceover to register as available.
    voiceover: [1, 2, 3, 4, 5, 6, 7].every((n) =>
      fs.existsSync(path.join(trailerVoiceoverDir, `beat-${n}.wav`)),
    ),
    musicBed: fs.existsSync(path.join(ASSETS_DIR, 'music-bed-dark.mp3')),
    soundLogo: fs.existsSync(path.join(ASSETS_DIR, 'sound-logo.wav')),
  };
  for (const [name, present] of Object.entries(audioAssets)) {
    console.log(`  ${present ? '+' : '.'} ${name}${present ? '' : ' (missing - will skip)'}`);
  }

  // 3. Prepare props + render
  console.log('\n[3/4] Preparing render props');
  const renderProps: TrailerInput = { hasAudio: true, audioAssets };
  fs.mkdirSync(TRAILERS_DIR, { recursive: true });
  const propsPath = path.join(TRAILERS_DIR, `trailer-render-props.json`);
  fs.writeFileSync(propsPath, JSON.stringify(renderProps, null, 2));

  console.log('\n[4/4] Rendering trailer with Remotion');
  const outputMp4 = path.join(TRAILERS_DIR, `trailer-${date}.mp4`);
  const publicDir = path.join(REMOTION_DIR, 'assets');
  execSync(
    `npx remotion render index.ts WordloreTrailer "${outputMp4}" --props="${propsPath}" --public-dir="${publicDir}" --ignore-certificate-errors`,
    { stdio: 'inherit', cwd: REMOTION_DIR },
  );

  // 4b. Final loudnorm pass — same -14 LUFS target as the main pipeline so
  // the trailer matches the channel videos on social platforms.
  console.log('\n[4b] Final loudnorm pass to -14 LUFS for social');
  const tmpNormalized = outputMp4 + '.norm.mp4';
  execSync(
    `ffmpeg -y -hide_banner -loglevel error -i "${outputMp4}" ` +
      `-af "loudnorm=I=-14:TP=-1.5:LRA=11" ` +
      `-c:v copy -c:a aac -b:a 192k "${tmpNormalized}"`,
  );
  fs.renameSync(tmpNormalized, outputMp4);

  console.log(`\n+ Trailer render complete`);
  console.log(`  Video: ${outputMp4}`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const trailerMode = args.includes('--trailer');
  const readyNarrationDir = args.find((a) => a.startsWith('--narration='))?.slice('--narration='.length);

  if (!process.env.OPENAI_API_KEY && !(readyNarrationDir && !trailerMode)) {
    console.error('Error: OPENAI_API_KEY environment variable not set.');
    process.exit(1);
  }

  if (trailerMode) {
    renderTrailer().catch((err) => {
      console.error('Error during trailer render:', err);
      process.exit(1);
    });
  } else {
    const inputArg = args.find((a) => !a.startsWith('--'));
    if (!inputArg) {
      console.error('Usage:');
      console.error('  tsx scripts/render-video.ts <word>            (look up draft by word)');
      console.error('  tsx scripts/render-video.ts <input.json>      (legacy: pass JSON path)');
      console.error('  tsx scripts/render-video.ts --trailer         (channel trailer)');
      process.exit(1);
    }
    renderVideo(inputArg, readyNarrationDir).catch((err) => {
      console.error('Error during render:', err);
      process.exit(1);
    });
  }
}
