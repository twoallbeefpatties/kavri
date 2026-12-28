import { formatDuration, type Item, type Range } from "@kavri/core";
import { useState } from "react";
import { dayOf, shiftDay } from "./day.js";
import { fullDate, shortDay } from "./format.js";
import { LinkText } from "./links.js";
import { DrillRow } from "./drill.js";
import { Gaps, type GapActions } from "./gaps.js";
import { listedIn } from "./report.js";
import { Empty, Loading, PageHead, PersonLink, Table, To, useChange, useLoad, useRemembered, useShared } from "./shared.js";
import { Dialog, fieldsOf, Problem } from "./ui.js";
import { addDays, find, mondaysIn, mondayText, nameOf, readyForReview, weekRange, weekRows, type ProjectReview } from "./work.js";

const STATUS: Record<ProjectReview["status"], [name: string, tone: string]> = {
  submitted: ["Waiting", ""],
  reviewed: ["Reviewed", "good"],
  returned: ["Sent back", "bad"],
};
const Status = ({ status }: { status: ProjectReview["status"] }) => (
  <span className={`badge ${STATUS[status][1]}`}>{STATUS[status][0]}</span>
);

/**
 * In the timesheet, and only for weeks with time on a project that asks for review. Those go from Monday, so a week
 * on screen that starts on another day touches two of them. `items` has to hold all the time in both.
 */
export function ReviewBars({ shown, items, reviews }: { shown: Range; items: readonly Item[]; reviews: readonly ProjectReview[] }) {
  const mondays = mondaysIn(shown);
  return mondays.map((monday) => (
    <ReviewBar key={monday} monday={monday} named={mondays.length > 1} items={items} reviews={reviews.filter((review) => review.week === monday)} />
  ));
}

function ReviewBar({ monday, named, items, reviews }: { monday: string; named: boolean; items: readonly Item[]; reviews: readonly ProjectReview[] }) {
  const week = weekRange(monday);
  const { api, catalog } = useShared();
  const { busy, problem, change } = useChange();
  const ready = readyForReview(items, week, catalog.projects, reviews);
  const names = (ids: readonly string[]) => ids.map((id) => nameOf(catalog.projects, id)).join(", ");
  const waiting = reviews.filter(({ status }) => status === "submitted");
  const reviewed = reviews.filter(({ status }) => status === "reviewed");
  const returned = reviews.filter(({ status }) => status === "returned");
  if (ready.projectIds.length + reviews.length === 0) return null;
  return (
    <div className="review-bar">
      {named && <p className="muted">Week of {weekName(monday)}</p>}
      {returned.map((review) => (
        <p key={review.projectId}>
          <strong>{nameOf(catalog.projects, review.projectId)}</strong> was sent back
          {review.decidedBy && ` by ${nameOf(catalog.people, review.decidedBy)}`}
          {review.note && `: ${review.note}`}
        </p>
      ))}
      {ready.projectIds.length > 0 && (
        <div>
          <span>
            {formatDuration(ready.time)} on <strong>{names(ready.projectIds)}</strong> is for review.
            {ready.open > 0 && ` Accept or delete the ${ready.open} left there first.`}
          </span>
          <button disabled={busy || ready.open > 0} onClick={() => change(() => api.submitWeek(monday, week))}>
            Submit for review
          </button>
        </div>
      )}
      {waiting.length > 0 && (
        <div>
          <span>
            <strong>{names(waiting.map(({ projectId }) => projectId))}</strong> is waiting for review.
          </span>
          <button disabled={busy} onClick={() => change(() => api.takeBackWeek(monday))}>
            Take back
          </button>
        </div>
      )}
      {reviewed.length > 0 && (
        <p>
          <strong>{names(reviewed.map(({ projectId }) => projectId))}</strong> was reviewed.
        </p>
      )}
      <Problem text={problem} />
    </div>
  );
}

const idOf = ({ personId, projectId, week }: ProjectReview) => `${personId} ${projectId} ${week}`;

