import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { dist } from "../../engine/engine";
import type { GameState, GameEvent, Action } from "../../engine/types";
import "./App.css";

type StateRes = {
  game: GameState;
  resolution: number;
  nextResolveAt: number;
  status: "open" | "started" | "finished";
  finishedAt: number | null;
  endedEarly: boolean;     // host stopped the match before it was won
  winner: string | null;   // tank name of the last survivor, once the match ends
};
type QueuedAction = { id: number; action: Action; submittedAt: string };
type RecapRes = {
  resolution: number;
  events: { resolution: number; at: string; event: GameEvent }[];
  names: Record<string, string>;
};
type Mode = "move" | "shoot" | "gift";
type View =
  | "landing"
  | "login"
  | "lobby-dashboard"
  | "lobby-browser"
  | "lobby-room"
  | "game"
  | "spectator";

const COLORS = ["#4f8cff", "#ff5d73", "#3ecf8e", "#f5b83d", "#b779ff", "#ff8a4c"];

const RULES_TEXT = `Tank Turn Tactics – How to Play

Objective
Destroy enemy tanks or be the last tank standing. Each tank starts with 3 HP and 3 AP.

Turns
The game resolves in rounds (tick-based). On each resolution, every player's queued actions are executed in priority order: Player 1's first action, then Player 2's first action, etc., then Player 1's second action, and so on.

Actions
• Move: Move your tank one tile (diagonals count as 1). Costs 1 AP.
• Shoot: Fire at a tank within range (2 tiles). Costs 1 AP. Reduces target's HP by 1.
• Gift: Transfer AP to another tank within range. Costs the gifted amount of AP.

AP
You gain AP each resolution. Unspent AP carries over. You cannot queue more actions than your projected AP allows.

Tanks
Tanks are identified by name and priority number. When you join with a name that already exists, you take control of that tank instead of creating a duplicate.

Lobbies
• Create a lobby to set match settings (resolution interval, starting HP, AP per resolution, etc.) and choose public or private.
• The lobby owner can change the resolution time, grid size, and AP per resolution from the Options button until the match starts.
• Public lobbies appear in the lobby browser; private lobbies require a code to join.
• The lobby owner can start the match when 4 or more players are present.
• The lobby owner can add bots to fill a lobby for testing. Bots never move, shoot, or gift; they just sit on the board.
• The lobby owner can also end a running match early from the game screen. No winner is recorded in that case.
• Started public lobbies can be spectated but not joined.

Good luck, commander.`;

// NOTE: the method defaults to GET when no body is sent, so POST-only endpoints
// that take no body (join / start) must pass "POST" explicitly as the 4th arg.
async function api<T>(path: string, token?: string, body?: unknown, method: "GET" | "POST" | "PATCH" | "DELETE" = body ? "POST" : "GET"): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

const cost = (a: Action) => (a.type === "gift" ? a.amount : 1);

function countdown(ms: number) {
  if (ms <= 0) return "any moment now";
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
}

// Compact duration for settings copy, e.g. 300000 -> "5m", 90000 -> "1m 30s".
function duration(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [d ? `${d}d` : "", h ? `${h}h` : "", m ? `${m}m` : "", s || (!d && !h && !m) ? `${s}s` : ""]
    .filter(Boolean).join(" ");
}

// Resolution time is entered as a count plus one of these units.
type IntervalUnit = "minutes" | "hours" | "days";
const UNIT_MS: Record<IntervalUnit, number> = {
  minutes: 60_000,
  hours: 60 * 60_000,
  days: 24 * 60 * 60_000,
};
const MIN_RESOLUTION_MS = 30_000;              // mirrors the server bounds
const MAX_RESOLUTION_MS = 7 * UNIT_MS.days;

