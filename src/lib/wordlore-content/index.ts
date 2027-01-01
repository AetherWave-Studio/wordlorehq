import { promises as fs } from "fs";
import path from "path";
import {
  applyPattern,
  channel,
  hashtags,
  type CaptionPlatform,
} from "../channel";

export type { CaptionPlatform };

export type Episode = {
  word: string;
  pronunciation: string;
  partOfSpeech: string;
  definition: string;
  hook: string;
  modernAnchor: string;
  origin: {
    language: string;
    era: string;
    originalWord: string;
    originalMeaning: string;
  };
  journey: string[];
  payoff: {
    setupWord: string;
    connector: string;
    revelation: string;
  };
  outro: {
    type: "tease";
    nextWord: string;
  };
  musicVariant: "dark" | "warm";
};

export type WeekStatus =
  | "drafting"
  | "review"
  | "rendering"
  | "ready"
  | "publishing"
  | "published";

/**
 * "missing" is not written by the pipeline. It is derived at read time when a
 * word is recorded `done` but its MP4 is not on disk - see `readState`.
 */
export type RenderStatus =
  | "queued"
  | "rendering"
  | "done"
  | "failed"
  | "missing";

export type WeekState = {
  status: WeekStatus;
  renderDate: string | null;
  words: string[];
  renders: Record<string, RenderStatus>;
  /**
   * Per-episode cover timestamp in ms, written by the render from the measured
   * beat durations. TikTok picks its cover by timestamp rather than accepting
   * an image, and the word card's window moves with narration length, so this
   * cannot be a channel constant - see coverTimestampMsFrom in
   * remotion/tokens/timing.ts for why no fixed value works.
   *
   * Absent for episodes rendered before this was recorded; those fall back to
   * channel.media.coverTimestampMs.
   */
  covers?: Record<string, number>;
  publishes: Record<string, Record<string, string | null>>;
};

export type State = {
  currentWeek: string;
  weeks: Record<string, WeekState>;
};

export type PipelineWord = {
  word: string;
  tier: 1 | 2 | 3 | 4;
  language: string;
  payoff: string;
};

export type UsedWord = {
  word: string;
  week: string;
  drafted: string;
};

export type Pipeline = {
  available: PipelineWord[];
  used: UsedWord[];
};

/**
 * The episode files held by the channel's media host.
 *
 * Written by `scripts/sync-media.mjs` after an import, and committed - it is
 * the deployment's only evidence that a remotely hosted episode exists.
 */
export type MediaManifest = {
  baseUrl: string;
  updated: string;
  files: string[];
};

const CONTENT_ROOT = path.join(process.cwd(), "src", "lib", "wordlore-content");
const EPISODE_DIR = path.join(process.cwd(), "public", "episodes");

/** The MP4 filename a rendered episode is expected to have. */
export function episodeVideoFile(
  word: string,
  renderDate: string | null,
): string | null {
  return renderDate ? `${word.toLowerCase()}-${renderDate}.mp4` : null;
}

/**
 * The thumbnail filename for a rendered episode.
 *
 * Rendered alongside the MP4 and uploaded with it, because the platforms that
 * accept a cover image (YouTube, Instagram) need it at a public URL.
 */
export function episodeThumbFile(
  word: string,
  renderDate: string | null,
): string | null {
  return renderDate ? `${word.toLowerCase()}-${renderDate}.jpg` : null;
}

/**
 * Every episode file this channel has, wherever it is kept.
 *
 * Two sources, unioned. `public/episodes/` is the local one - a freshly
 * rendered episode lands there and is real before it has been uploaded
 * anywhere. `media-manifest.json` is the remote one: episodes now live in
 * object storage rather than in this repo, so the manifest is what travels
 * with the deployment in their place. A few kilobytes of filenames instead of
 * a hundred and eighty megabytes of video.
 */
async function knownEpisodeFiles(): Promise<Set<string> | null> {
  const files = new Set<string>();
  let sawEvidence = false;

  try {
    for (const f of await fs.readdir(EPISODE_DIR)) files.add(f);
    sawEvidence = true;
  } catch {
    // No local directory. Normal once renders live in object storage.
  }

  try {
    const raw = await fs.readFile(path.join(CONTENT_ROOT, "media-manifest.json"), "utf-8");
    for (const f of (JSON.parse(raw) as MediaManifest).files) files.add(f);
    sawEvidence = true;
  } catch {
    // No manifest. Normal for a channel still serving out of public/.
  }

  return sawEvidence ? files : null;
}

/**
 * Reconcile recorded render status against the episodes that actually exist.
 *
 * Weeks 2026-06-22, 06-29 and 07-06 were all committed with every word flagged
 * `done` and no MP4 in the commit, so the dashboard reported twelve finished
 * episodes that do not exist. Recorded status is a claim; the file is the
 * evidence. Where the two disagree the file wins.
 *
 * If neither the episode directory nor the manifest can be read we have no
 * evidence either way, so the recorded status is left untouched rather than
 * replaced with a different lie. That is the case this guards: a deployment
 * that can see neither would otherwise report the whole archive as missing.
 */