/** `item` is a day of the week whose gaps to show. */
export function ReviewPage({ item, ...onGap }: GapActions & { item: string }) {
  const { api, catalog, me, now, reviews: canReview } = useShared();
  const { busy, problem, change } = useChange();
  const [openId, setOpenId] = useRemembered<string | undefined>("review", undefined);
  const [returning, setReturning] = useState<ProjectReview>();
  const thisWeek = mondayText(new Date(now));
  const all = useLoad(`reviews:${thisWeek}`, (api) => api.reviews(addDays(thisWeek, -52 * 7), addDays(thisWeek, 7)))?.reviews;
  const groups = [
    ["Waiting", all?.filter(({ status }) => status === "submitted")],
    ["Done", all?.filter(({ status }) => status !== "submitted")],
  ] as const;
  const row = (review: ProjectReview) => {
    const id = idOf(review);
    const open = openId === id;
    const what = `${nameOf(catalog.people, review.personId)}, ${nameOf(catalog.projects, review.projectId)}, ${weekName(review.week)}`;
    return (
      <tr key={id}>
        <th scope="row">
          <PersonLink id={review.personId} />
          <span className="sub">{weekName(review.week)}</span>
        </th>
        <td>
          <To to={`projects/${review.projectId}`}>{nameOf(catalog.projects, review.projectId)}</To>
        </td>
        <td>{formatDuration(review.total)}</td>
        <td>
          <Status status={review.status} />
          {review.decidedBy && <span className="sub">by {nameOf(catalog.people, review.decidedBy)}</span>}
          {review.note && <span className="sub">{review.note}</span>}
        </td>
        <td>
          <div className="row-actions">
            <button aria-expanded={open} aria-label={`${open ? "Hide" : "View"} ${what}`} onClick={() => setOpenId(open ? undefined : id)}>
              {open ? "Hide" : "View"}
            </button>
            {canReview && review.status !== "returned" && (
              <button disabled={busy} aria-label={`Send back ${what}`} onClick={() => setReturning(review)}>
                Send back
              </button>
            )}
            {canReview && review.status === "submitted" && (
              <button
                className="primary"
                disabled={busy}
                aria-label={`Mark reviewed ${what}`}
                onClick={() => change(() => api.decideReview(review, "reviewed"))}
              >
                Mark reviewed
              </button>
            )}
          </div>
        </td>
      </tr>
    );
  };
  const opened = all?.find((review) => idOf(review) === openId);
  const asking = catalog.projects.filter(({ needsReview, archived }) => needsReview && !archived);
  return (
    <>
      <PageHead
        title="Review"
        hint={
          canReview
            ? "Gaps of up to 4 hours between your own time, and weeks that people submitted on projects that need review. You see what they accepted, never the activity it came from."
            : "Gaps of up to 4 hours between your time, and your weeks on projects that need review. You submit those in the Timesheet."
        }
      />
      <Gaps asked={item} {...onGap} />
      <h2>Submitted weeks</h2>
      {asking.length === 0 && (
        <p className="muted">
          No project needs review, so no time has to be submitted.
          {canReview && (
            <>
              {" "}
              You can turn it on when you edit a <To to="projects">project</To>.
            </>
          )}
        </p>
      )}
      <Problem text={problem} />
      {all && asking.length > 0 && all.length === 0 && <Empty>Nothing has been submitted yet.</Empty>}
      {groups.map(
        ([name, list]) =>
          list &&
          list.length > 0 && (
            <section key={name}>
              <h3>{name}</h3>
              <Table stack head={["Person", "Project", "Hours", "Status", ""]} text={[2, 4]}>{list.map(row)}</Table>
              {opened && list.includes(opened) && <Submitted review={opened} own={opened.personId === me.id} />}
            </section>
          ),
      )}
      {returning && (
        <Dialog title="Send back" onClose={() => setReturning(undefined)}>
          <form
            onSubmit={(event) => {
              const note = fieldsOf(event)("note");
              change(
                () => api.decideReview(returning, "returned", note),
                () => setReturning(undefined),
              );
            }}
          >
            <p>
              {nameOf(catalog.people, returning.personId)} can then change this time and submit it again. You no longer see it
              until then.
            </p>
            <label>
              What needs changing (optional)
              <input name="note" maxLength={1000} autoComplete="off" />
            </label>
            <Problem text={problem} />
            <div className="buttons">
              <button className="primary" disabled={busy}>
                Send back
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

const weekName = (monday: string) => fullDate.formatRange(dayOf(monday), dayOf(addDays(monday, 6)));

/** The time in one review, by task and day. */
function Submitted({ review, own }: { review: ProjectReview; own: boolean }) {
  const { catalog } = useShared();
  const entries = useLoad(`time:${review.start}:${review.end}`, (api) => api.time(review))?.entries;
  if (!entries) return <Loading />;
  const rows = weekRows(
    entries.filter((entry) => entry.personId === review.personId && entry.projectId === review.projectId),
    review,
  );
  const days = Array.from({ length: 7 }, (_, day) => shortDay(shiftDay(dayOf(review.week), day).getTime()));
  return (
    <>
      <h3>
        {nameOf(catalog.people, review.personId)}, {weekName(review.week)}
        {own && (
          <>
            {" "}
            <To to={`timesheet/${review.week}`}>Open in the timesheet</To>
          </>
        )}
      </h3>
      <Table head={["Task and work type", ...days, "Total"]}>
        {rows.map(({ projectId: _, ...row }) => (
          <DrillRow
            key={row.id}
            id={`${idOf(review)} ${row.id}`}
            name={[find(catalog.tasks, row.taskId)?.name ?? "No task", nameOf(catalog.workTypes, row.workTypeId)].filter(Boolean).join(", ")}
            title={row.taskId || row.workTypeId ? <LinkText links={row} /> : "No task"}
            // An entry belongs to the week it starts in, so nothing is cut off at the end.
            entries={listedIn(row.entries, { start: review.start, end: Infinity })}
            columns={9}
          >
            {row.days.map((time, day) => (
              <td key={day} className={time ? "" : "muted"}>
                {time ? formatDuration(time) : "–"}
              </td>
            ))}
            <td>{formatDuration(row.total)}</td>
          </DrillRow>
        ))}
      </Table>
    </>
  );
}
