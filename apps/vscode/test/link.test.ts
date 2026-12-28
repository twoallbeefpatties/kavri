import { expect, it } from "vitest";
import { readLink } from "../src/link.js";

const query = (url: string) => String(new URLSearchParams({ url }));

it("reads the web app's link, as sent or as VS Code decodes it", () => {
  const link = { url: "https://kavri.example.com" };
  expect(readLink("/connect", query("https://kavri.example.com"))).toEqual(link);
  expect(readLink("/connect", decodeURIComponent(query("https://kavri.example.com/#devices")))).toEqual(link);
  expect(readLink("/connect", query("http://localhost:4170"))).toEqual({ url: "http://localhost:4170" });
});

it("refuses anything else, and an address that is not encrypted", () => {
  expect(readLink("/other", query("https://a.example"))).toBeUndefined();
  for (const url of ["", "kavri", "file:///etc/passwd", "javascript:alert(1)", "https://kavri.example.com@evil.example", "http://kavri.example.com"]) {
    expect(readLink("/connect", query(url))).toBeUndefined();
  }
});
