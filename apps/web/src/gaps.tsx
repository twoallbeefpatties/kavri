import { formatDuration, itemsOf, type Item, type Links, type Range, type Review } from "@kavri/core";
import { useState } from "react";
import { dayOf, gapKey, gapsOf, openMeetings, shiftDay, type OpenGap } from "./day.js";
import { Gap } from "./day-list.js";
import { dateText, longDate, timesOf, weekdayDate, weekText } from "./format.js";
import { DayBars, Empty, Loading, To, useLoad, useRemembered, useShared } from "./shared.js";
import { liveItems, overlapping, weekOf } from "./week.js";
import { mondaysIn, reviewOver, type ProjectReview } from "./work.js";

/** What the page around it does with a gap. */
export interface GapActions {
  busy: boolean;
  onFill: (gap: Range, like: Pick<Item, "context"> & Links) => void;
  onMeeting: (meeting: Range) => void;
  onAdd: (gap: Range) => void;
}

/** Enough for years of them, without growing for ever. */
const MOST_KEPT = 2000;
const storeOf = (personId: string) => `kavri.gaps.${personId}`;

/** The gaps this person said were not work. Only this browser knows them, since they say nothing about any time. */
function readSkipped(personId: string): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(storeOf(personId)) ?? "[]");
    return Array.isArray(kept) ? kept.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function useSkipped() {
  const { me } = useShared();
  const [skipped, setSkipped] = useState(() => readSkipped(me.id));
  const skip = (gap: Range, on: boolean) => {
    const key = gapKey(gap);
    // Read again, since another tab can have added some.
    const others = readSkipped(me.id).filter((other) => other !== key);
    const next = on ? [...others, key].slice(-MOST_KEPT) : others;
    localStorage.setItem(storeOf(me.id), JSON.stringify(next));
    setSkipped(next);
  };
  return { isSkipped: (gap: Range) => skipped.includes(gapKey(gap)), skip };
}

const lengthOf = (gaps: readonly Range[]) => gaps.reduce((sum, { start, end }) => sum + end - start, 0);
const countOf = (number: number) => `${number} ${number === 1 ? "gap" : "gaps"}`;

/** One line in the timesheet, so gaps are not missed in a view that does not list them. */
export function GapsLine({ items, days }: { items: readonly Item[]; days: readonly Range[] }) {
  const { isSkipped } = useSkipped();
  const open = days.flatMap((day) => gapsOf(items, day)).filter((gap) => !isSkipped(gap));
  if (open.length === 0) return null;
  return (
    <p className="gaps-line muted">
      {countOf(open.length)} between your time this week, {formatDuration(lengthOf(open))} in all.{" "}
      <To to={`review/${dateText(days[0]!.start)}`}>Review gaps</To>
    </p>
  );
}

/** The person's own gaps, a week at a time. `asked` is a day of the week to open. */
export function Gaps({ asked, ...on }: GapActions & { asked: string }) {
  const { me, now, firstDay } = useShared();
  const [shown, setShown] = useRemembered("gaps", () => (/^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : dateText(now)));
  const days = weekOf(dayOf(shown), firstDay);
  const week = { start: days[0]!.start, end: days[6]!.end };
  const mondays = mondaysIn(week);
  const loaded = useLoad(`gaps:${week.start}`, (api) => Promise.all([api.review(week.start, week.end), api.reviews(mondays[0]!, mondays.at(-1)!)]));
  const isThisWeek = now < week.end;
  const move = (by: number) => setShown(dateText(shiftDay(dayOf(shown), by).getTime()));
  return (
    <section className="gaps" aria-label="Gaps">
      <div className="bar">
        <div className="stepper" role="group" aria-label="Week of gaps">
          <button onClick={() => move(-7)} aria-label="Previous week" title="Previous week">
            ←
          </button>
          <span>
            {isThisWeek && <strong>This week</strong>} {weekText(days)}
          </span>
          <button onClick={() => move(7)} disabled={isThisWeek} aria-label="Next week" title="Next week">
            →
          </button>
        </div>
      </div>
      {loaded ? <Week key={week.start} days={days} review={loaded[0]} reviews={loaded[1].reviews.filter(({ personId }) => personId === me.id)} {...on} /> : <Loading />}
    </section>
  );
}

