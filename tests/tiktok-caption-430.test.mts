// Row 430: the TikTok caption opens on the hook, carries the search words and a follow line, no #fyp, five tags.
import { platformCaption } from "../src/lib/wordlore-content/index";
import { readFileSync } from "fs";
const ep = JSON.parse(readFileSync(new URL("../src/lib/wordlore-content/drafts/2027-01-04/deadline.json", import.meta.url), "utf-8"));
const cap = platformCaption(ep, "tiktok");
let fails = 0;
const check = (name: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) fails++; };
const lines = cap.split("\n");
check("first line is the hook", lines[0] === ep.hook);
check("search words present", cap.includes("The word origin of deadline"));
check("follow line names the next word", cap.includes("Next up: galaxy. Follow for a new word origin every Monday, Tuesday, Thursday and Friday."));
check("no #fyp", !/#fyp\b/.test(cap));
const tags: string[] = cap.match(/#\w+/g) ?? [];
check("five hashtags", tags.length === 5);
check("word tag present", tags.includes("#deadline"));
check("no dashes", !/[\u2013\u2014]/.test(cap));
check("youtube caption unchanged (still opens on the scene line)", platformCaption(ep, "youtube").startsWith(ep.modernAnchor));
console.log(cap);
if (fails) { console.log(`${fails} failed`); process.exit(1); }
