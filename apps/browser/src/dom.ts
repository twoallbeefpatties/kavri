export const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Shows this text, or hides the element without one. Labels come from addresses, so they are only ever set as text. */
export function say(id: string, text: string | undefined) {
  get(id).textContent = text ?? "";
  get(id).hidden = !text;
}
