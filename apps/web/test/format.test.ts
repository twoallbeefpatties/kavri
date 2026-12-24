import { expect, it } from "vitest";
import { agoText, initialsOf } from "../src/format.js";

it("makes initials from the first and last name", () => {
  const names = ["Zach", "Mary Ann Lee", "  ana  duarte ", "", "Émile Zola"];
  expect(names.map(initialsOf)).toEqual(["Z", "ML", "AD", "", "ÉZ"]);
});

it("says how long ago in the largest unit that fits", () => {
  const minutes = (count: number) => agoText(0, count * 60_000);
  expect([1, 5, 60, 180].map(minutes)).toEqual(["just now", "5 minutes ago", "1 hour ago", "3 hours ago"]);
});
