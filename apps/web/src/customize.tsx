import { Icon } from "./icons.js";
import { DEFAULT_LOOK, movePage, neighborOf, PAGES, sidebarOf, SWATCHES, THEMES, type Look, type PageId, type Theme } from "./look.js";
import { Heading } from "./ui.js";

interface LookProps {
  look: Look;
  onChange: (changes: Partial<Look>) => void;
}

export function Appearance({ look, onChange }: LookProps) {
  return (
    <div className="options">
      <div>
        <h3 id="theme-label">Theme</h3>
        <div className="switch" role="group" aria-labelledby="theme-label">
          {(Object.keys(THEMES) as Theme[]).map((theme) => (
            <button key={theme} type="button" aria-pressed={look.theme === theme} onClick={() => onChange({ theme })}>
              {THEMES[theme]}
            </button>
          ))}
        </div>
      </div>
      <ColorChoice name="Buttons" value={look.button} onChange={(button) => onChange({ button })} />
      <ColorChoice
        name="Highlights"
        hint="The timer, the sidebar, and whatever is selected."
        value={look.highlight}
        onChange={(highlight) => onChange({ highlight })}
      />
      <button
        type="button"
        className="link"
        onClick={() =>
          onChange({ theme: DEFAULT_LOOK.theme, button: DEFAULT_LOOK.button, highlight: DEFAULT_LOOK.highlight })
        }
      >
        Reset theme and colors
      </button>
    </div>
  );
}

function ColorChoice(props: { name: string; hint?: string; value: string; onChange: (color: string) => void }) {
  const { name, value } = props;
  const custom = !SWATCHES.some(([, color]) => color === value);
  return (
    <div role="group" aria-label={`${name} color`}>
      {props.hint ? <Heading level="h3" title={name} hint={props.hint} /> : <h3>{name}</h3>}
      <div className="swatches">
        {SWATCHES.map(([label, color]) => (
          <button
            key={color}
            type="button"
            className="swatch"
            style={{ background: color }}
            aria-pressed={value === color}
            aria-label={label}
            title={label}
            onClick={() => props.onChange(color)}
          />
        ))}
        <label className={custom ? "own chosen" : "own"}>
          <input
            type="color"
            value={value}
            aria-label={`Your own color for ${name.toLowerCase()}`}
            onChange={(event) => props.onChange(event.target.value)}
          />
          Your own
        </label>
      </div>
    </div>
  );
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** How weeks look on this person's own pages. */
export function WeekChoice({ look, onChange }: LookProps) {
  return (
    <section className="card">
      <Heading
        title="Week"
        hint="For the Timesheet and Reports. Dashboards, Forecast, and weeks sent for review always go from Monday, so they are the same for everyone. Saved in this browser only."
      />
      <div className="options">
        <div className="fields">
          <label>
            Week starts on
            <select value={look.firstDay} onChange={(event) => onChange({ firstDay: Number(event.target.value) })}>
              {DAYS.map((name, day) => (
                <option key={name} value={day}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div>
          <Heading level="h3" title="Days to show" hint="A work week is Monday to Friday. A weekend day still shows when it has time, so nothing is left out." />
          <div className="switch" role="group" aria-label="Days to show">
            {[false, true].map((workWeek) => (
              <button key={String(workWeek)} type="button" aria-pressed={look.workWeek === workWeek} onClick={() => onChange({ workWeek })}>
                {workWeek ? "Work week" : "Full week"}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export function SidebarChoice({ look, permissions, onChange }: LookProps & { permissions: readonly string[] }) {
  const toggle = (list: readonly PageId[], id: PageId) =>
    list.includes(id) ? list.filter((other) => other !== id) : [...list, id];
  return (
    <div className="options">
      {sidebarOf({ ...look, hidden: [] }, permissions).map((group) => (
      <div key={group.name}>
      <h3>{group.name}</h3>
      <ul className="page-list">
        {group.pages.map((id) => {
          const { name } = PAGES[id];
          const hidden = look.hidden.includes(id);
          const starred = look.starred.includes(id);
          return (
            <li key={id} className={hidden ? "off" : ""}>
              <Icon name={id} />
              <span>{name}</span>
              <button
                type="button"
                className="icon quiet"
                aria-label={`Move ${name} up`}
                disabled={!neighborOf(look, id, -1)}
                onClick={() => onChange({ order: movePage(look, id, -1) })}
              >
                <Icon name="up" />
              </button>
              <button
                type="button"
                className="icon quiet"
                aria-label={`Move ${name} down`}
                disabled={!neighborOf(look, id, 1)}
                onClick={() => onChange({ order: movePage(look, id, 1) })}
              >
                <Icon name="down" />
              </button>
              <button
                type="button"
                className={starred ? "icon quiet starred" : "icon quiet"}
                aria-label={`Star ${name}`}
                aria-pressed={starred}
                onClick={() => onChange({ starred: toggle(look.starred, id) })}
              >
                <Icon name="star" filled={starred} />
              </button>
              <button
                type="button"
                aria-label={`${hidden ? "Show" : "Hide"} ${name}`}
                onClick={() => onChange({ hidden: toggle(look.hidden, id) })}
              >
                {hidden ? "Show" : "Hide"}
              </button>
            </li>
          );
        })}
      </ul>
      </div>
      ))}
      <button
        type="button"
        className="link"
        onClick={() =>
          onChange({ order: DEFAULT_LOOK.order, hidden: DEFAULT_LOOK.hidden, starred: DEFAULT_LOOK.starred })
        }
      >
        Reset sidebar
      </button>
    </div>
  );
}
