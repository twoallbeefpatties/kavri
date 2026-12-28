import { expect, it } from "vitest";
import css from "../src/style.css?raw";

/** Values of a property that are neither from the list at the top of the file nor allowed as they are. */
const strays = (property: string, allowed: RegExp) =>
  [...css.matchAll(new RegExp(`(?<![\\w-])${property}: ([^;]+);`, "g"))].filter(([, value]) => !value!.split(" ").every((part) => allowed.test(part))).map(([line]) => line);

it("takes every distance and corner from the same few", () => {
  expect(css).toContain("--gap-xs:");
  expect(strays("gap", /^(0|[1-3]px|var\(--gap-\w+\))$/)).toEqual([]);
  expect(strays("border-radius", /^(0|50%|var\(--round-\w+\))$/)).toEqual([]);
});
