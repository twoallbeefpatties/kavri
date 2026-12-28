import { get, say } from "./dom.js";
import { readServer } from "@kavri/client/server";
import { ask, type Answer, type Ask, type View } from "./messages.js";
import { holdsRepos, nameOf, originOf, readSite, type Site } from "./sites.js";

const siteForm = get<HTMLFormElement>("add");
const serverForm = get<HTMLFormElement>("connect");
const siteInput = siteForm.elements.namedItem("site") as HTMLInputElement;
const reposInput = siteForm.elements.namedItem("repos") as HTMLSelectElement;
let view: View;

const access = (origin: string) => ({ origins: [origin] });
/** Access is asked for with the site's own scheme, which is not kept. */
const originsOf = (host: string) => [`https://${host}/*`, `http://${host}/*`];

async function allowed(site: Site) {
  const answers = await Promise.all(originsOf(site.host).map((origin) => chrome.permissions.contains(access(origin))));
  return answers.includes(true);
}

/** Gives back access to a site that nothing needs any more. */
async function giveBack(host: string) {
  const used = view.sites.some((site) => site.host === host) || (view.server !== undefined && new URL(view.server).hostname === host);
  // A browser managed by a company can refuse. Nothing is recorded there either way.
  if (!used) await chrome.permissions.remove({ origins: originsOf(host) }).catch(() => false);
}

async function send(message: Ask, problemId: string): Promise<Answer> {
  const answer = await ask(message);
  say(problemId, answer.error);
  await show(answer.view);
  return answer;
}

async function show(next: View) {
  view = next;
  const { server, sites, problem, signingIn, signInProblem } = view;
  get("signing-in").hidden = !signingIn;
  get("connected").hidden = !server || problem === "unauthorized" || !!signingIn;
  serverForm.hidden = !!signingIn || !get("connected").hidden;
  get("server").textContent = server ?? "";
  get("code").textContent = signingIn?.code ?? "";
  if (signInProblem) say("server-problem", signInProblem);
  const address = serverForm.elements.namedItem("url") as HTMLInputElement;
  // Signing in again is to the same server.
  if (server && !address.value) address.value = server;
  get<HTMLInputElement>("automatic").checked = !view.manual;
  for (const key of ["asksGaps", "suggestsTasks"] as const) get<HTMLInputElement>(key).checked = view[key];
  const items = await Promise.all(
    sites.map(async (site) => {
      const name = document.createElement("span");
      name.textContent = nameOf(site);
      const about = document.createElement("small");
      const open = await allowed(site);
      about.textContent = open ? (site.repos ? "The repo a page is in" : "Only this name") : "Not recorded: your browser no longer allows it.";
      if (!open) about.className = "problem";
      name.append(about);
      const button = document.createElement("button");
      button.textContent = "Remove";
      button.ariaLabel = `Remove ${nameOf(site)}`;
      button.onclick = async () => {
        await send({ type: "remove", site }, "site-problem");
        await giveBack(site.host);
      };
      const item = document.createElement("li");
      item.append(name);
      if (!open) {
        const again = document.createElement("button");
        again.textContent = "Allow again";
        again.ariaLabel = `Allow ${nameOf(site)} again`;
        again.onclick = async () => (await allow(`https://${site.host}/*`, "site-problem")) && send({ type: "view" }, "site-problem");
        item.append(again);
      }
      button.className = "quiet";
      item.append(button);
      return item;
    }),
  );
  get("sites").replaceChildren(...items);
}

/** The browser only shows its question right after a click, so nothing may be waited for before this. */
async function allow(origin: string, problemId: string): Promise<boolean> {
  const given = await chrome.permissions.request(access(origin)).catch(() => false);
  if (!given) say(problemId, "Your browser did not allow it, so nothing was changed.");
  return given;
}

/** Keeps a form from being sent twice. */
function onSubmit(form: HTMLFormElement, work: () => Promise<void>) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const button = form.querySelector("button")!;
    button.disabled = true;
    void work().finally(() => (button.disabled = false));
  });
}

onSubmit(serverForm, async () => {
  const { url } = Object.fromEntries(new FormData(serverForm)) as { url: string };
  const server = readServer(url);
  if ("problem" in server) return say("server-problem", `${server.problem}.`);
  const address = new URL(server.url);
  if (!(await allow(originOf(address), "server-problem"))) return;
  const { error } = await send({ type: "signIn", url: server.url }, "server-problem");
  if (error) await giveBack(address.hostname);
});

get("show-page").onclick = () => void chrome.tabs.create({ url: view.signingIn!.page });
get("cancel").onclick = async () => {
  const { url } = view.signingIn!;
  await send({ type: "cancelSignIn" }, "server-problem");
  await giveBack(new URL(url).hostname);
};
// The answer comes while the person is in another tab.
chrome.storage.onChanged.addListener((changes) => {
  if (changes.signIn || changes.signInProblem || changes.server || changes.problem) void ask({ type: "view" }).then((answer) => show(answer.view));
});

get("automatic").onchange = (event) => void send({ type: "switch", key: "manual", on: !(event.target as HTMLInputElement).checked }, "site-problem");
for (const key of ["asksGaps", "suggestsTasks"] as const) {
  get(key).onchange = (event) => void send({ type: "switch", key, on: (event.target as HTMLInputElement).checked }, "site-problem");
}

const NAMES: Record<string, string> = { _execute_action: "Open the popup" };
get("shortcuts").replaceChildren(
  ...(await chrome.commands.getAll()).map(({ name = "", description, shortcut }) => {
    const [item, what, keys] = [document.createElement("li"), document.createElement("span"), document.createElement("kbd")];
    what.textContent = NAMES[name] ?? description ?? name;
    keys.textContent = shortcut || "Not set";
    item.append(what, keys);
    return item;
  }),
);
/** Only Firefox has its own way to open them, and no way to open its pages by address. */
const { openShortcutSettings } = chrome.commands as { openShortcutSettings?: () => Promise<void> };
get("change-shortcuts").onclick = () => void (openShortcutSettings ? openShortcutSettings.call(chrome.commands) : chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

onSubmit(siteForm, async () => {
  const site = readSite(siteInput.value);
  if (!site) return say("site-problem", "Enter a site, such as github.com or github.com/acme.");
  if (!(await allow(site.origin, "site-problem"))) return;
  await send({ type: "add", site: { host: site.host, path: site.path, repos: reposInput.value === "repo" } }, "site-problem");
  siteForm.reset();
});

/** Repos on sites known to have them, and the name of any other. Either can still be chosen. */
function suggestKind() {
  reposInput.value = holdsRepos(readSite(siteInput.value)?.host ?? "github.com") ? "repo" : "site";
}
siteInput.addEventListener("input", suggestKind);

get("disconnect").onclick = async () => {
  const { server } = view;
  await send({ type: "disconnect" }, "server-problem");
  if (server) await giveBack(new URL(server).hostname);
};

if (location.hash.length > 1) {
  siteInput.value = decodeURIComponent(location.hash.slice(1));
  suggestKind();
  siteInput.focus();
}
await show((await ask({ type: "view" })).view);