async function reconcileRenders(state: State): Promise<State> {
  const known = await knownEpisodeFiles();
  if (!known) return state;

  for (const week of Object.values(state.weeks)) {
    for (const [word, status] of Object.entries(week.renders)) {
      if (status !== "done") continue;
      const file = episodeVideoFile(word, week.renderDate);
      if (!file || !known.has(file)) week.renders[word] = "missing";
    }
  }
  return state;
}

export async function readState(): Promise<State> {
  const raw = await fs.readFile(path.join(CONTENT_ROOT, "state.json"), "utf-8");
  return reconcileRenders(JSON.parse(raw) as State);
}

export async function readPipeline(): Promise<Pipeline> {
  const raw = await fs.readFile(
    path.join(CONTENT_ROOT, "word-pipeline.json"),
    "utf-8",
  );
  return JSON.parse(raw) as Pipeline;
}

export async function readDraft(week: string, word: string): Promise<Episode> {
  const raw = await fs.readFile(
    path.join(CONTENT_ROOT, "drafts", week, `${word.toLowerCase()}.json`),
    "utf-8",
  );
  return JSON.parse(raw) as Episode;
}

export async function readWeekDrafts(week: string): Promise<Episode[]> {
  const state = await readState();
  const weekState = state.weeks[week];
  if (!weekState) return [];
  return Promise.all(weekState.words.map((w) => readDraft(week, w)));
}

export function platformCaption(
  episode: Episode,
  platform: CaptionPlatform,
): string {
  const tags = hashtags(platform, episode.word, episode.origin.language);
  const hookLine = episode.modernAnchor;

  switch (platform) {
    case "youtube":
    case "facebook":
      return `${hookLine}\n\n${channel.captions.signature}\n\n${tags}`;
    case "tiktok":
      return tiktokCaption(episode, tags);
    case "instagram":
      return `${hookLine} ${episode.journey[0]}\n\n${tags}`;
    case "x": {
      const handle = channel.socials.x ?? channel.socials.youtube ?? channel.site.url;
      const link = handle.replace(/^https?:\/\/(www\.)?/, "");
      return `${episodeTitle(episode)}\n\n${hookLine}\n\n${link}`;
    }
  }
}

/**
 * Row 430 (growth plan moves 3 and 4, approved by fable-coo 12-20): TikTok viewers leave at about 6 s and the
 * scene line held the twist back. The caption now opens on the episode's hook (the line that sounds wrong),
 * then the words people search ("word origin of ..."), then a follow line naming the next word.
 * #fyp is dropped and the tags kept to five (channel.config.json).
 */
export function tiktokCaption(episode: Episode, tags: string): string {
  const hook = (episode.hook || "").trim() || episode.modernAnchor;
  const word = episode.word.toLowerCase();
  const search = `The word origin of ${word}, and what it literally meant.`;
  const next = episode.outro?.nextWord?.trim();
  const every = `Follow for a new word origin every ${publishDaysText()}.`;
  const follow = next ? `Next up: ${next.toLowerCase()}. ${every}` : every;
  return `${hook}\n${search}\n\n${follow}\n\n${tags}`;
}

function publishDaysText(): string {
  const d = channel.cadence.publishDays;
  return d.length > 1 ? `${d.slice(0, -1).join(", ")} and ${d[d.length - 1]}` : d.join("");
}

export function pinnedComment(episode: Episode, bonusFact: string): string {
  return `Bonus: ${bonusFact} // Next word: ${episode.outro.nextWord}`;
}

export function episodeTitle(episode: Episode): string {
  return applyPattern(
    channel.captions.titlePattern,
    episode.word,
    episode.payoff.revelation,
  );
}

// ---------------------------------------------------------------------------
// Week labels.
//
// A week key is the Monday of the week the batch is meant to publish in. That
// is a CALENDAR fact, and it is not the same as `state.currentWeek`, which only
// means "the most recent batch produced". They drifted three weeks apart in
// September 2026 and the dashboard badged a three-week-old batch as "current",
// which is how a stale queue passes for this week's work.
//
// Everything below derives from the calendar so the two can never be confused
// again.
// ---------------------------------------------------------------------------

/** The Monday of the week containing `d`, as a YYYY-MM-DD key. */
export function mondayOf(d: Date = new Date()): string {
  const utc = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  // getUTCDay: 0 = Sunday. Shift so Monday is the start of the week.
  const shift = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - shift);
  return utc.toISOString().slice(0, 10);
}

/** Whole weeks from week key `a` to week key `b`. Negative means `b` is older. */
export function weeksBetween(a: string, b: string): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Math.round(ms / (7 * 24 * 60 * 60 * 1000));
}

/** "September 7, 2026" from a week key. */
export function formatWeekDate(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/** "Week of September 7, 2026" from a week key. */
export function formatWeek(key: string): string {
  return `Week of ${formatWeekDate(key)}`;
}

/** Where a week key sits relative to the current calendar week. */
export function weekPhase(key: string, today: Date = new Date()): string {
  const delta = weeksBetween(mondayOf(today), key);
  if (delta === 0) return "this week";
  if (delta === 1) return "next week";
  if (delta === -1) return "last week";
  return delta < 0 ? `${-delta} weeks ago` : `in ${delta} weeks`;
}

/** How many of a week's words have an MP4 on disk. */
export function renderedCount(week: WeekState): number {
  return week.words.filter((w) => week.renders[w] === "done").length;
}
