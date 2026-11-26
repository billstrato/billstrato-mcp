import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The docs as released with this version: data/ next to dist/. */
const DATA = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data");
const read = (name: string) => readFileSync(resolve(DATA, name), "utf8");

export interface Section {
  url: string;
  heading: string;
  text: string;
}

let sections: Section[] | undefined;
let atlas: Atlas | undefined;

export type Atlas = Record<string, unknown> & {
  events: { type: string; when: string; data: string | null; note: string | null }[];
  errors: { code: string; statuses: number[]; message: string; what_to_do: string | null }[];
  subscription_states: { state: string; access: boolean; meaning: string | null; app: string | null }[];
  providers: { id: string; name: string; limits: string[]; capabilities: Record<string, boolean> }[];
  edge_cases: { title: string; what: string; events?: string[] }[];
};

/** Splits llms-full.txt into page sections at every ## heading. */
export function loadSections(text = read("llms-full.txt")): Section[] {
  const out: Section[] = [];
  for (const page of text.split(/\n---\n/)) {
    const url = page.match(/<!-- (https:\/\/\S+) -->/)?.[1] ?? "https://billstrato.com/llms.txt";
    const parts = page.split(/\n(?=#{1,3} )/);
    for (const part of parts) {
      const heading = part.match(/^#{1,3} (.+)/)?.[1]?.trim() ?? "";
      const body = part.replace(/<!--[^>]*-->/g, "").trim();
      if (body.length < 20) continue;
      out.push({ url: heading ? `${url}#${heading.toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-").replace(/^-|-$/g, "")}` : url, heading, text: body });
    }
  }
  return out;
}

export function getAtlas(): Atlas {
  return (atlas ??= JSON.parse(read("atlas.json")) as Atlas);
}

export function getOpenApi(): Record<string, unknown> {
  return JSON.parse(read("openapi.json")) as Record<string, unknown>;
}

/** Plain term ranking: each query word counts up to three times, headings count five; long sections do not win by size. */
export function searchDocs(query: string, max = 5): Section[] {
  const all = (sections ??= loadSections());
  const words = query.toLowerCase().split(/[^a-z0-9_.äöüß/-]+/).filter((w) => w.length > 1);
  if (words.length === 0) return [];
  const scored = all.map((s) => {
    const h = s.heading.toLowerCase();
    const t = s.text.toLowerCase();
    let score = 0;
    let covered = 0;
    for (const w of words) {
      let n = 0;
      for (let i = t.indexOf(w); i >= 0 && n < 3; i = t.indexOf(w, i + w.length)) n++;
      if (h.includes(w)) score += 5;
      if (n || h.includes(w)) covered++;
      score += n;
    }
    return { s, score: (score * covered) / words.length / Math.log10(10 + s.text.length / 400) };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map(({ s }) => ({ ...s, text: excerpt(s.text, words) }));
}

/** At most 2400 characters, starting a little before the first match. */
function excerpt(text: string, words: string[]): string {
  if (text.length <= 2400) return text;
  const lower = text.toLowerCase();
  const first = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0), text.length);
  const start = first > 600 ? text.lastIndexOf("\n", first - 200) + 1 : 0;
  return (start > 0 ? "… " : "") + text.slice(start, start + 2400) + " …";
}
