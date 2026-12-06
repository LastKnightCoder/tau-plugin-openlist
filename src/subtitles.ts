import type { VideoCaptions, VideoCaptionSegment } from "@tau/plugins";

const SUBTITLE_EXTS = new Set(["vtt", "srt"]);
const LANGUAGE_SUFFIX =
  /^(zh(?:[-_](?:cn|tw|hk|hans|hant))?|chs|cht|sc|tc|cn|en|eng|ja|jpn|ko|kor|fr|fra|de|deu|es|spa|ru|rus|pt|por|it|ita|ar|ara)(?=$|[._&+-])/;

export function stripExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

export function extLower(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
}

export function isSubtitleFileName(fileName: string): boolean {
  return SUBTITLE_EXTS.has(extLower(fileName));
}

/** 匹配同目录同名（含语言后缀如 .zh.vtt / .en.srt）的外挂字幕，优先中文字幕与 WebVTT。 */
export function pickMatchingSubtitle(
  videoFileName: string,
  siblingFileNames: readonly string[]
): { name: string; language?: string } | null {
  const stem = stripExtension(videoFileName).toLowerCase();
  if (!stem) return null;

  const matches: Array<{ name: string; language?: string; score: number }> = [];
  for (const candidate of siblingFileNames) {
    const ext = extLower(candidate);
    if (!SUBTITLE_EXTS.has(ext)) continue;
    const base = stripExtension(candidate);
    const lowerBase = base.toLowerCase();
    if (
      lowerBase !== stem &&
      ![".", "_", "-"].some(separator => lowerBase.startsWith(`${stem}${separator}`))
    ) {
      continue;
    }
    const suffix = lowerBase.slice(stem.length).replace(/^[._-]+/, "");
    const languages: string[] = [];
    let remaining = suffix;
    while (remaining) {
      const language = remaining.match(LANGUAGE_SUFFIX)?.[1];
      if (language) languages.push(language.replace("_", "-"));
      else if (!/^(?:forced|sdh|cc)(?=$|[._&+-])/.test(remaining)) break;
      const token = language || remaining.match(/^[a-z]+/)?.[0] || "";
      remaining = remaining.slice(token.length).replace(/^[._&+-]+/, "");
    }
    if (remaining) continue;
    const language = languages.find(value => /^(zh|chs|cht|sc|tc|cn)/.test(value)) ?? languages[0];
    let score = ext === "vtt" ? 2 : 1;
    if (!suffix) score += 20;
    else if (language && /^(zh-tw|zh-hk|zh-hant|cht|tc)$/.test(language)) score += 25;
    else if (language && /^(zh|chs|sc|cn)/.test(language)) score += 30;
    else if (language && /^(en|eng)$/.test(language)) score += 10;

    matches.push({ name: candidate, ...(language ? { language } : {}), score });
  }

  matches.sort((a, b) => b.score - a.score);
  return matches[0] ? { name: matches[0].name, language: matches[0].language } : null;
}

function parseTimestampMs(raw: string): number | null {
  const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(raw.trim());
  if (!match) return null;
  const value =
    ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 +
    Number(match[4]);
  return Number.isSafeInteger(value) ? value : null;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, "")
    .replace(/\{\\[^}]+\}/g, "")
    .replace(/\s+\n/g, "\n")
    .trim();
}

/** 解析标准 SRT 或 WebVTT 字幕正文为 VideoCaptions。 */
export function parseSrtOrVtt(content: string, language?: string): VideoCaptions | null {
  const normalized = content
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!normalized) return null;

  const blocks = normalized.split(/\n{2,}/);
  const segments: VideoCaptionSegment[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map(line => line.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(lines[0])) continue;

    const timingIndex = lines.findIndex(line => line.includes("-->"));
    if (timingIndex < 0) continue;

    const timingLine = lines[timingIndex];
    const [startPart, endWithSettings] = timingLine.split("-->");
    if (!startPart || !endWithSettings) continue;
    const endToken = endWithSettings.trim().split(/\s+/)[0];
    const start = parseTimestampMs(startPart);
    const end = parseTimestampMs(endToken);
    if (start === null || end === null || end <= start) continue;

    const text = cleanCueText(lines.slice(timingIndex + 1).join("\n"));
    if (!text) continue;
    segments.push({ start, end, text });
  }

  if (!segments.length) return null;
  segments.sort((a, b) => a.start - b.start);
  return { ...(language ? { language } : {}), segments };
}
