import { transcriptForOutput } from "./minutes-text.ts";
import { createTranscript, type TranscriptRow } from "./meeting-transcript.ts";
import { randomUUID } from "node:crypto";
import { clearInterval, setInterval, clearTimeout, setTimeout } from "node:timers";
import { hostname } from "node:os";
import { defaultMinutesLanguage, type MinutesLanguage } from "../shared/minutes-language.ts";
import { createSerialQueue } from "./serial-queue.ts";
import { meetingIssue, type MeetingAction, type MeetingNotes, type MeetingRecap, type MeetingSnapshot } from "../shared/meetings.ts";

export type MeetingOwner = { agentId: string; botId: string; name: string; turnId?: string };
export type TranscriptLine = { line: number; text: string; offsetMs: number; original?: string; native?: string };
type Processed = {
  lines: { text: string; offsetMs: number }[];
  named?: boolean;
  setTitle?(title: string): Promise<boolean>;
};
export type MeetingSegment = {
  model?: string;
  processed?(signal: AbortSignal): Promise<Processed | undefined>;
  device?: string;
  read(): Promise<TranscriptLine[]>;
  incomplete?(): boolean;
  originalMissing?(): boolean;
  originalConfirmed?(): boolean;
  remoteMissing?(): boolean;
  readFinal?(): Promise<TranscriptLine[]>;
  stop(retry?: boolean): Promise<boolean>;
  stopped?(): Promise<boolean>;
};
export type MeetingDriver = {
  simulated: boolean;
  model?(): Promise<string | undefined>;
  check?(environment: MeetingSnapshot["environment"], language: MinutesLanguage): Promise<unknown>;
  start(environment: MeetingSnapshot["environment"], id: string, language: MinutesLanguage, title?: string): Promise<MeetingSegment>;
};
export class UnconfirmedStop extends Error {
  readonly segment: MeetingSegment;
  constructor(segment: MeetingSegment) {
    super("stop");
    this.segment = segment;
  }
}

type DraftOptions = Pick<MeetingSnapshot, "environment" | "mode" | "title">;
type Run = {
  controller: AbortController;
  autoTitle?: boolean;
  parts: { segment: number; start: number; end: number; result: Promise<Processed | undefined> }[];
  finalLog?: ReturnType<typeof createTranscript>;
  confirmedSeq: number;
  offeredSeq: number;
  originalSeq?: number;
  originalRead: number;
  rejectedSegments: Set<number>;
  times: number[];
  skillReady?: boolean;
  lastRead?: number;
  request?: string;
  expired?: boolean;
  turnId?: string;
  reading?: boolean;
  wake?: () => void;
  expiry?: NodeJS.Timeout;
  owner: MeetingOwner;
  view: MeetingSnapshot;
  expires: number;
  connection?: string;
  segment?: MeetingSegment;
  segmentNumber: number;
  segmentStart: number;
  started?: number;
  pausedAt?: number;
  ended?: number;
  stopDeadline?: number;
  stopFor?: "pause" | "end" | "restart" | "revoke";
  cursor: number;
  log: ReturnType<typeof createTranscript>;
  pauses: MeetingRecap["pauses"];
  revoked: boolean;
};


function clean(text: string) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "");
}

