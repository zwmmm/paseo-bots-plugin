import type { MeetingNotes, MeetingRecap } from "../shared/meetings";
import type { meetingOutputCopy } from "./strings";

function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
}

const symbols = {
  topic: "M4 4h16v16H4zM8 9h8M8 14h5",
  time: "M21 12A9 9 0 1 1 12 3a9 9 0 0 1 9 9M12 7v5l3 2",
  check: "M10 4q2-3 4 0l8 15q1 2-2 2H4q-3 0-2-2Z M12 9v4m0 4h.01",
  list: "M9 5h12M9 12h12M9 19h12M3 5l1 1 2-3M3 12l1 1 2-3M3 19l1 1 2-3",
};

function icon(name: keyof typeof symbols) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"
    stroke-linejoin="round" fill="none"><path d="${symbols[name]}"/></svg>`;
}

function cube(x: number, y: number, left: string, right: string, top: string) {
  return `<g transform="translate(${x} ${y})"><path fill="${left}" d="M0 0l23 12v24L0 24z"/>
    <path fill="${right}" d="M23 12 46 0v24L23 36z"/><path fill="${top}" d="M0 0l23-12L46 0 23 12z"/>
    <path d="m10-5 23 12v9" stroke="white" stroke-width="4" opacity=".58" fill="none"/>
    <path d="M5 16l9 5" stroke="white" opacity=".7" stroke-width="3"/></g>`;
}

const illustration = `<svg class="art" viewBox="0 0 190 125" aria-hidden="true">
  <path fill="#7496ec" opacity=".16" d="M5 79 92 35l92 44-87 46z"/>
  <path fill="none" stroke="#8da7fc" stroke-width="1.2" stroke-dasharray="4 4" d="M9 68 91 26l89 43-85 45Z"/>
  ${cube(70, 36, "#569cf9", "#4564da", "#a3d8ff")}${cube(42, 51, "#5298f7", "#4564da", "#a3d8ff")}
  ${cube(98, 51, "#9a7cf4", "#7051da", "#d4baff")}${cube(70, 66, "#27b6ae", "#198d96", "#8ce8db")}
  ${cube(70, 23, "#508fff", "#384ac6", "#97caff")}
  <g transform="translate(132 20) rotate(10)"><rect width="42" height="52" rx="7" fill="#fff" stroke="#b3c9fa"/>
  <path stroke="#5d82db" stroke-width="3" d="M9 13h24M9 22h16M9 31h20"/><circle cx="36" cy="45" r="13" fill="#0cb097"/>
  <path d="m30 45 4 4 8-9" fill="none" stroke="white" stroke-width="3"/></g></svg>`;

type Copy = Pick<ReturnType<typeof meetingOutputCopy>, "topics" | "distribution" | "verify" | "actions">;
type Colors = { foreground: string; foregroundMuted: string; border: string };

function styles(fontSize: number, colors: Colors, dark: boolean) {
  const tones = dark ? [
    ["#a4c7ff", "#1b2c43", "#639bff"], ["#ccb8ff", "#302742", "#aa87f1"],
    ["#76e2c8", "#143731", "#38bca5"], ["#ffc475", "#392b20", "#f6a649"],
  ] : [
    ["#2459bd", "#edf4ff", "#3974e7"], ["#6b43ba", "#f4efff", "#8966d9"],
    ["#067569", "#e5f8f3", "#10a38d"], ["#97510c", "#fff3df", "#e38b2f"],
  ];
  return `<style>
