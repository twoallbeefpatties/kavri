import { get, say } from "./dom.js";
import { ask, type Answer, type Ask, type View } from "./messages.js";
import { holdsRepos, nameOf, readSite, type Site } from "./sites.js";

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
  const { server, sites, problem } = view;
  get("connected").hidden = !server || problem === "unauthorized";
  serverForm.hidden = !get("connected").hidden;
  get("server").textContent = server ?? "";
  const items = await Promise.all(
    sites.map(async (site) => {
      const name = document.createElement("span");
      name.textContent = nameOf(site);
      const about = document.createElement("small");
      about.textContent = (await allowed(site)) ? (site.repos ? "The repo a page is in" : "Only this name") : "Not recorded: your browser no longer allows it. Add it again.";
      name.append(about);
      const button = document.createElement("button");
      button.textContent = "Remove";
      button.ariaLabel = `Remove ${nameOf(site)}`;
      button.onclick = async () => {
        await send({ type: "remove", site }, "site-problem");
        await giveBack(site.host);
      };
      const item = document.createElement("li");
      item.append(name, button);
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
  const { url, token } = Object.fromEntries(new FormData(serverForm)) as { url: string; token: string };
  const site = readSite(url);
  if (!site) return say("server-problem", "Enter the address of your server, such as https://kavri.example.com.");
  if (!(await allow(site.origin, "server-problem"))) return;
  const address = new URL(url.includes("://") ? url.trim() : `https://${url.trim()}`);
  const { error } = await send({ type: "connect", url: address.origin + site.path, token: token.trim() }, "server-problem");
  if (error) await giveBack(site.host);
  else serverForm.reset();
});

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
