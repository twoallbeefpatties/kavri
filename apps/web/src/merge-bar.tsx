import { formatDuration, shortKey, type WorkContext } from "@tymora/core";
import { useState } from "react";
import { SHOW_IDLE_MS, type MergePlan } from "./day.js";
import { timesOf } from "./format.js";

export function MergeBar(props: {
  count: number;
  plan: MergePlan | undefined;
  busy: boolean;
  onCancel: () => void;
  onMerge: (context: WorkContext) => void;
}) {
  const { plan, count } = props;
  const [choice, setChoice] = useState(0);
  const also = plan ? plan.covered.length - count : 0;
  return (
    <div className="merge" role="region" aria-label="Merge">
      {plan ? (
        <>
          <p>
            <strong>{timesOf(plan.range)}</strong>,{" "}
            {formatDuration(plan.range.end - plan.range.start)}
            <span className="muted">
              {plan.idle >= SHOW_IDLE_MS && ` · adds ${formatDuration(plan.idle)} not counted now`}
              {also > 0 && ` · includes ${also} more in between`}
            </span>
          </p>
          <select aria-label="Label" value={choice} onChange={(event) => setChoice(Number(event.target.value))}>
            {plan.contexts.map((context, index) => (
              <option key={index} value={index}>
                {shortKey(context.key)}
                {context.branch ? ` (${context.branch})` : ""}
              </option>
            ))}
          </select>
          <button className="primary" disabled={props.busy} onClick={() => props.onMerge(plan.contexts[choice]!)}>
            Merge
          </button>
        </>
      ) : (
        <p>{count === 1 ? "Select another session to merge." : "Your time and agent time cannot be merged."}</p>
      )}
      <button className="quiet" onClick={props.onCancel}>
        Cancel
      </button>
    </div>
  );
}