*{box-sizing:border-box}
body{margin:0;background:transparent;color:${colors.foreground};font:${fontSize}px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
${tones.map(([tone, tint, ink], i) => `.t${i}{--tone:${tone};--tint:${tint};--ink:${ink}}`).join("")}
h1,h2,h3,p,ul{margin:0;padding:0}
h1,h2,h3,b{font-weight:600}
h1{font-size:1.65em;line-height:1.35;margin:6px 0}
h2,h3,.count{display:flex;gap:8px;align-items:center}
h2{font-size:1.2em;margin:20px 0 10px}
h2 svg,.count{color:${tones[0][0]}}
h3{font-size:1.07em;line-height:1.5;flex-wrap:wrap;gap:4px 8px}
h3 span{flex:1 1 8em;min-width:0}
svg{width:1.15em;height:1.15em;flex:none}
time,.count{font-size:.91em;font-weight:500;font-variant-numeric:tabular-nums}
time{white-space:nowrap;color:${colors.foregroundMuted}}
.hero,.topic,.flag{padding:14px;border-radius:9px;background:var(--tint)}
.hero{display:flex;align-items:center;gap:12px;padding:16px;background:linear-gradient(110deg,${tones[0][1]} 46%,${tones[1][1]})}
.hero>div{flex:1;min-width:0}.art{width:min(27%,180px);height:auto}
.band,.ticks{display:flex;gap:2px;justify-content:space-between}
.band span{height:15px;background:var(--ink);border-radius:3px}
.ticks{margin-top:4px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}
.grid:first-child{margin-top:0}
.topic:only-child{grid-column:1/-1}
.topic p{margin-top:6px}
h3,h3 time,.topic b,.flag b,.flag svg,.hero time,.topic time,.flag time{color:var(--tone)}
p time{margin-left:8px}
.flag{display:flex;gap:9px;margin-top:12px}.flag svg{margin-top:3px}
li{display:grid;grid-template-columns:minmax(6em,18%) 1fr auto;gap:10px;align-items:baseline;border-top:1px solid ${colors.border};padding:10px 0}
li:last-child{padding-bottom:0}
@media(max-width:550px){
.hero,.topic,.flag{padding:12px}h1{font-size:1.4em}
.hero{position:relative;display:block}.art{position:absolute;top:4px;right:8px;width:62px}
.count{min-height:36px;padding-right:62px;flex-wrap:wrap}
.grid{grid-template-columns:minmax(0,1fr);gap:10px}
li{grid-template-columns:1fr auto;gap:4px}li span{grid-row:2;grid-column:1/-1}
}
</style>`;
}

function chapterBounds(topics: MeetingNotes["topics"], data: MeetingRecap) {
  const { topicStarts, elapsedMs, times } = data;
  if (!topicStarts || !times || topicStarts.length !== topics.length || topics.length < 2 ||
      data.gap || data.originalMissing || data.pauses.length || (data.availableFrom ?? 1) > 1) return;

  const bounds = [...topicStarts, elapsedMs];
  let index = 0;
  for (const [i, topic] of topics.entries()) {
    const start = bounds[i], end = bounds[i + 1];
    if (start >= end || !topic.items.some(item => !item.kind)) return;
    for (let j = 0; j < topic.items.length; j++) {
      const time = times[index++];
      if (time === undefined || time < start || time > end || (time === end && end !== elapsedMs)) return;
    }
  }
  return bounds;
}

export function meetingDocument(notes: MeetingNotes, data: MeetingRecap, fontSize: number, colors: Colors, copy: Copy, dark: boolean) {
  const { overview, topics } = notes;
  const { elapsedMs, times } = data;
  const stamp = (ms?: number) => ms === undefined ? "" : `<time>${clock(ms)}</time>`;
  const hero = overview ? `<div class="hero t0"><div>
    <div class="count">${icon("topic")}${copy.topics} · ${topics.length}</div>
    <h1>${escapeText(overview.headline)}</h1><p>${escapeText(overview.summary)}${stamp(data.overviewMs)}</p>
    </div>${illustration}</div>` : "";

  const bounds = chapterBounds(topics, data);
  const format = (ms: number) => elapsedMs < 3600000 ? clock(ms).slice(3) : clock(ms);
  const range = (i: number) => bounds ? `${format(bounds[i])}–${format(bounds[i + 1])}` : "";
  const band = bounds ? `<h2>${icon("time")}${copy.distribution}</h2><div class="band">${topics.map((topic, i) =>
    `<span class="t${i % 4}" style="flex:${bounds[i + 1] - bounds[i]}" title="${escapeText(topic.heading)} · ${range(i)}"></span>`).join("")}</div>
    <div class="ticks"><time>${format(bounds[0])}</time><time>${format(elapsedMs)}</time></div>` : "";

  const actions: string[] = [], checks: string[] = [];
  let index = 0;
  const cards = topics.map((topic, i) => {
    const paragraphs: string[] = [];
    for (const item of topic.items) {
      const label = escapeText(item.label), text = escapeText(item.text), time = stamp(times?.[index++]);
      if (item.kind === "action") actions.push(`<li><b>${label}</b><span>${text}</span>${time}</li>`);
      else if (item.kind === "verify") checks.push(`<aside class="flag t3">${icon("check")}<p><b>${copy.verify} · ${label}</b> ${text}${time}</p></aside>`);
      else paragraphs.push(`<p><b>${label}</b> ${text}${time}</p>`);
    }
    if (!paragraphs.length) return "";
    return `<section class="topic t${i % 4}"><h3>${icon("topic")}<span>${escapeText(topic.heading)}</span>${bounds ? `<time>${range(i)}</time>` : ""}</h3>
      ${paragraphs.join("")}</section>`;
  }).join("");
  return `${styles(fontSize, colors, dark)}<main>${hero}${band}${cards ? `<div class="grid">${cards}</div>` : ""}${checks.join("")}
    ${actions.length ? `<h2>${icon("list")}${copy.actions}</h2><ul>${actions.join("")}</ul>` : ""}</main>`;
}
