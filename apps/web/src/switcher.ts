import { shortKey, type Item, type Timer, type WorkContext } from "@kavri/core";
import type { IconName } from "./icons.js";
import { mayOpen, PAGE_IDS, PAGES } from "./look.js";
import { switchesOf } from "./phone.js";
import { keyFrom } from "./week.js";
import { find, labelFor, type Catalog } from "./work.js";

/** What the quick switcher offers, and how it is searched. Uses no browser API. */
export type Act = { open: string } | { start: WorkContext; taskId?: string } | "add" | "stop";
export interface Choice {
  id: string;
  name: string;
  /** What choosing it does, or what it is. */
  kind: string;
  act: Act;
  /** What the person probably wants before they type anything. */
  likely?: boolean;
}

export interface Around {
  catalog: Catalog;
  permissions: readonly string[];
  /** Repos and labels seen lately. */
  known: readonly string[];
  running: Timer | undefined;
  /** This person's time lately, to know what they did last. */
  items: readonly Item[];
  me: string;
  /** Parts of Settings this person has, by their address. */
  sections: readonly (readonly [string, string])[];
}

const MOST = 50;

/** Everything there is to choose. Hidden pages count, since this is a quick way back to them. */
export function choicesOf({ catalog, permissions, known, running, items, me, sections }: Around): Choice[] {
  const page = (to: string, name: string, kind = "Page"): Choice => ({ id: to, name, kind, act: { open: to } });
  const tasks = catalog.tasks.filter((task) => !task.archived && task.column !== "done");
  const live = <Item extends { archived: boolean }>(items: readonly Item[]) => items.filter((item) => !item.archived);
  const start = (name: string, key: string, taskId?: string): Choice => ({
    id: taskId === undefined ? `start:${key}` : `start-task:${taskId}`,
    name,
    kind: "Start timer",
    act: { start: { key }, ...(taskId !== undefined && { taskId }) },
  });
  const likely = switchesOf({ items, running, catalog, me }).map(({ name, context, taskId }): Choice => ({ ...start(name, context.key, taskId), likely: true }));
  const offered = new Set(likely.map(({ id }) => id));
  const starts = [
    // Without its task, the label of a running task is something else to work on.
    ...known.filter((key) => running?.taskId !== undefined || key !== running?.context.key).map((key) => start(shortKey(key), key)),
    ...tasks.filter(({ id }) => id !== running?.taskId).map((task) => start(`${task.key} ${task.name}`, labelFor(find(catalog.projects, task.projectId)), task.id)),
  ];
  return [
    ...(running ? [{ id: "stop", name: "Stop timer", kind: shortKey(running.context.key), act: "stop", likely: true } as const] : []),
    { id: "add", name: "Add time", kind: "Action", act: "add", likely: true },
    ...PAGE_IDS.filter((id) => mayOpen(id, permissions)).map((id) => page(id, PAGES[id].name)),
    page("settings", "Settings"),
    page("profile", "My profile"),
    ...likely,
    ...starts.filter(({ id }) => !offered.has(id)),
    ...tasks.map((task) => page(`tasks/${task.key}`, `${task.key} ${task.name}`, "Task")),
    ...live(catalog.projects).map(({ id, name }) => page(`projects/${id}`, name, "Project")),
    ...live(catalog.clients).map(({ id, name }) => page(`clients/${id}`, name, "Client")),
    ...sections.map(([id, name]) => page(`settings/${id}`, name, "Settings")),
  ];
}

/** What a choice is, at a glance. A page has its own icon, and one thing on a page has the icon of that page. */
export function iconOf({ act }: Choice): IconName {
  if (act === "add" || act === "stop") return act;
  if ("start" in act) return "play";
  const place = act.open.split("/")[0]!;
  return place === "settings" || place === "profile" ? place : (PAGE_IDS.find((id) => id === place) ?? "timesheet");
}

/** Without any words, what the person probably does next comes before the pages. Every word has to be in the name or the kind. Names that start with what was typed come first. */
export function search(choices: readonly Choice[], typed: string, known: readonly string[]): Choice[] {
  const text = typed.trim().toLowerCase();
  if (!text) return [...choices].sort((a, b) => Number(b.likely ?? false) - Number(a.likely ?? false)).slice(0, MOST);
  const words = text.split(/\s+/);
  const rank = ({ name }: Choice) => {
    const low = name.toLowerCase();
    return low.startsWith(text) ? 0 : low.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(words[0]!)) ? 1 : 2;
  };
  const found = choices
    .filter(({ name, kind }) => words.every((word) => `${name} ${kind}`.toLowerCase().includes(word)))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, MOST);
  const key = keyFrom(typed, known);
  // Last, so that Enter never starts a timer for half of a page's name.
  if (key && !known.includes(key)) found.push({ id: "start-new", name: shortKey(key), kind: "Start timer", act: { start: { key } } });
  return found;
}