export function createMeetings(driver: MeetingDriver, options: { pollMs?: number; waitMs?: number; tailMs?: number } = {}) {
  const queue = createSerialQueue();
  const runs = new Map<string, Run>();
  // A cancelled read must not free the rest of a batched turn for a different meeting.
  const claimedTurns = new Set<string>();
  let active: Run | undefined;
  let interval: NodeJS.Timeout | undefined;
  let disposed = false;
  const waitMs = options.waitMs ?? 25_000;
  const tailMs = options.tailMs ?? 5 * 60_000;

  async function closeLogs(run: Run) {
    run.controller.abort();
    run.parts = [];
    await Promise.all([run.log.close(), run.finalLog?.close()]);
  }

  function owned(owner: MeetingOwner, id: string) {
    const run = runs.get(id);
    return run?.owner.agentId === owner.agentId && run.owner.botId === owner.botId ? run : undefined;
  }

  function visible(run: Run): MeetingSnapshot {
    if (run.lastRead !== undefined && !run.reading && Date.now() - run.lastRead > 75_000 &&
        (run.view.listener === "starting" || run.view.listener === "listening")) void finish(run, "interrupted");
    return { ...run.view, transcriptAvailable: !!run.finalLog && !run.expired && !run.revoked, device: run.view.state === "active" ? run.segment?.device : undefined,
      resuming: run.view.state === "checking" && run.pausedAt !== undefined,
      availableFrom: run.log.failed ? run.log.availableFrom : undefined,
      canReconnect: !run.revoked && !run.expired && !run.reading && run.view.listener === "interrupted" &&
        (run.view.state === "active" || run.view.state === "paused" || (run.view.state === "done" && !!run.view.recap?.hasText)),
      elapsedMs: run.started === undefined ? 0 : (run.ended ?? run.pausedAt ?? Date.now()) - run.started };
  }

  function transition(run: Run, state: MeetingSnapshot["state"], issue?: MeetingSnapshot["issue"]) {
    run.view = { ...run.view, state, issue, version: run.view.version + 1 };
    run.wake?.();
  }

  function propose(owner: MeetingOwner, selection: DraftOptions = { environment: "online", mode: "listen" }, connection?: string, language: MinutesLanguage = defaultMinutesLanguage) {
    for (const [id, run] of runs) {
      if (run !== active && (run.expires < Date.now() || runs.size >= 200)) {
        clearTimeout(run.expiry);
        run.wake?.();
        void closeLogs(run);
        runs.delete(id);
      }
    }
    if (active && owned(owner, active.view.id) === active) return visible(active);
    const existing = [...runs.values()].find((run) => !run.revoked && run.owner.agentId === owner.agentId &&
      run.owner.botId === owner.botId && (run === active || run.view.state === "draft"));
    if (existing) return visible(existing);
    const id = randomUUID();
    const view: MeetingSnapshot = { id, ...selection, host: driver.simulated ? "Minutes demo" : hostname(), name: owner.name, version: 0, state: "draft",
      simulated: driver.simulated, language: { ...language }, recovered: false, stopRetries: 0, gap: false, elapsedMs: 0 };
    const run: Run = { owner, view, controller: new AbortController(), parts: [], expires: Date.now() + 10 * 60_000, connection, segmentNumber: 0, segmentStart: 0,
      cursor: 0, log: createTranscript(), confirmedSeq: 0, offeredSeq: 0, originalRead: 0, rejectedSegments: new Set(), times: [], pauses: [], revoked: false };
    runs.set(id, run);
    return visible(run);
  }

  function status(owner: MeetingOwner, id: string) {
    const run = owned(owner, id);
    return run && (run === active || (!run.revoked && run.expires >= Date.now())) ? visible(run) : undefined;
  }

  function launch(owner: MeetingOwner, id: string, reconnect = false, revision?: string) {
    const run = owned(owner, id);
    if (!run || disposed || run.revoked || run.view.published || (reconnect ? run.connection !== revision || !visible(run).canReconnect :
        run !== active || run.view.state !== "active" || run.view.listener)) return;
    if (reconnect) run.view.version++;
    run.request = randomUUID();
    run.turnId = undefined;
    run.view.listener = "starting";
    run.lastRead = Date.now();
    if (run.offeredSeq !== run.confirmedSeq) {
      run.offeredSeq = run.confirmedSeq;
      run.originalSeq = undefined;
    }
    // A replacement turn needs the full evidence pass even if the previous turn had started it.
    if (run.originalSeq !== undefined) {
      run.originalSeq = 0;
      run.originalRead = 0;
      run.times = [];
      run.skillReady = false;
    }
    return { messageId: run.request };
  }

  function pending(agentId: string) {
    return [...runs.values()].filter(run => run.owner.agentId === agentId && run.request && !run.turnId);
  }

  function bindTurn(agentId: string, turnId: string, messageId: string) {
    for (const run of pending(agentId)) {
      if (run.request !== messageId || visible(run).listener !== "starting") continue;
      const key = JSON.stringify([agentId, turnId]);
      if (claimedTurns.has(key)) {
        void finish(run, "interrupted");
        return;
      }
      claimedTurns.add(key);
      run.turnId = turnId;
      return;
    }
  }

  async function finish(run: Run, status: "interrupted" | "finished") {
    run.view.listener = status;
    run.request = undefined;
    if (status === "interrupted") {
      run.turnId = undefined;
      run.times = [];
      run.skillReady = false;
    }
    run.wake?.();
    if (run.revoked || run.expired || (status === "finished" && !run.originalRead)) {
      clearTimeout(run.expiry);
      await closeLogs(run);
    }
  }

  function resetTailExpiry(run: Run) {
    clearTimeout(run.expiry);
    run.expiry = setTimeout(() => {
      run.expired = true;
      if (run.view.published) void closeLogs(run);
      else void finish(run, "interrupted");
    }, tailMs) as unknown as NodeJS.Timeout;
    run.expiry.unref();
  }

  function turnEnded(agentId: string, turnId: string | null) {
    if (!turnId) return;
    claimedTurns.delete(JSON.stringify([agentId, turnId]));
    for (const run of runs.values()) {
      if (run.owner.agentId === agentId && run.turnId === turnId && !run.view.published &&
          !(run.view.listener === "finished" && !run.originalRead)) void finish(run, "interrupted");
    }
  }

  function launchFailed(owner: MeetingOwner, id: string, request?: string) {
    const run = owned(owner, id);
    if (run && !run.view.published && (request ? run.request === request : run.turnId === owner.turnId)) void finish(run, "interrupted");
  }

  async function listen(owner: MeetingOwner, id: string | undefined, afterSeq: number | undefined, connection: string,
    signal: AbortSignal, verify: () => Promise<boolean>, phase?: "live" | "original") {
    if (id === undefined && afterSeq === undefined && phase === undefined && owner.turnId) {
      const start = [...runs.values()].find(run => run.owner.agentId === owner.agentId &&
        run.owner.botId === owner.botId && run.turnId === owner.turnId && run.view.listener === "starting");
      if (!start) return;
      id = start.view.id;
      phase = start.originalSeq === undefined ? "live" : "original";
      afterSeq = start.originalSeq ?? start.confirmedSeq;
    }
    if (id === undefined || afterSeq === undefined) return;
    phase ??= "live";
    const run = owned(owner, id);
    if (!run || run.reading || !run.view.listener || run.connection !== connection ||
        visible(run).listener === "interrupted" ||
        !run.turnId || run.turnId !== owner.turnId || (phase === "original"
          ? run.view.state !== "done" || afterSeq !== run.originalSeq
          : run.originalSeq !== undefined || afterSeq !== run.offeredSeq)) return;
    const valid = () => run.turnId === owner.turnId && !disposed && !run.revoked && !signal.aborted && runs.get(id) === run &&
      (run.view.listener === "starting" || run.view.listener === "listening") &&
      (run === active || (run.view.state === "done" && run.expires > Date.now()));
    if (!valid()) {
      if (signal.aborted) await finish(run, "interrupted");
      return;
    }
    // The next valid cursor acknowledges the live page, including the switch to original:0.
    run.confirmedSeq = run.offeredSeq;
    run.reading = true;
    run.view.listener = "listening";
    try {
      if (run.log.count === afterSeq && run.view.state !== "done") {
        await new Promise<void>(resolve => {
          const wake = () => {
            clearTimeout(timeout);
            signal.removeEventListener("abort", wake);
            run.wake = undefined;
            resolve();
          };
          const timeout = setTimeout(wake, waitMs);
          run.wake = wake;
          signal.addEventListener("abort", wake, { once: true });
        });
      }
      const log = phase === "original" ? run.finalLog ?? run.log : run.log;
      const rows = valid() ? await log.page(afterSeq, 50, undefined, phase === "original") : [];
      if (!valid() || !await verify() || !valid()) {
        await finish(run, "interrupted");
        return;
      }
      const { state, mode, name, language, gaps, recap } = run.view;
      const availableFrom = log.failed ? log.availableFrom : undefined;
      const common = { meetingId: id, title: run.view.title, state, mode, name, output: language.output, phase, availableFrom,
        gaps, pauses: recap?.pauses, elapsedMs: recap?.elapsedMs };
      if (state === "done") resetTailExpiry(run);
      const nextSeq = rows.at(-1)?.seq ?? afterSeq;
      const hasMore = log.count > nextSeq;
      if (phase === "live") {
        const reread = state === "done" && !hasMore;
        run.offeredSeq = nextSeq;
        if (reread) run.originalSeq = 0;
        const lines = rows.map(({ seq, segment, line, elapsedMs, text }) => ({ seq, segment, line, elapsedMs, text }));
        return { ...common, lines, nextSeq: reread ? 0 : nextSeq, hasMore, final: false,
          nextPhase: reread ? "original" : "live" };
      }
      const lines = rows.flatMap(({ seq, segment, elapsedMs, native }) =>
        native && !run.rejectedSegments.has(segment) ? [{ seq, segment, elapsedMs, ...JSON.parse(native) }] : []);
      for (const row of lines) run.times[row.seq] = row.elapsedMs;
      run.originalRead += lines.length;
      run.originalSeq = nextSeq;
      if (lines.length !== rows.length || log.failed) run.view.originalMissing = true;
      const final = !hasMore || log.failed;
      const complete = final && run.originalRead > 0 && run.originalRead === log.count && !run.view.originalMissing && !run.view.gap;
      if (final) {
        if (run.view.recap) {
          run.view.recap.hasText = run.originalRead > 0;
          if (!complete && log.count > 0) run.view.recap.originalMissing = true;
        }
        await finish(run, "finished");
      }
      return { ...common, lines, nextSeq, hasMore: !final, nextPhase: "original", final,
        source: run.finalLog ? "Minutes transcript" : "Minutes JSONL", rejectedSegments: [...run.rejectedSegments], originalRead: run.originalRead, originalComplete: complete };
    } catch (error) {
      await finish(run, "interrupted");
      throw error;
    } finally {
      run.lastRead = Date.now();
      run.reading = false;
    }
  }

  function skillLoaded(owner: MeetingOwner, id: string) {
    const run = owned(owner, id);
    if (!run || run.revoked || run.view.listener !== "finished" || run.turnId !== owner.turnId) return false;
    resetTailExpiry(run);
    run.skillReady = true;
    return true;
  }

  function preview(owner: MeetingOwner, id: string, revision: string, notes: MeetingNotes) {
    const run = owned(owner, id);
    if (!run || run.revoked || disposed || run.connection !== revision || run.turnId !== owner.turnId ||
        !run.skillReady || run.view.listener !== "finished" || !run.view.recap || !run.originalRead || run.expires <= Date.now()) return;
    if (run.view.published) return { published: true } as const;
    const times = notes.topics.flatMap(topic => topic.items.map(item => run.times[item.seq]));
    const overviewMs = notes.overview && run.times[notes.overview.seq];
    const starts = notes.topics.flatMap(topic => topic.startSeq === undefined ? [] : [run.times[topic.startSeq]]);
    if (times.some(time => time === undefined) || starts.some(time => time === undefined) ||
        (notes.overview && overviewMs === undefined)) return;
    const data = { ...run.view.recap,
      ...(overviewMs !== undefined && { overviewMs }),
      ...(starts.length === notes.topics.length && { topicStarts: starts }),
      notes: run.autoTitle || !run.view.title ? notes : { ...notes, title: run.view.title }, times };
    return { data, async syncTitle() {
      if (!run.autoTitle) return;
      for (const part of run.parts) {
        const result = await part.result;
        if (result?.setTitle && !await result.setTitle(notes.title).catch(() => false)) data.titleSyncFailed = true;
      }
    }, commit() {
      clearTimeout(run.expiry);
      run.view.published = true;
      if (run.finalLog) {
        run.parts = [];
        void run.log.close();
        resetTailExpiry(run);
      } else void closeLogs(run);
      run.times = [];
    } };
  }

  function missing(run: Run, range: { from: number; to: number } | null = null) {
    run.view.gap = true;
    const gaps = run.view.gaps ?? [];
    if (!range && gaps.includes(null)) return;
    run.view.gaps = gaps.length < 32 ? [...gaps, range] : [...gaps.slice(0, 31), null];
  }

  async function ingest(run: Run, lines: TranscriptLine[]) {
    if (run.revoked) return;
    const batch: TranscriptRow[] = [];
    for (const item of lines) {
      if (item.line <= run.cursor) continue;
      if (item.line !== run.cursor + 1) {
        const from = (batch.at(-1) ?? run.log.last)?.elapsedMs;
        const to = run.segmentStart - (run.started ?? run.segmentStart) + item.offsetMs;
        missing(run, run.cursor && from !== undefined && to >= from ? { from, to } : null);
      }
      run.cursor = item.line;
      const text = clean(item.text);
      if (!text.trim()) continue;
      batch.push({ seq: run.log.count + batch.length + 1, segment: run.segmentNumber, line: item.line,
        elapsedMs: run.segmentStart - (run.started ?? run.segmentStart) + item.offsetMs, text,
        native: item.native });
      if (!item.native) run.view.originalMissing = true;
    }
    if (!batch.length) return;
    await run.log.append(batch);
    run.wake?.();
  }

  async function read(run: Run) {
    const segment = run.segment!;
    await ingest(run, await segment.read());
    run.view.remoteMissing = segment.remoteMissing?.();
    if (segment.originalMissing?.()) run.view.originalMissing = true;
    if (segment.incomplete?.()) missing(run);
  }

  async function stop(run: Run, goal: NonNullable<Run["stopFor"]>, retry = false) {
    run.stopFor = goal;
    transition(run, "stopping");
    run.stopDeadline = Date.now() + 30_000;
    if (run.segment && !await run.segment.stop(retry).catch(() => false)) {
      if (retry) run.view.stopRetries++;
      if (!run.segment.stopped || run.revoked) transition(run, "stopFailed", "stop");
      return;
    }
    await finishStop(run, goal);
  }

  async function finishStop(run: Run, goal: NonNullable<Run["stopFor"]>) {
    if (run.segment) {
      if (goal === "pause" || goal === "end") {
        if (run.segment.readFinal) {
          try {
            await ingest(run, await run.segment.readFinal());
            if (run.segment.incomplete?.()) missing(run);
            if (run.segment.originalMissing?.()) run.view.originalMissing = true;
          } catch {
            missing(run);
          }
        } else {
          missing(run);
        }
        if (run.segment.originalConfirmed && !run.segment.originalConfirmed()) {
          run.rejectedSegments.add(run.segmentNumber);
          run.view.originalMissing = true;
        }
      }
      if (run.segment.processed && (goal === "pause" || goal === "end") && !run.revoked) {
        run.parts.push({ segment: run.segmentNumber, start: run.segmentStart - run.started!, end: run.log.count,
          result: run.segment.processed(run.controller.signal).catch(() => undefined) });
      }
      run.segment = undefined;
    }
    const now = Date.now();
    if (goal === "pause") {
      run.pausedAt = now;
      transition(run, "paused");
      return;
    }
    if (goal === "restart") {
      active = undefined;
      transition(run, "draft", "binding");
      return;
    }
    if (goal === "end") {
      if (run.pausedAt !== undefined) run.pauses.push({ from: run.pausedAt - run.started!, to: now - run.started! });
      run.view.recap = { originalMissing: run.view.originalMissing, hasText: run.log.count > 0, availableFrom: run.log.failed ? run.log.availableFrom : undefined, meetingId: run.view.id, output: run.view.language.output,
        elapsedMs: now - (run.started ?? now), pauses: [...run.pauses], gap: run.view.gap, gaps: run.view.gaps };
    }
    run.ended = now;
    run.expires = now + 24 * 60 * 60_000;
    if (goal === "end" && run.parts.length && !run.revoked) {
      transition(run, "processing");
      void prepareTranscript(run);
      return;
    }
    active = undefined;
    transition(run, goal === "end" ? "done" : "cancelled");
    if (goal === "end" && !run.revoked && run.view.listener) {
      resetTailExpiry(run);
    } else await closeLogs(run);
    if (run.revoked) runs.delete(run.view.id);
  }

  async function prepareTranscript(run: Run) {
    const log = createTranscript();
    const recap = run.view.recap!;
    let cursor = 0;
    let incomplete = false;
    try {
      for (const part of run.parts) {
        const result = await part.result;
        if (run.revoked) return;
        if (result?.named !== true) recap.titleSyncFailed = true;
        if (result?.lines.length) {
          run.rejectedSegments.delete(part.segment);
          const base = log.count;
          await log.append(result.lines.map(({ text, offsetMs }, index) => ({
            seq: base + index + 1, segment: part.segment, line: index + 1, elapsedMs: part.start + offsetMs,
            text: transcriptForOutput(clean(text), run.view.language.output),
            native: JSON.stringify({ line: index + 1, offset_ms: offsetMs, text }),
          })));
        } else {
          recap.fallback = true;
          while (cursor < part.end) {
            const rows = await run.log.page(cursor, Math.min(100, part.end - cursor), undefined, true);
            if (!rows.length) { incomplete = true; break; }
            const base = log.count;
            if (rows.some(row => !row.native || run.rejectedSegments.has(row.segment))) incomplete = true;
            await log.append(rows.map((row, i) => ({ ...row, seq: base + i + 1 })));
            cursor = rows.at(-1)!.seq;
          }
        }
        cursor = part.end;
      }
      if (log.failed || run.revoked) return;
      run.finalLog = log;
      recap.hasText = log.count > 0;
      recap.originalMissing = run.view.originalMissing = incomplete;
    } catch {
      recap.fallback = true;
    } finally {
      if (!run.finalLog) {
        recap.fallback = true;
        await log.close();
      }
      if (!run.revoked) {
        if (active === run) active = undefined;
        transition(run, "done");
        resetTailExpiry(run);
      }
    }
  }

  function ensurePoll() {
    if (interval) return;
    interval = setInterval(() => { void poll().catch(() => undefined); }, options.pollMs ?? 1000) as unknown as NodeJS.Timeout;
    interval.unref();
  }

  async function start(run: Run, fallback: "draft" | "paused", verify?: () => Promise<boolean>) {
    active = run;
    transition(run, "checking");
    try {
      if (disposed || run.revoked || (verify && !await verify())) throw new Error("disconnected");
      run.segment = await driver.start(run.view.environment, run.view.id, run.view.language, run.view.title);
      run.view.model = run.segment.model;
      if (run.revoked || disposed) {
        await stop(run, "revoke");
        return;
      }
      const now = Date.now();
      run.started ??= now;
      if (run.pausedAt !== undefined) {
        run.pauses.push({ from: run.pausedAt - run.started!, to: now - run.started! });
        run.pausedAt = undefined;
      }
      run.view.remoteMissing = run.segment.remoteMissing?.();
      run.view.stopRetries = 0;
      run.segmentNumber++;
      run.segmentStart = now;
      run.cursor = 0;
      transition(run, "active");
      ensurePoll();
    } catch (error) {
      if (error instanceof UnconfirmedStop) {
        run.segment = error.segment;
        ensurePoll();
        run.stopFor = run.revoked ? "revoke" : fallback === "draft" ? "restart" : "pause";
        transition(run, "stopFailed", "stop");
      } else {
        const issue = meetingIssue.safeParse(error instanceof Error ? error.message : null);
        transition(run, fallback, issue.success ? issue.data : "binding");
        if (fallback === "draft") active = undefined;
      }
    }
  }

  let reading = false;
  async function poll() {
    if (reading || !active || !["active", "stopping", "stopFailed"].includes(active.view.state)) return;
    reading = true;
    try {
      await queue(async () => {
        const run = active;
        if (!run) return;
        if ((run.view.state === "stopping" || run.view.state === "stopFailed") && run.stopFor) {
          if (run.segment?.stopped) {
            if (await run.segment.stopped().catch(() => false)) await finishStop(run, run.stopFor);
            else if (run.view.state === "stopping" && Date.now() >= run.stopDeadline!) transition(run, "stopFailed", "stop");
          } else if (run.revoked) await stop(run, "revoke");
          return;
        }
        if (run.revoked || run.view.state !== "active") return;
        try {
          await read(run);
        } catch (error) {
          missing(run);
          if (error instanceof Error && error.message === "source") {
            await stop(run, "pause");
            if (!run.segment) run.view.issue = "source";
          } else {
            transition(run, "interrupted", "interrupted");
          }
        }
      });
    } finally {
      reading = false;
    }
  }

  function act(owner: MeetingOwner, id: string, control: MeetingAction, connection?: string,
    verify?: () => Promise<boolean>) {
    return queue(async () => {
      const run = owned(owner, id);
      if (disposed || !run || (run.revoked && control.action !== "retryStop") || (run !== active && run.expires < Date.now())) return;
      const { state, version } = run.view;
      if (version !== control.version) return visible(run);
      switch (control.action) {
        case "start":
          if (state !== "draft") break;
          const date = new Date();
          const stamp = date.toLocaleDateString("sv-SE") + " " + date.toTimeString().slice(0, 5);
          const online = control.environment === "online";
          run.autoTitle = !control.title && (!!control.defaultTitle || !run.view.title);
          const label = control.language?.recognition === "zh" ? (online ? "线上会议" : "线下会议") : (online ? "Online meeting" : "In-person meeting");
          run.view = { ...run.view, title: control.title ?? control.defaultTitle ?? run.view.title ?? stamp + " " + label, environment: control.environment, mode: control.mode,
            language: control.language ? { ...control.language } : run.view.language };
          if (!connection && verify) { transition(run, "draft", "disconnected"); break; }
          if (active) { transition(run, "draft", "busy"); break; }
          if (run.connection && run.connection !== connection) {
            run.connection = connection;
            transition(run, "draft", "stale");
            break;
          }
          run.connection = connection;
          await start(run, "draft", verify);
          break;
        case "language":
          if (state === "draft") {
            run.view.language = { ...control.language };
            transition(run, "draft", run.view.issue);
          }
          break;
        case "reset":
          if (state === "cancelled" && ![...runs.values()].some(other => other !== run && owned(owner, other.view.id) && (other === active || other.view.state === "draft"))) transition(run, "draft");
          break;
        case "cancel":
          if (state === "draft") transition(run, "cancelled");
          break;
        case "mode":
          if (state === "active" || state === "paused" || state === "interrupted") {
            run.view.mode = control.mode;
            transition(run, state, run.view.issue);
          }
          break;
        case "pause":
          if (state === "active" || state === "interrupted") await stop(run, "pause");
          break;
        case "end":
          if (state === "active" || state === "interrupted" || state === "paused") await stop(run, "end");
          break;
        case "resume":
          if (state === "paused" && run.connection === connection) await start(run, "paused", verify);
          break;
        case "recheck":
          if (state === "draft" && driver.check) {
            try {
              if (verify && !await verify()) throw new Error("disconnected");
              await driver.check(run.view.environment, run.view.language);
              transition(run, "draft");
            } catch (error) {
              const issue = meetingIssue.safeParse(error instanceof Error ? error.message : null);
              transition(run, "draft", issue.success ? issue.data : "binding");
            }
          }
          break;
        case "retryStop":
          if (state === "stopFailed" && run.stopFor) await stop(run, run.stopFor, true);
          break;
        case "recover":
          if (state !== "interrupted") break;
          try {
            await read(run);
            run.view.recovered = true;
            transition(run, "active");
          } catch (error) {
            if (error instanceof Error && error.message === "source") await stop(run, "pause");
            else transition(run, "interrupted", "interrupted");
          }
          break;
      }
      return visible(run);
    });
  }

  async function readOwned(owner: MeetingOwner, id: string, afterSeq: number, limit: number, beforeSeq?: number, revision?: string) {
    const run = owned(owner, id);
    if (!run || (run !== active && !run.finalLog) || run.expired || run.revoked || (revision !== undefined && revision !== run.connection)) return;
    const log = run.finalLog ?? run.log;
    const lines = await log.page(afterSeq, Math.min(100, limit), beforeSeq);
    if (run.revoked || run.expired) return;
    const nextSeq = lines.at(-1)?.seq ?? afterSeq;
    return { lines: lines.map(({ native: _, ...line }) => line), nextSeq, hasMore: log.count > nextSeq, hasEarlier: (lines[0]?.seq ?? 1) > log.availableFrom,
      gap: run.view.gap, gaps: run.view.gaps };
  }

  function revokeMatching(match: (owner: MeetingOwner) => boolean, keepDrafts = false) {
    const closing: Promise<void>[] = [];
    for (const run of runs.values()) {
      if (!match(run.owner) || (keepDrafts && run.view.state === "draft")) continue;
      run.revoked = true;
      closing.push(finish(run, "interrupted"));
      run.view.recap = undefined;
      if (run !== active) runs.delete(run.view.id);
    }
    return queue(async () => {
      await Promise.all(closing);
      if (active?.revoked) await stop(active, "revoke");
    });
  }

  const revoke = (agentId?: string) => revokeMatching((owner) => agentId === undefined || owner.agentId === agentId);
  const disconnect = () => revokeMatching(() => true, true);
  const revokeBot = (botId: string) => revokeMatching((owner) => owner.botId === botId);

  async function dispose() {
    disposed = true;
    clearInterval(interval);
    await revoke();
    if (active?.segment) await revoke();
    if (active?.segment) throw new Error("Minutes stop unconfirmed. Check Minutes on this host.");
  }

  return { model: driver.model, propose, status, act, bindTurn, awaitingTurn: (id: string) => pending(id).length > 0, skillLoaded, preview, launch, launchFailed, turnEnded, listen, read: readOwned, poll, revoke, revokeBot, disconnect, dispose };
}
