import type { FromPage } from "../messages.js";

declare function acquireVsCodeApi(): { postMessage(message: FromPage): void };
const api = acquireVsCodeApi();

export const send = (message: FromPage) => api.postMessage(message);

export function get<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** Labels can come from other devices, so they are only ever set as text. */
export function setText(id: string, text: string) {
  const element = get(id);
  if (element.textContent !== text) element.textContent = text;
}

export function onClick(id: string, command: string) {
  get(id).addEventListener("click", () => send({ type: "command", command }));
}
