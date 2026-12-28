import type { DatabaseSync } from "node:sqlite";

/** A repo's name on one device, and the ID of its first commit, which stays the same wherever the repo is copied. */
export interface RepoId {
  key: string;
  firstCommit: string;
}
/** Names of what is probably one repo. With a project, it already holds that repo under another name. */
export interface RepoMatch {
  repos: string[];
  projectId: string | null;
}

/** A folder's name says little: two people, or two folders, can both have a `local/app`. */
const isLocal = (key: string) => key.startsWith("local/");

/** Notices one repo recorded under several names. Only ever suggests, since a fork starts from the same commit. */
export class Repos {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Safe to repeat. Names the person chose to keep apart stay so. */
  save(person: string, repos: readonly RepoId[]) {
    const add = this.#db.prepare("INSERT OR IGNORE INTO repo_ids (user_id, context_key, first_commit) VALUES (?, ?, ?)");
    for (const { key, firstCommit } of repos) add.run(person, key, firstCommit);
  }

  of(person: string): RepoId[] {
    return this.#db
      .prepare("SELECT context_key, first_commit FROM repo_ids WHERE user_id = ? ORDER BY context_key, first_commit")
      .all(person)
      .map((row) => ({ key: String(row.context_key), firstCommit: String(row.first_commit) }));
  }

  /** Names come only from this person's own devices. Projects can be hidden from them, so the route leaves those out. */
  matches(person: string): RepoMatch[] {
    const loose = this.#db
      .prepare(
        `SELECT context_key, first_commit,
           (SELECT COUNT(*) FROM repo_ids AS same WHERE same.user_id = repo_ids.user_id AND same.context_key = repo_ids.context_key) AS ids
         FROM repo_ids WHERE user_id = ? AND kept_apart = 0 AND context_key NOT IN (SELECT context_key FROM repo_rules)
         ORDER BY context_key LIKE 'local/%', context_key`,
      )
      .all(person)
      // One folder name used for several repos cannot belong to one of them.
      .filter((row) => !isLocal(String(row.context_key)) || row.ids === 1);
    const groups = new Map<string, string[]>();
    for (const row of loose) {
      const commit = String(row.first_commit);
      groups.set(commit, [...(groups.get(commit) ?? []), String(row.context_key)]);
    }
    const holding = this.#db.prepare(
      `SELECT DISTINCT projects.id FROM repo_ids JOIN repo_rules USING (context_key) JOIN projects ON projects.id = repo_rules.project_id
       WHERE first_commit = ? AND archived_at IS NULL AND (context_key NOT LIKE 'local/%' OR user_id = ?)`,
    );
    return [...groups].flatMap(([commit, repos]) => {
      const projects = holding.all(commit, person).map(({ id }) => String(id));
      // Someone already split this repo over several projects, so there is no one answer.
      if (projects.length > 1 || (projects.length === 0 && repos.length < 2)) return [];
      return [{ repos, projectId: projects[0] ?? null }];
    });
  }

  /** The person says these are not the same, so they are not suggested again. */
  keepApart(person: string, repos: readonly string[]) {
    const keep = this.#db.prepare("UPDATE repo_ids SET kept_apart = 1 WHERE user_id = ? AND context_key = ?");
    for (const key of repos) keep.run(person, key);
  }

  /** After deleting time for good, the name of a repo with nothing left must not stay behind here. */
  forgetUnused(person: string) {
    this.#db
      .prepare(
        `DELETE FROM repo_ids WHERE user_id = ?
         AND NOT EXISTS (SELECT 1 FROM entries WHERE entries.user_id = repo_ids.user_id AND entries.context_key = repo_ids.context_key)
         AND NOT EXISTS (SELECT 1 FROM events JOIN devices ON devices.id = device_id WHERE devices.user_id = repo_ids.user_id AND events.context_key = repo_ids.context_key)
         AND NOT EXISTS (SELECT 1 FROM marks JOIN devices ON devices.id = device_id WHERE devices.user_id = repo_ids.user_id AND marks.context_key = repo_ids.context_key)`,
      )
      .run(person);
  }
}
