import { formatDuration, itemsOf } from "@kavri/core";
import { useState } from "react";
import { dateText } from "./format.js";
import { headlineOf, partsOf, periodOf } from "./report.js";
import { To, useLoad, useShared } from "./shared.js";

const KEY = "kavri.lastWeek";

/** Last week in one line, ready when a new one starts, until it is read or put away. There is nothing to do with it. */
export function LastWeek() {
  const { now, firstDay } = useShared();
  const range = periodOf("week", new Date(now), firstDay, -1);
  const week = dateText(range.start);
  const [seen, setSeen] = useState(() => localStorage.getItem(KEY));
  if (seen === week) return null;
  const done = () => {
    localStorage.setItem(KEY, week);
    setSeen(week);
  };
  return <Line range={range} week={week} onDone={done} />;
}

function Line({ range, week, onDone }: { range: { start: number; end: number }; week: string; onDone: () => void }) {
  const { catalog } = useShared();
  const review = useLoad(`last-week:${week}`, (api) => api.review(range.start, range.end));
  const parts = review ? partsOf(itemsOf(review), range).filter(({ item }) => item.actor.type === "person") : [];
  if (parts.length === 0) return null;
  const { total, days, most } = headlineOf(parts, catalog);
  return (
    <div className="notice notice-line">
      <span>
        <strong>Last week: {formatDuration(total)}</strong> on {days} {days === 1 ? "day" : "days"}. Most of it on{" "}
        {most.map(({ name, time }) => `${name} (${formatDuration(time)})`).join(" and ")}.
      </span>
      <span className="group">
        <span onClick={onDone}>
          <To to={`reports/${week}`}>Read summary</To>
        </span>
        <button className="link" onClick={onDone}>
          Dismiss
        </button>
      </span>
    </div>
  );
}
