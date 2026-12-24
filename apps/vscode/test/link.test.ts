import { expect, it } from "vitest";
import { readLink } from "../src/link.js";

const code = "c".repeat(43);
const query = (url: string, value = code) => String(new URLSearchParams({ url, code: value }));

it("reads the web app's link, as sent or as VS Code decodes it", () => {
  const link = { url: "https://kavri.example.com", code };
  expect(readLink("/connect", query("https://kavri.example.com"))).toEqual(link);
  expect(readLink("/connect", decodeURIComponent(query("https://kavri.example.com/#devices")))).toEqual(link);
  expect(readLink("/connect", query("http://localhost:4170"))).toEqual({ url: "http://localhost:4170", code });
});

it("refuses anything else", () => {
  expect(readLink("/other", query("https://a.example"))).toBeUndefined();
  for (const url of ["", "kavri", "file:///etc/passwd", "javascript:alert(1)", "https://kavri.example.com@evil.example"]) expect(readLink("/connect", query(url))).toBeUndefined();
  for (const value of ["", "short", `${code}/../x`]) expect(readLink("/connect", query("https://a.example", value))).toBeUndefined();
});