type Shown = GapActions & { review: Review; reviews: readonly ProjectReview[] };

function Week({ days, ...props }: Shown & { days: readonly Range[] }) {
  const { isSkipped, skip } = useSkipped();
  const items = itemsOf(props.review);
  const all = days.map((day) => ({ day, gaps: gapsOf(items, day) }));
  const open = all.map(({ day, gaps }) => ({ day, gaps: gaps.filter((gap) => !isSkipped(gap)) })).filter(({ gaps }) => gaps.length > 0);
  const skipped = all.flatMap(({ gaps }) => gaps.filter(isSkipped));
  const left = open.flatMap(({ gaps }) => gaps);
  return (
    <>
      {left.length + skipped.length > 0 && (
        <div className="card figures">
          <div className={left.length > 0 ? "main with-chart" : "main"}>
            <div>
              <p>Time in gaps</p>
              <strong className="big">{formatDuration(lengthOf(left))}</strong>
            </div>
            {left.length > 0 && <DayBars days={all.map(({ day }) => ({ day: day.start, accepted: lengthOf(open.find((one) => one.day === day)?.gaps ?? []) }))} />}
          </div>
          <div className="side">
            <p>Gaps to look at</p>
            <strong className="big">{left.length}</strong>
          </div>
          {skipped.length > 0 && (
            <div className="side">
              <p>Not work</p>
              <strong className="big">{skipped.length}</strong>
            </div>
          )}
        </div>
      )}
      {left.length === 0 && <Empty>{skipped.length > 0 ? "No gaps left in this week." : "There are no gaps between your time in this week."}</Empty>}
      {open.map(({ day, gaps }) => (
        <Day key={day.start} day={day} gaps={gaps} items={items} onSkip={(gap) => skip(gap, true)} {...props} />
      ))}
      {skipped.length > 0 && (
        <details>
          <summary>Not work ({skipped.length})</summary>
          <ol className="framed gap-list">
            {skipped.map((gap) => (
              <li key={gapKey(gap)}>
                <span className="span">
                  {timesOf(gap)}
                  <span className="sub">{weekdayDate.format(gap.start)}</span>
                </span>
                <strong>{formatDuration(gap.end - gap.start)}</strong>
                <button className="skip" onClick={() => skip(gap, false)} aria-label={`Put back the gap on ${weekdayDate.format(gap.start)} at ${timesOf(gap)}`}>
                  Put back
                </button>
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

function Day({ day, gaps, items, review, reviews, busy, onFill, onMeeting, onAdd, onSkip }: Shown & { day: Range; gaps: readonly OpenGap[]; items: readonly Item[]; onSkip: (gap: Range) => void }) {
  const { me, now } = useShared();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const calendar = useLoad(`meetings:${me.calendar?.host}:${me.calendar?.titles}:${day.start}`, async (api) => (me.calendar ? api.meetings(day, zone) : undefined));
  const own = [...overlapping(items, day), ...liveItems(review, now)].filter(({ actor }) => actor.type === "person");
  const meetings = openMeetings(calendar?.meetings ?? [], own, now);
  return (
    <section className="framed gap-day">
      <header>
        <h2>
          <To to={`timesheet/${dateText(day.start)}`}>{longDate.format(day.start)}</To>
        </h2>
        <span>{formatDuration(lengthOf(gaps))}</span>
      </header>
      <ol className="gap-list" aria-label={`Gaps on ${longDate.format(day.start)}`}>
        {gaps.map((gap) => (
          <li key={gapKey(gap)}>
            <Gap
              gap={gap}
              listed
              meetings={meetings.filter(({ start, end }) => start >= gap.start && end <= gap.end)}
              // Time in a submitted week cannot be added to.
              choices={gap.choices.filter((item) => !reviewOver(item, reviews))}
              away={review.away ?? []}
              returns={review.returns ?? []}
              stops={review.stops ?? []}
              busy={busy}
              onFill={onFill}
              onMeeting={onMeeting}
              onAdd={onAdd}
              onSkip={() => onSkip(gap)}
            />
          </li>
        ))}
      </ol>
    </section>
  );
}
