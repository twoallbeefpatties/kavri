import type { Links } from "@tymora/core";
import { Fragment, useState } from "react";
import { To, useShared } from "./shared.js";
import { choicesOf, find } from "./work.js";

/** What time is for, each part opening its own page. */
export function LinkText({ links }: { links: Links }) {
  const { catalog } = useShared();
  const task = find(catalog.tasks, links.taskId);
  const project = find(catalog.projects, links.projectId);
  const workType = find(catalog.workTypes, links.workTypeId);
  const parts = [
    task && <To to={`tasks/${task.key}`}>{`${task.key} ${task.name}`}</To>,
    project && <To to={`projects/${project.id}`}>{project.name}</To>,
    workType?.name,
  ].filter(Boolean);
  return parts.map((part, index) => (
    <Fragment key={index}>
      {index > 0 && " · "}
      {part}
    </Fragment>
  ));
}

/** The project, task, and work type of time. A task sets the project, and a new project clears the task. */
export function useLinkFields(first: Links) {
  const { catalog } = useShared();
  const [links, setLinks] = useState(first);
  const choose = (changes: { [Key in keyof Links]: string }) =>
    setLinks((now) => {
      const next = { ...now, ...changes };
      const task = find(catalog.tasks, next.taskId);
      if (changes.taskId && task) next.projectId = task.projectId;
      if (changes.projectId !== undefined && task?.projectId !== changes.projectId) next.taskId = "";
      return next;
    });
  const tasks = choicesOf(catalog.tasks, links.taskId).filter((task) => !links.projectId || task.projectId === links.projectId);
  const projects = choicesOf(catalog.projects, links.projectId);
  const workTypes = choicesOf(catalog.workTypes, links.workTypeId);
  const fields = (
    <>
      {projects.length > 0 && (
        <div className="pair">
          <label>
            Project
            <select value={links.projectId ?? ""} onChange={(event) => choose({ projectId: event.target.value })}>
              <option value="">None</option>
              {projects.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Task
            <select value={links.taskId ?? ""} onChange={(event) => choose({ taskId: event.target.value })}>
              <option value="">None</option>
              {tasks.map(({ id, key, name }) => (
                <option key={id} value={id}>
                  {key} {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {workTypes.length > 0 && (
        <label>
          Work type
          <select value={links.workTypeId ?? ""} onChange={(event) => choose({ workTypeId: event.target.value })}>
            <option value="">None</option>
            {workTypes.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
  return { links, fields };
}
