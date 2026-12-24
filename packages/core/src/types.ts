/** Milliseconds since the Unix epoch, always UTC. */
export type Timestamp = number;

/** Where work happened. Packs such as "dev" decide what goes in here. */
export interface WorkContext {
  /** Stable key for the thing being worked on, e.g. a normalized git remote. */
  key: string;
  branch?: string;
}

/** A small, private signal that something happened on a device. Never contains code. */
export interface ActivityEvent {
  /** Unique per event, so a retried upload is counted once. */
  id: string;
  deviceId: string;
  at: Timestamp;
  /** IANA zone of the device, e.g. "America/Chicago". */
  timeZone: string;
  /** When the server received the event. Lets us spot clocks that run ahead. */
  receivedAt?: Timestamp;
  actor: Actor;
  context: WorkContext;
}

/** An event as a client sends it. The server fills in the device and arrival time. */
export type NewEvent = Omit<ActivityEvent, "deviceId" | "receivedAt">;

export type Actor = { type: "person" } | { type: "agent"; id: string };

export interface Session {
  /** Taken from the first event, so rebuilding from the same events gives the same ID. */
  id: string;
  actor: Actor;
  context: WorkContext;
  start: Timestamp;
  end: Timestamp;
  /** Zone where the session started. */
  timeZone: string;
  deviceIds: string[];
  eventCount: number;
}

/** Idle time between two of the person's sessions, which they may want to reclaim. */
export interface IdleGap {
  start: Timestamp;
  end: Timestamp;
  beforeSessionId: string;
  afterSessionId: string;
}

export interface SessionOptions {
  /** A longer silence than this ends the session. A function gives the limit that applied when the silence ended. */
  idleTimeoutMs: number | ((at: Timestamp) => number);
  /** Away from the computer for this long ends the session, even when the silence is shorter than the idle time. */
  awayTimeoutMs: number | ((at: Timestamp) => number);
  /** A detour shorter than this, between two stretches of the same work, is folded in. */
  briefVisitMs: number;
  /** How far ahead of the server a device clock may be. */
  clockToleranceMs: number;
}

export interface RejectedEvent {
  event: ActivityEvent;
  reason: "invalid-time" | "clock-ahead";
}

export interface SessionResult {
  sessions: Session[];
  gaps: IdleGap[];
  /** Kept and reported, never silently dropped. */
  rejected: RejectedEvent[];
}
