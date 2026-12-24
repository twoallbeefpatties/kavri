import { SHORT_SILENCE_MS } from "./presence.js";
import { sameActor, type Range } from "./review.js";
import { isClockAhead } from "./timers.js";
import type {
  ActivityEvent,
  Actor,
  IdleGap,
  RejectedEvent,
  Session,
  SessionOptions,
  SessionResult,
  Timestamp,
  WorkContext,
} from "./types.js";

const MINUTE = 60_000;

export const defaultSessionOptions: Readonly<SessionOptions & { idleTimeoutMs: number; awayTimeoutMs: number }> = {
  idleTimeoutMs: 15 * MINUTE,
  awayTimeoutMs: 5 * MINUTE,
  briefVisitMs: MINUTE,
  clockToleranceMs: 2 * MINUTE,
};

/**
 * Turns raw activity into draft sessions.
 *
 * - Input order does not matter, and duplicate event IDs count once.
 * - All of a person's devices form one stream, so their time is never double counted.
 * - Each agent has its own stream and may overlap the person's.
 * - A pause ends the session, however soon work starts again.
 * - A break away from the computer ends the person's session where the activity stopped.
 */
export function buildSessions(
  events: readonly ActivityEvent[],
  options: Partial<SessionOptions> = {},
  pauses: readonly { at: Timestamp; actor: Actor }[] = [],
  away: readonly Range[] = [],
): SessionResult {
  const settings = { ...defaultSessionOptions, ...options };
  const { idleTimeoutMs: idle } = settings;
  const idleAt = typeof idle === "function" ? idle : () => idle;
  const { awayTimeoutMs: limit } = settings;
  const limitAt = typeof limit === "function" ? limit : () => limit;
  for (const [name, value] of Object.entries(settings)) {
    if (typeof value === "function") continue;
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${name} must be zero or more milliseconds`);
    }
  }

  const { accepted, rejected } = screen(events, settings.clockToleranceMs);
  const sessions: Session[] = [];
  const gaps: IdleGap[] = [];

  for (const stream of splitByActor(accepted)) {
    const { actor } = stream[0]!;
    const breaks = pauses.filter((pause) => sameActor(pause.actor, actor)).map((pause) => pause.at).sort((a, b) => a - b);
    // An agent works on while its person is away.
    const absences = actor.type === "person" ? away.filter(({ start, end }) => end - start >= limitAt(start)) : [];
    const built = foldBriefVisits(buildStream(stream, idleAt, breaks, absences), settings.briefVisitMs);
    sessions.push(...built);
    if (actor.type === "person") gaps.push(...findGaps(built));
  }

  sessions.sort((a, b) => a.start - b.start || compare(a.id, b.id));
  return { sessions, gaps, rejected };
}

function screen(events: readonly ActivityEvent[], toleranceMs: number) {
  const seen = new Set<string>();
  const accepted: ActivityEvent[] = [];
  const rejected: RejectedEvent[] = [];

  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    if (!Number.isFinite(event.at)) {
      rejected.push({ event, reason: "invalid-time" });
    } else if (isClockAhead(event, toleranceMs)) {
      rejected.push({ event, reason: "clock-ahead" });
    } else {
      accepted.push(event);
    }
  }

  accepted.sort((a, b) => a.at - b.at || compare(a.id, b.id));
  return { accepted, rejected };
}

function splitByActor(events: ActivityEvent[]): ActivityEvent[][] {
  const streams = new Map<string, ActivityEvent[]>();
  for (const event of events) {
    const key = event.actor.type === "person" ? "person" : `agent:${event.actor.id}`;
    const stream = streams.get(key);
    if (stream) stream.push(event);
    else streams.set(key, [event]);
  }
  return [...streams.values()];
}

function buildStream(events: ActivityEvent[], idleAt: (at: Timestamp) => number, breaks: Timestamp[], absences: readonly Range[]): Session[] {
  const sessions: Session[] = [];
  let current: Session | undefined;
  let next = 0;

  for (const event of events) {
    const wentIdle = current !== undefined && event.at - current.end > idleAt(event.at);

    const { end: quietFrom = event.at } = current ?? {};
    const wasAway =
      event.at - quietFrom > SHORT_SILENCE_MS &&
      absences.some(({ start }) => start >= quietFrom - SHORT_SILENCE_MS && start < event.at);

    while (current && next < breaks.length && breaks[next]! < current.end) next++;
    const paused = next < breaks.length && breaks[next]! < event.at;

    if (current && !wentIdle && !wasAway && !paused) {
      // The time up to this event belongs to the work that was already open.
      current.end = event.at;
      if (sameContext(current.context, event.context)) {
        current.eventCount += 1;
        addDevices(current, [event.deviceId]);
        continue;
      }
    }

    current = {
      id: `session:${event.id}`,
      actor: event.actor,
      context: event.context,
      start: event.at,
      end: event.at,
      timeZone: event.timeZone,
      deviceIds: [event.deviceId],
      eventCount: 1,
    };
    sessions.push(current);
  }
  return sessions;
}

/** A, quick look at B, back to A becomes one session of A. */
function foldBriefVisits(sessions: Session[], briefVisitMs: number): Session[] {
  const result: Session[] = [];
  for (const session of sessions) {
    const visit = result.at(-1);
    const original = result.at(-2);
    if (
      visit &&
      original &&
      visit.end - visit.start < briefVisitMs &&
      original.end === visit.start &&
      visit.end === session.start &&
      sameContext(original.context, session.context)
    ) {
      result.pop();
      original.end = session.end;
      original.eventCount += visit.eventCount + session.eventCount;
      addDevices(original, [...visit.deviceIds, ...session.deviceIds]);
    } else {
      result.push(session);
    }
  }
  return result;
}

function findGaps(sessions: Session[]): IdleGap[] {
  const gaps: IdleGap[] = [];
  for (let i = 1; i < sessions.length; i++) {
    const before = sessions[i - 1]!;
    const after = sessions[i]!;
    if (after.start > before.end) {
      gaps.push({
        start: before.end,
        end: after.start,
        beforeSessionId: before.id,
        afterSessionId: after.id,
      });
    }
  }
  return gaps;
}

function addDevices(session: Session, deviceIds: string[]) {
  session.deviceIds = [...new Set([...session.deviceIds, ...deviceIds])];
}

function sameContext(a: WorkContext, b: WorkContext): boolean {
  return a.key === b.key && a.branch === b.branch;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