// Pick the largest unit that divides the stored interval exactly, so reopening
// the options panel shows "5 minutes" rather than "300 minutes".
function splitInterval(ms: number): { value: number; unit: IntervalUnit } {
  for (const unit of ["days", "hours", "minutes"] as IntervalUnit[]) {
    const unitMs = UNIT_MS[unit];
    if (ms >= unitMs && ms % unitMs === 0) return { value: ms / unitMs, unit };
  }
  return { value: Math.max(1, Math.round(ms / UNIT_MS.minutes)), unit: "minutes" };
}

export default function App() {
  const [userToken, setUserToken] = useState(() => localStorage.getItem("ttt-user-token") ?? "");
  const [view, setView] = useState<View>(() => (userToken ? "lobby-dashboard" : "landing"));
  const [showRules, setShowRules] = useState(false);
  const [authError, setAuthError] = useState("");
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  const [lobbies, setLobbies] = useState<Array<{id:string; name:string; code:string; playerCount:number; isPublic:boolean}>>([]);
  const [lobbyError, setLobbyError] = useState("");
  const [createLobbyName, setCreateLobbyName] = useState("");
  const [createLobbyPublic, setCreateLobbyPublic] = useState(true);
  const [joinCode, setJoinCode] = useState("");
  const [lobbyId, setLobbyId] = useState("");
  const [lobby, setLobby] = useState<any>(null);
  const [lobbyRefreshError, setLobbyRefreshError] = useState("");
  const [showOptions, setShowOptions] = useState(false);
  const [optionsError, setOptionsError] = useState("");
  const [optIntervalValue, setOptIntervalValue] = useState(5);        // resolution time amount
  const [optIntervalUnit, setOptIntervalUnit] = useState<IntervalUnit>("minutes");
  const [optWidth, setOptWidth] = useState(12);
  const [optHeight, setOptHeight] = useState(12);
  const [optAp, setOptAp] = useState(1);
  const [gameId, setGameId] = useState("");
  const [state, setState] = useState<StateRes | null>(null);
  const [seen, setSeen] = useState(() => Number(localStorage.getItem("ttt-seen") ?? 0));
  const [myId, setMyId] = useState("");
  const [queue, setQueue] = useState<QueuedAction[]>([]);
  const [isHost, setIsHost] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [recap, setRecap] = useState<RecapRes | null>(null);
  const [mode, setMode] = useState<Mode>("move");
  const [amount, setAmount] = useState(1);
  const [hint, setHint] = useState("Choose an action, then click the board.");
  const [now, setNow] = useState(Date.now());

  const logout = useCallback(() => {
    localStorage.removeItem("ttt-user-token");
    localStorage.removeItem("ttt-seen");
    setUserToken(""); setView("landing"); setLobbyId(""); setGameId("");
    setLobby(null); setState(null); setQueue([]); setRecap(null); setMyId("");
    setIsHost(false); setConfirmEnd(false);
  }, []);

  const refreshLobbies = useCallback(async () => {
    if (!userToken) return;
    try {
      const data = await api<{lobbies: any[]}>("/api/lobbies", userToken);
      setLobbies(data.lobbies);
    } catch (e) {
      setLobbyError((e as Error).message);
    }
  }, [userToken]);

  // `id` lets callers load a game immediately after the id is known, instead of
  // waiting for the next poll tick.
  const refreshGame = useCallback(async (id: string = gameId) => {
    if (!id) return;
    try {
      const s = await api<StateRes>(`/api/state?gameId=${encodeURIComponent(id)}`);
      setState(s);
      if (!userToken) return;
      const me = await api<{tankId: string; queue: QueuedAction[]; isHost: boolean}>(`/api/me?gameId=${encodeURIComponent(id)}`, userToken);
      setMyId(me.tankId);
      setQueue(me.queue);
      setIsHost(me.isHost);
      setRecap(await api<RecapRes>(`/api/recap?gameId=${encodeURIComponent(id)}&since=${seen}`, userToken));
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === "not authenticated") logout(); else setHint(msg);
    }
  }, [gameId, userToken, seen, logout]);

  const refreshLobby = useCallback(async () => {
    if (!lobbyId || !userToken) return;
    try {
      const data = await api<{lobby: any}>(`/api/lobbies/${lobbyId}`, userToken);
      setLobby(data.lobby);
      setLobbyRefreshError("");
      if (data.lobby.status === "started" && data.lobby.gameId && !gameId) {
        setGameId(data.lobby.gameId);
        setView("game");
        refreshGame(data.lobby.gameId);
      }
    } catch (e) {
      setLobbyRefreshError((e as Error).message);
    }
  }, [lobbyId, userToken, gameId, refreshGame]);

  useEffect(() => {
    if (!userToken) return;
    const id = setInterval(() => {
      if (view === "lobby-dashboard") refreshLobbies();
      if (view === "lobby-room") refreshLobby();
      if (view === "game" || view === "spectator") refreshGame();
    }, 10_000);
    return () => clearInterval(id);
  }, [userToken, view, refreshLobbies, refreshLobby, refreshGame]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  async function handleRegister() {
    try {
      const { token, username } = await api<{token: string; username: string}>("/api/register", undefined, { username: loginUsername, password: loginPassword });
      localStorage.setItem("ttt-user-token", token);
      localStorage.setItem("ttt-username", username);
      setUserToken(token);
      setView("lobby-dashboard");
      setAuthError("");
      refreshLobbies();
    } catch (e) {
      setAuthError((e as Error).message);
    }
  }

  async function handleLogin() {
    try {
      const { token, username } = await api<{token: string; username: string}>("/api/login", undefined, { username: loginUsername, password: loginPassword });
      localStorage.setItem("ttt-user-token", token);
      localStorage.setItem("ttt-username", username);
      setUserToken(token);
      setView("lobby-dashboard");
      setAuthError("");
      refreshLobbies();
    } catch (e) {
      setAuthError((e as Error).message);
    }
  }

  async function handleCreateLobby() {
    try {
      const data = await api<{lobby: any}>("/api/lobbies", userToken, {
        name: createLobbyName || undefined,
        isPublic: createLobbyPublic,
        settings: {
          resolveIntervalMs: 5 * 60 * 1000,
          startingHP: 3,
          apPerResolution: 1,
          range: 2,
          boardWidth: 12,
          boardHeight: 12,
        },
      });
      setLobbyId(data.lobby.id);
      setLobby(data.lobby);
      setView("lobby-room");
    } catch (e) {
      setLobbyError((e as Error).message);
    }
  }

  async function handleJoinLobby(id: string) {
    try {
      const data = await api<{lobby: any}>(`/api/lobbies/${id}/join`, userToken, undefined, "POST");
      setLobbyId(id);
      setLobby(data.lobby);
      setLobbyError("");
      setView("lobby-room");
    } catch (e) {
      setLobbyError((e as Error).message);
    }
  }

  async function handleJoinPrivateLobby() {
    try {
      const data = await api<{lobby: any}>("/api/lobbies/join-by-code", userToken, { code: joinCode.trim() });
      setLobbyId(data.lobby.id);
      setLobby(data.lobby);
      setView("lobby-room");
    } catch (e) {
      setLobbyError((e as Error).message);
    }
  }

  async function handleStartMatch() {
    if (!lobbyId) return;
    try {
      setLobbyError("");
      const data = await api<{gameId: string; lobby: any}>(`/api/lobbies/${lobbyId}/start`, userToken, undefined, "POST");
      setGameId(data.gameId);
      setLobby(data.lobby);
      setView("game");
      refreshGame(data.gameId);
    } catch (e) {
      setLobbyError((e as Error).message);
    }
  }

  // Host-only: edit the match settings before the match starts.
  function openOptions() {
    const s = lobby?.settings ?? {};
    const interval = splitInterval(s.resolveIntervalMs ?? 300_000);
    setOptIntervalValue(interval.value);
    setOptIntervalUnit(interval.unit);
    setOptWidth(s.boardWidth ?? 12);
    setOptHeight(s.boardHeight ?? 12);
    setOptAp(s.apPerResolution ?? 1);
    setOptionsError("");
    setShowOptions(true);
  }

  async function handleSaveOptions() {
    if (!lobbyId) return;
    if (!Number.isInteger(optIntervalValue) || optIntervalValue < 1)
      return setOptionsError(`Resolution time must be a whole number of ${optIntervalUnit}.`);
    const resolveIntervalMs = optIntervalValue * UNIT_MS[optIntervalUnit];
    // Mirrors the server bounds so the player gets the message instantly.
    if (resolveIntervalMs < MIN_RESOLUTION_MS || resolveIntervalMs > MAX_RESOLUTION_MS)
      return setOptionsError(`Resolution time must be between 30 seconds and ${duration(MAX_RESOLUTION_MS)}.`);
    if (!Number.isInteger(optWidth) || optWidth < 6 || optWidth > 24)
      return setOptionsError("Grid width must be a whole number between 6 and 24.");
    if (!Number.isInteger(optHeight) || optHeight < 6 || optHeight > 24)
      return setOptionsError("Grid height must be a whole number between 6 and 24.");
    if (!Number.isInteger(optAp) || optAp < 1 || optAp > 10)
      return setOptionsError("AP per resolution must be a whole number between 1 and 10.");
    try {
      const data = await api<{lobby: any}>(`/api/lobbies/${lobbyId}/settings`, userToken, {
        settings: { resolveIntervalMs, boardWidth: optWidth, boardHeight: optHeight, apPerResolution: optAp },
      }, "PATCH");
      setLobby(data.lobby);
      setOptionsError("");
      setShowOptions(false);
    } catch (e) {
      setOptionsError((e as Error).message);
    }
  }

  // Host-only testing helpers: bots join as players but never queue actions.
  async function handleAddBot() {
    if (!lobbyId) return;
    try {
      setLobbyError("");
      const data = await api<{lobby: any}>(`/api/lobbies/${lobbyId}/bots`, userToken, undefined, "POST");
      setLobby(data.lobby);
    } catch (e) {
      setLobbyError((e as Error).message);
    }
  }

  async function handleRemoveBot(name: string) {
    if (!lobbyId) return;
    try {
      setLobbyError("");
      const data = await api<{lobby: any}>(`/api/lobbies/${lobbyId}/bots/${encodeURIComponent(name)}`, userToken, undefined, "DELETE");
      setLobby(data.lobby);
    } catch (e) {
      setLobbyError((e as Error).message);
    }
  }

  async function queueAction(body: object, message: string) {
    if (!gameId || !userToken) return;
    try {
      await api("/api/actions", userToken, { gameId, ...body });
      setHint(message);
      refreshGame();
    } catch (e) {
      setHint((e as Error).message);
    }
  }

  async function removeQueueAction(id: number) {
    if (!gameId || !userToken) return;
    try {
      await fetch(`/api/actions/${id}?gameId=${encodeURIComponent(gameId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${userToken}` },
      });
      refreshGame();
    } catch (e) {
      setHint((e as Error).message);
    }
  }

  function markRead() {
    if (!state) return;
    localStorage.setItem("ttt-seen", String(state.resolution));
    setSeen(state.resolution);
  }

  // Host-only: stop the match immediately instead of waiting for a last tank.
  async function handleEndMatch() {
    if (!gameId || !userToken) return;
    try {
      await api(`/api/games/${encodeURIComponent(gameId)}/finish`, userToken, undefined, "POST");
      setConfirmEnd(false);
      setHint("Match ended. The final board is now visible to everyone.");
      refreshGame();
    } catch (e) {
      setHint((e as Error).message);
    }
  }

  const mine = state?.game.tanks[myId];
  const tanks = state ? Object.values(state.game.tanks) : [];
  const names = Object.fromEntries(tanks.map(t => [t.id, t.name]));
  const n = (id: string) => names[id] ?? recap?.names[id] ?? id;
  const colorOf = (id: string) => COLORS[Object.keys(state?.game.tanks ?? {}).indexOf(id) % COLORS.length];

  let px = mine?.x ?? 0, py = mine?.y ?? 0;
  const ghosts = new Map<string, number>();
  const targeted = new Set<string>();
  let step = 0;
  for (const q of queue) {
    if (q.action.type === "move") {
      px += q.action.dx; py += q.action.dy;
      ghosts.set(`${px},${py}`, ++step);
    } else {
      targeted.add(q.action.targetId);
    }
  }
  const projectedAp = mine ? mine.ap - queue.reduce((sum, q) => sum + cost(q.action), 0) : 0;

  function handleTileClick(x: number, y: number) {
    if (!mine) return;
    const tankHere = tanks.find(t => t.hp > 0 && t.x === x && t.y === y);

    if (mode === "move") {
      const dx = x - px, dy = y - py;
      if (dx === 0 && dy === 0) return setHint("You're already planning to be there.");
      if (tankHere && tankHere.id !== myId) return setHint("That tile is occupied right now.");
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1)
        return setHint("Each move is one tile (diagonals count). Queue several for longer trips.");
      if (projectedAp < 1) return setHint("You'd be out of AP.");
      return queueAction({ type: "move", dx, dy }, `Queued: move to (${x}, ${y}). It happens at the next resolution.`);
    }

    if (!tankHere || tankHere.id === myId) return setHint("Click another tank to target it.");
    if (dist({ x: px, y: py }, tankHere) > mine!.range)
      return setHint(`${tankHere.name} looks out of range from where you'll be.`);
    if (mode === "shoot") {
      if (projectedAp < 1) return setHint("You'd be out of AP.");
      return queueAction({ type: "shoot", targetId: tankHere.id }, `Queued: shoot ${tankHere.name}.`);
    }
    if (!Number.isInteger(amount) || amount < 1) return setHint("Enter a whole number of AP to gift.");
    if (amount > projectedAp) return setHint("You don't have that much AP left after your queue.");
    queueAction({ type: "gift", targetId: tankHere.id, amount }, `Queued: gift ${amount} AP to ${tankHere.name}.`);
  }

  // ---------- views ----------

  // Landing
  if (view === "landing") {
    return (
      <div className="app landing">
        <div className="landing-card">
          <img src="/logo_banner.jpg" alt="Tank Turn Tactics" className="logo" />
          <button className="btn" onClick={() => setView("login")}>Play</button>
          <button className="btn link" onClick={() => setShowRules(true)}>How to Play</button>
        </div>
        {showRules && (
          <div className="modal" onClick={() => setShowRules(false)}>
            <div className="modal-card" onClick={e => e.stopPropagation()}>
              <h2>How to Play</h2>
              <div className="rules-text">{RULES_TEXT.split("\n").map((line, i) => <p key={i}>{line}</p>)}</div>
              <button className="btn" onClick={() => setShowRules(false)}>Close</button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Login / Register
  if (view === "login") {
    return (
      <div className="app login">
        <div className="auth-card">
          <h1>Welcome Back</h1>
          <input placeholder="Username" value={loginUsername} onChange={e => setLoginUsername(e.target.value)} />
          <input type="password" placeholder="Password" value={loginPassword} onChange={e => setLoginPassword(e.target.value)} />
          {authError && <p className="error">{authError}</p>}
          <button className="btn" onClick={handleLogin}>Log In</button>
          <button className="btn link" onClick={handleRegister}>Register</button>
          <button className="btn link" onClick={() => setView("landing")}>Back</button>
        </div>
      </div>
    );
  }

  // Lobby Dashboard
  if (view === "lobby-dashboard") {
    return (
      <div className="app">
        <div className="dashboard">
          <h1>Lobbies</h1>
          <button className="btn" onClick={() => setView("lobby-browser")}>Join Lobby</button>
          <div className="create-card">
            <h2>Create Lobby</h2>
            <input placeholder="Lobby name" value={createLobbyName} onChange={e => setCreateLobbyName(e.target.value)} />
            <label>
              <input type="checkbox" checked={createLobbyPublic} onChange={e => setCreateLobbyPublic(e.target.checked)} /> Public
            </label>
            {lobbyError && <p className="error">{lobbyError}</p>}
            <button className="btn" onClick={handleCreateLobby}>Create</button>
          </div>
          <button className="btn link" onClick={logout}>Log Out</button>
        </div>
      </div>
    );
  }
  // Lobby Browser
  if (view === "lobby-browser") {
    return (
      <div className="app">
        <div className="dashboard">
          <h1>Join Lobby</h1>
          <p className="muted">Public lobbies</p>
          {lobbies.length === 0 ? <p className="muted">No open public lobbies.</p> : (
            <div className="lobby-list">
              {lobbies.map(l => (
                <div key={l.id} className="lobby-row">
                  <span>{l.name}</span>
                  <span>({l.playerCount} players)</span>
                  <button className="btn" onClick={() => handleJoinLobby(l.id)}>Join</button>
                </div>
              ))}
            </div>
          )}
          <div className="create-card">
            <h2>Join Private Lobby</h2>
            <input placeholder="Lobby code" value={joinCode} onChange={e => setJoinCode(e.target.value)} />
            {lobbyError && <p className="error">{lobbyError}</p>}
            <button className="btn" onClick={handleJoinPrivateLobby}>Join by Code</button>
          </div>
          <button className="btn link" onClick={() => setView("lobby-dashboard")}>Back</button>
        </div>
      </div>
    );
  }
  // Lobby Room
  if (view === "lobby-room" && lobby) {
    const username = localStorage.getItem("ttt-username") || "";
    const isOwner = lobby.ownerId === username;
    const canStart = isOwner && lobby.players.length >= 4 && lobby.status === "open";
    const s = lobby.settings ?? {};   // older saves may predate settings
    return (
      <div className="app">
        <div className="dashboard">
          <h1>Lobby: {lobby.name}</h1>
          <p>Code: <strong>{lobby.code}</strong></p>
          <p>Type: {lobby.isPublic ? "Public" : "Private"}</p>
          <p>Status: {lobby.status}</p>
          <p className="muted settings-summary">
            Resolves every {duration(s.resolveIntervalMs ?? 300_000)} · Grid {s.boardWidth ?? 12}×{s.boardHeight ?? 12}
            {" · "}+{s.apPerResolution ?? 1} AP per resolution
          </p>
          {isOwner && lobby.status === "open" && (
            <button className="btn" onClick={openOptions}>Options</button>
          )}
          <h3>Players ({lobby.players.length})</h3>
          <ul className="player-list">
            {lobby.players.map((p: any) => (
              <li key={p.username}>
                <span>{p.username}{p.username === lobby.ownerId ? " (owner)" : ""}{p.isBot ? " (bot)" : ""}</span>
                {p.isBot && isOwner && lobby.status === "open" && (
                  <button className="link" onClick={() => handleRemoveBot(p.username)}>Remove</button>
                )}
              </li>
            ))}
          </ul>
          {isOwner && lobby.status === "open" && (
            <button className="btn" onClick={handleAddBot}>Add Bot</button>
          )}
          {lobby.status === "open" && (
            <div>
              {canStart ? (
                <button className="btn" onClick={handleStartMatch} disabled={lobby.players.length < 4}>
                  Start Match ({lobby.players.length}/4)
                </button>
              ) : (
                <p className="muted">Wait for 4+ players to start (owner only). You can add bots to fill the lobby.</p>
              )}
            </div>
          )}
          {(lobbyError || lobbyRefreshError) && (
            <p className="error">{lobbyError || lobbyRefreshError}</p>
          )}
          {lobby.status === "finished" && lobby.gameId && (
            <button className="btn" onClick={() => { setGameId(lobby.gameId); refreshGame(lobby.gameId); setView("game"); }}>View Final Board</button>
          )}
          <button className="btn link" onClick={() => { setView("lobby-dashboard"); setLobbyId(""); setLobby(null); }}>Leave Lobby</button>
          <button className="btn link" onClick={logout}>Log Out</button>
          {showOptions && (
            <div className="modal" onClick={() => setShowOptions(false)}>
              <div className="modal-card" onClick={e => e.stopPropagation()}>
                <h2>Match Options</h2>
                <p className="muted options-note">Only the host can change these, and only before the match starts.</p>
                <label className="option-field">
                  Resolution time
                  <span className="option-inputs">
                    <input type="number" min={1} step={1}
                      max={Math.floor(MAX_RESOLUTION_MS / UNIT_MS[optIntervalUnit])}
                      value={optIntervalValue} onChange={e => setOptIntervalValue(Number(e.target.value))} />
                    <select value={optIntervalUnit} onChange={e => setOptIntervalUnit(e.target.value as IntervalUnit)}>
                      <option value="minutes">minutes</option>
                      <option value="hours">hours</option>
                      <option value="days">days</option>
                    </select>
                  </span>
                </label>
                <p className="muted options-hint">
                  Actions resolve every {duration(optIntervalValue * UNIT_MS[optIntervalUnit])} (max {duration(MAX_RESOLUTION_MS)}).
                </p>
                <label className="option-field">
                  Grid width
                  <input type="number" min={6} max={24}
                    value={optWidth} onChange={e => setOptWidth(Number(e.target.value))} />
                </label>
                <label className="option-field">
                  Grid height
                  <input type="number" min={6} max={24}
                    value={optHeight} onChange={e => setOptHeight(Number(e.target.value))} />
                </label>
                <label className="option-field">
                  AP per resolution
                  <input type="number" min={1} max={10}
                    value={optAp} onChange={e => setOptAp(Number(e.target.value))} />
                </label>
                {optionsError && <p className="error">{optionsError}</p>}
                <div className="modal-actions">
                  <button className="btn" onClick={handleSaveOptions}>Save</button>
                  <button className="btn link" onClick={() => setShowOptions(false)}>Cancel</button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Game / Spectator
  if ((view === "game" || view === "spectator") && state) {
    const isSpectator = view === "spectator" || !userToken || !myId;
    const finished = state.status === "finished";
    const boardLocked = isSpectator || finished;
    const tiles = [];
    for (let y = 0; y < state.game.height; y++) {
      for (let x = 0; x < state.game.width; x++) {
        const tank = tanks.find(t => t.hp > 0 && t.x === x && t.y === y);
        const inRange = mine && dist({ x: px, y: py }, { x, y }) <= mine.range && !(x === px && y === py);
        const ghost = ghosts.get(`${x},${y}`);
        tiles.push(
          <div key={`${x},${y}`} className={"tile" + (inRange ? " in-range" : "")} onClick={() => boardLocked ? undefined : handleTileClick(x, y)}>
            {ghost && <div className="ghost">{ghost}</div>}
            {tank && (
              <div className={"tank" + (tank.id === myId ? " mine" : "") + (targeted.has(tank.id) ? " targeted" : "")} style={{ background: colorOf(tank.id) }}>
                <span className="label">{tank.name[0]}</span>
                <span className="pips">{Array.from({ length: tank.hp }, (_, i) => <i key={i} />)}</span>
              </div>
            )}
          </div>
        );
      }
    }

    return (
      <div className="app">
        <div className="board" style={{ "--cols": state.game.width } as CSSProperties}>{tiles}</div>
        <aside className="hud">
          <h2>{mine?.name ?? "Spectator"} {mine ? `#${mine.playerNumber}` : ""}{mine && mine.hp <= 0 && " (destroyed)"}</h2>
          {finished && (
            <p className="timer">
              {state.endedEarly
                ? "Match over — the host ended it early."
                : state.winner ? `Match over — ${state.winner} wins!` : "Match over — nobody left standing."}
            </p>
          )}
          {isHost && !finished && (
            <div className="end-match">
              {confirmEnd ? (
                <>
                  <p className="error">End the match for everyone? This can't be undone.</p>
                  <button className="danger" onClick={handleEndMatch}>Yes, end now</button>
                  <button className="link" onClick={() => setConfirmEnd(false)}>Cancel</button>
                </>
              ) : (
                <button className="danger" onClick={() => setConfirmEnd(true)}>End Now</button>
              )}
            </div>
          )}
          {!isSpectator && mine && (
            <>
              <p>HP {mine.hp} · AP {mine.ap} · Range {mine.range}</p>
              {!finished && (
                <>
                  <p className="muted">After your queue: AP {projectedAp}</p>
                  <p className="timer">Next resolution in {countdown(state.nextResolveAt - now)}</p>
                  <div className="modes">
                    {(["move", "shoot", "gift"] as Mode[]).map(m => (
                      <button key={m} className={mode === m ? "active" : ""} onClick={() => setMode(m)}>{m}</button>
                    ))}
                  </div>
                  {mode === "gift" && (
                    <label className="amount">AP to gift
                      <input type="number" min={1} value={amount} onChange={e => setAmount(Number(e.target.value))} />
                    </label>
                  )}
                  <p className="hint">{hint}</p>
                  <h3>Your queue ({queue.length})</h3>
                  {queue.length === 0 ? <p className="muted">Nothing queued.</p> : (
                    <ol>{queue.map(q => {
                      const isLatest = q.id === queue[queue.length - 1]?.id;
                      return (
                        <li key={q.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          {describeAction(q.action, n)}
                          {isLatest && (
                            <button className="link" onClick={() => removeQueueAction(q.id)}>Undo</button>
                          )}
                        </li>
                      );
                    })}</ol>
                  )}
                </>
              )}
              <h3>While you were away</h3>
              {recap && recap.events.length > 0 ? (
                <>
                  <ul className="recap">{recap.events.map((l, i) => <li key={i}>{describeEvent(l.event, n)}</li>)}</ul>
                  <button onClick={markRead}>Mark as read</button>
                </>
              ) : <p className="muted">Nothing new.</p>}
              <button className="link" onClick={() => setView("lobby-room")}>Return to Lobby</button>
              <button className="link" onClick={logout}>Log Out</button>
            </>)
          }
          {isSpectator && userToken && (
            <button className="link" onClick={() => setView("lobby-room")}>Return to Lobby</button>
          )}
        </aside>
      </div>
    );
  }

  return <div className="app"><p>Loading…</p></div>;
}


function describeAction(a: Action, n: (id: string) => string): string {
  switch (a.type) {
    case "move":  return `Move (${a.dx}, ${a.dy})`;
    case "shoot": return `Shoot ${n(a.targetId)}`;
    case "gift":  return `Gift ${a.amount} AP to ${n(a.targetId)}`;
  }
}

function describeEvent(e: GameEvent, n: (id: string) => string): string {
  switch (e.type) {
    case "moved":    return `${n(e.tankId)} moved to (${e.x}, ${e.y})`;
    case "shot":     return `${n(e.tankId)} hit ${n(e.targetId)} (${e.hpLeft} HP left)`;
    case "died":     return `${n(e.tankId)} was destroyed`;
    case "gifted":   return `${n(e.tankId)} gave ${e.amount} AP to ${n(e.targetId)}`;
    case "accrued":  return `Everyone gained ${e.amount} AP`;
    case "won":      return `${n(e.tankId)} is the last tank standing — match over`;
    case "ended":    return `${e.by} (host) ended the match early`;
    case "rejected": return `Your action failed: ${e.reason}`;
  }
}