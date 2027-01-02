import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { channel } from "@/lib/channel";
import { dayNumber, formatDay, wordForDay } from "@/lib/word-of-the-day";
import { RefreshAtMidnight } from "./refresh-at-midnight";

const title = `Word of the Day - ${channel.name}`;
const description = "One everyday word a day, and the story of where it came from.";
const EARLIER_DAYS = 7;

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/word" },
  openGraph: { title, description, url: "/word", siteName: channel.name, type: "website", images: "/opengraph-image" },
  twitter: { card: "summary_large_image", title, description, images: "/opengraph-image" },
};

export const viewport: Viewport = { themeColor: channel.palette.background };

export default async function WordOfTheDay() {
  // Rendered per visit on purpose: a cached page would hand the first visitor after midnight yesterday's word.
  await connection();
  const today = dayNumber(new Date());
  const word = wordForDay(today);
  const earlier = Array.from({ length: EARLIER_DAYS }, (_, i) => today - 1 - i);

  return (
    <main className="flex-1 flex flex-col items-center px-5 py-10 sm:py-14 font-[family-name:var(--font-sans)]">
      <RefreshAtMidnight day={today} />

      <Link
        href="/"
        className="rounded font-[family-name:var(--font-serif-italic)] italic text-accent text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        style={{ letterSpacing: "0.4em" }}
        aria-label={`${channel.name} home`}
      >
        {channel.wordmark}
      </Link>

      <article className="w-full max-w-xl mt-10 sm:mt-14">
        <p className="text-surface/70 text-sm">
          Word of the day, {formatDay(today, { weekday: "long", month: "long", day: "numeric" })}
        </p>
        <h1
          className="mt-2 font-[family-name:var(--font-serif)] font-bold text-accent leading-tight"
          style={{ fontSize: "clamp(2.5rem, 13vw, 4.75rem)" }}
        >
          {word.word}
        </h1>
        <p className="mt-2 text-surface text-lg leading-relaxed">{word.meaning}</p>

        <h2 className="mt-10 text-surface/70 text-sm">From {word.language.replace(", ", " and ")}</h2>
        <ul className="mt-3 flex gap-3">
          {word.roots.map(({ root, sense }, i) => (
            <li
              key={root}
              className={`flex-1 min-w-0 rounded-xl px-4 py-5 text-background break-words ${i === 0 ? "bg-accent" : "bg-surface"}`}
            >
              <span className="block font-[family-name:var(--font-serif)] font-bold text-xl sm:text-2xl">{root}</span>
              <span className="block mt-1 text-sm sm:text-base">{sense}</span>
            </li>
          ))}
        </ul>

        <p
          className="mt-8 font-[family-name:var(--font-serif-italic)] italic text-surface leading-snug"
          style={{ fontSize: "clamp(1.4rem, 5vw, 1.75rem)" }}
        >
          {word.story}
        </p>
      </article>

      <section className="w-full max-w-xl mt-14" aria-labelledby="earlier">
        <h2 id="earlier" className="font-[family-name:var(--font-serif)] font-bold text-surface text-xl">
          The past week
        </h2>
        <div className="mt-3 border-t border-surface/15">
          {earlier.map((day) => {
            const past = wordForDay(day);
            return (
              <details key={day} className="group border-b border-surface/15">
                <summary className="flex items-center gap-4 min-h-12 cursor-pointer list-none rounded [&::-webkit-details-marker]:hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                  <span className="w-24 shrink-0 text-surface/70 text-sm">
                    {formatDay(day, { weekday: "short", month: "short", day: "numeric" })}
                  </span>
                  <span className="flex-1 text-surface font-semibold">{past.word}</span>
                  <svg
                    viewBox="0 0 24 24"
                    className="w-4 h-4 text-accent transition-transform group-open:rotate-180 motion-reduce:transition-none"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true"
                  >
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </summary>
                <div className="pb-4 text-surface/80 leading-relaxed">
                  <p>{past.meaning}</p>
                  <p className="mt-1 text-accent">
                    {past.language.replace(", ", " and ")}: {past.roots.map((r) => `${r.root} (${r.sense})`).join(" + ")}
                  </p>
                  <p className="mt-1">{past.story}</p>
                </div>
              </details>
            );
          })}
        </div>
      </section>

      <footer className="w-full max-w-xl mt-12 text-surface/70 text-sm leading-relaxed">
        <p>Add this page to your home screen for a new word every day.</p>
        {channel.socials.youtube && (
          <a
            href={channel.socials.youtube}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-5 inline-flex items-center min-h-12 rounded-full bg-accent px-6 text-background font-semibold transition hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            Watch the stories on YouTube
          </a>
        )}
        <p className="mt-10 text-surface/60 text-xs">
          &copy; {formatDay(today, { year: "numeric" })} {channel.name}. {channel.site.footerNote}
        </p>
      </footer>
    </main>
  );
}
