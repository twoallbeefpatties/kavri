import { parentPort, workerData } from "node:worker_threads";
import { meetingsBetween, parseCalendar } from "./calendar.js";

// Runs apart from the server, which stops it when it takes too long. Says only whether it worked, never what was wrong.
const { text, from, to, timeZone } = workerData as { text: string; from: number; to: number; timeZone: string };
try {
  parentPort!.postMessage(meetingsBetween(parseCalendar(text), from, to, timeZone));
} catch {
  parentPort!.postMessage(undefined);
}
