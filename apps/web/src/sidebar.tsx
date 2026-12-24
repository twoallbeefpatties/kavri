import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "./icons.js";
import { PAGES, sidebarOf, type Look } from "./look.js";
import type { Place } from "./use-look.js";

export function Sidebar(props: { place: Place; look: Look; permissions: readonly string[]; onCollapse: (collapsed: boolean) => void; onCustomize: () => void; children: ReactNode }) {
  const { place } = props;
  const { collapsed } = props.look;
  const toggle = collapsed ? "Expand sidebar" : "Collapse sidebar";
  // Names stay in the page for screen readers when only icons show.
  const tip = (name: string) => (collapsed ? name : undefined);
  const pages = useRef<HTMLElement>(null);
  // On a phone the pages are one long row, so bring the open one into view.
  useEffect(() => {
    pages.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [place]);
  return (
    <aside>
      <div className="side-head">
        <p className="brand">
          <img src="/icon.svg" alt="" width="24" height="24" /> <span>Tymora</span>
        </p>
        <button className="icon quiet collapse" aria-label={toggle} title={toggle} onClick={() => props.onCollapse(!collapsed)}>
          <Icon name={collapsed ? "expand" : "collapse"} />
        </button>
      </div>
      <nav ref={pages} className="pages" aria-label="Pages">
        {sidebarOf(props.look, props.permissions).map((group) => (
          <div key={group.name} className="page-group">
            <p>{group.name}</p>
            {group.pages.map((id) => (
              <a key={id} href={`#${id}`} title={tip(PAGES[id].name)} aria-current={place === id ? "page" : undefined}>
                <Icon name={id} /> <span>{PAGES[id].name}</span>
              </a>
            ))}
          </div>
        ))}
        <button className="customize" title={tip("Customize")} onClick={props.onCustomize}>
          <Icon name="customize" /> <span>Customize</span>
        </button>
        <a className="settings-link" href="#settings" title={tip("Settings")} aria-current={place === "settings" ? "page" : undefined}>
          <Icon name="settings" /> <span>Settings</span>
        </a>
      </nav>
      {props.children}
    </aside>
  );
}
