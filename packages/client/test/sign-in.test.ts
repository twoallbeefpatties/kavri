import { expect, it } from "vitest";
import { isPrivate, readServer } from "../src/server.js";

it("only takes addresses that keep what is sent private", () => {
  for (const url of ["https://kavri.example.com", "http://localhost:4170", "http://127.0.0.1:4170", "http://[::1]:4170"]) expect(isPrivate(url)).toBe(true);
  for (const url of ["http://kavri.example.com", "http://192.168.1.5:4170", "http://localhost.evil.example", "http://127.evil.example", "ftp://localhost", "kavri"]) expect(isPrivate(url)).toBe(false);
});

it("reads an address as someone types it", () => {
  expect(readServer(" kavri.example.com ")).toEqual({ url: "https://kavri.example.com" });
  expect(readServer("https://example.com/kavri/#timesheet")).toEqual({ url: "https://example.com/kavri" });
  expect(readServer("http://127.0.0.1:4170/")).toEqual({ url: "http://127.0.0.1:4170" });
  for (const text of ["", "http://kavri.example.com", "ftp://a.example", "https://ann:secret@a.example"]) expect(readServer(text)).toHaveProperty("problem");
});
