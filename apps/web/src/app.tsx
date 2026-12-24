import { useCallback, useMemo, useState, type FormEvent } from "react";
import { Api } from "./api.js";
import { TimesheetPage } from "./timesheet.js";

const TOKEN_KEY = "tymora.token";

export function App() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY));
  const [problem, setProblem] = useState("");
  const api = useMemo(() => (token ? new Api(token) : undefined), [token]);

  const signOut = useCallback((message = "") => {
    localStorage.removeItem(TOKEN_KEY);
    setProblem(message);
    setToken(null);
  }, []);

  if (api) return <TimesheetPage api={api} onSignOut={signOut} />;
  return (
    <Connect
      problem={problem}
      onConnect={(value) => {
        localStorage.setItem(TOKEN_KEY, value);
        setToken(value);
      }}
    />
  );
}

function Connect({ problem, onConnect }: { problem: string; onConnect: (token: string) => void }) {
  const [message, setMessage] = useState(problem);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = String(new FormData(event.currentTarget).get("token")).trim();
    setBusy(true);
    try {
      await new Api(token).review(0, 1);
      onConnect(token);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <main className="connect">
      <h1>Connect to Tymora</h1>
      <p>
        In the Tymora folder on the server, make a device token for this browser, then paste it here. It stays in this browser until you
        disconnect.
      </p>
      <pre>docker compose run --rm tymora device add browser</pre>
      <p className="muted">
        Without Docker: <code>npm run server -- device add browser</code>
      </p>
      <form onSubmit={submit}>
        <label htmlFor="token">Device token</label>
        <input id="token" name="token" type="password" autoComplete="off" required autoFocus />
        {message && (
          <p className="problem" role="alert">
            {message}
          </p>
        )}
        <button className="primary" disabled={busy}>
          Connect
        </button>
      </form>
    </main>
  );
}
