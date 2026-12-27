import { useCallback, useEffect, useState } from "react";
import { PAGE_IDS, parseLook, styleOf, type Look, type PageId } from "./look.js";

const LOOK_KEY = "kavri.look";
/** From when Kavri was called Tymora. */
const OLD_LOOK_KEY = "tymora.look";

export function applyLook(look: Look) {
  for (const [name, value] of Object.entries(styleOf(look))) document.documentElement.style.setProperty(name, value);
}

export const savedLook = () => parseLook(localStorage.getItem(LOOK_KEY) ?? localStorage.getItem(OLD_LOOK_KEY));

/** The look, kept in step with other tabs. Changes show and save at once. */
export function useLook(): [Look, (changes: Partial<Look>) => void] {
  const [look, setLook] = useState(savedLook);
  useEffect(() => applyLook(look), [look]);
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === LOOK_KEY) setLook(savedLook());
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, []);
  const change = useCallback((changes: Partial<Look>) => {
    const next = { ...savedLook(), ...changes };
    localStorage.setItem(LOOK_KEY, JSON.stringify(next));
    setLook(next);
  }, []);
  return [look, change];
}

export type Place = PageId | "settings" | "profile";

/** An address is a page, or a page and one thing on it, such as `#projects/booking`. */
function placeNow(): Place {
  const name = location.hash.slice(1).split("/")[0];
  return name === "settings" || name === "profile" ? name : (PAGE_IDS.find((id) => id === name) ?? "timesheet");
}

const itemNow = () => location.hash.split("/")[1] ?? "";
/** An entry to point out on the day in the address, as it is written there. */
const markedNow = () => location.hash.split("/")[2] ?? "";

/**
 * The open page, held in the address so that reload, back, and bookmarks work. `moves` counts how often the address
 * was followed, since the same one can be opened again after the page moved on by itself.
 */
export function usePlace(): { place: Place; item: string; marked: string; moves: number } {
  const [place, setPlace] = useState(placeNow);
  const [item, setItem] = useState(itemNow);
  const [marked, setMarked] = useState(markedNow);
  const [moves, setMoves] = useState(0);
  useEffect(() => {
    const follow = () => {
      setPlace(placeNow());
      setItem(itemNow());
      setMarked(markedNow());
      setMoves((count) => count + 1);
      // Tasks open over the board, which should stay where it was.
      if (placeNow() !== "tasks") window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  return { place, item, marked, moves };
}
