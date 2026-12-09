import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { dist } from "../../engine/engine";
import type { GameState, GameEvent, Action } from "../../engine/types";
import "./App.css";

type StateRes = { game: GameState; resolution: number; nextResolveAt: number };
type QueuedAction = { id: number; action: Action; submittedAt: string };
type RecapRes = {
  resolution: number;
  events: { resolution: number; at: string; event: GameEvent }[];
  names: Record<string, string>;
};
type Mode = "move" | "shoot" | "gift";

const COLORS = ["#4f8cff", "#ff5d73", "#3ecf8e", "#f5b83d", "#b779ff", "#ff8a4c"];

async function api<T>(path: string, token?: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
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
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
}

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem("ttt-token") ?? "");
  const [seen, setSeen] = useState(() => Number(localStorage.getItem("ttt-seen") ?? 0));
  const [nameInput, setNameInput] = useState("");
  const [joinError, setJoinError] = useState("");
  const [state, setState] = useState<StateRes | null>(null);
  const [myId, setMyId] = useState("");
  const [queue, setQueue] = useState<QueuedAction[]>([]);
  const [recap, setRecap] = useState<RecapRes | null>(null);
  const [mode, setMode] = useState<Mode>("move");
  const [amount, setAmount] = useState(1);
  const [hint, setHint] = useState("Choose an action, then click the board.");
  const [now, setNow] = useState(Date.now());

  const logout = useCallback(() => {
    localStorage.removeItem("ttt-token");
    setToken(""); setMyId(""); setQueue([]); setRecap(null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setState(await api<StateRes>("/api/state"));
      if (!token) return;
      const me = await api<{ tankId: string; queue: QueuedAction[] }>("/api/me", token);
      setMyId(me.tankId);
      setQueue(me.queue);
      setRecap(await api<RecapRes>(`/api/recap?since=${seen}`, token));
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === "unknown player") logout(); else setHint(msg);
    }
  }, [token, seen, logout]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 10_000);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  async function join() {
    try {
      const { token } = await api<{ token: string }>("/api/join", undefined, { name: nameInput });
      const s = await api<StateRes>("/api/state");
      localStorage.setItem("ttt-token", token);
      localStorage.setItem("ttt-seen", String(s.resolution));
      setSeen(s.resolution);
      setToken(token);
      setJoinError("");
    } catch (e) {
      setJoinError((e as Error).message);
    }
  }

  function markRead() {
    if (!state) return;
    localStorage.setItem("ttt-seen", String(state.resolution));
    setSeen(state.resolution);
  }

  // ---------- join screen ----------
  if (!token) {
    return (
      <div className="app join">
        <h1>Tank Turn Tactics</h1>
        <input placeholder="Your name" value={nameInput}
               onChange={e => setNameInput(e.target.value)}
               onKeyDown={e => e.key === "Enter" && join()} />
        <button onClick={join}>Join the game</button>
        {joinError && <p className="error">{joinError}</p>}
      </div>
    );
  }

  const mine = state?.game.tanks[myId];
  if (!state || !mine) return <div className="app"><p>Loading…</p></div>;

  const tanks = Object.values(state.game.tanks);
  const names = Object.fromEntries(tanks.map(t => [t.id, t.name]));
  const n = (id: string) => names[id] ?? recap?.names[id] ?? id;
  const colorOf = (id: string) => COLORS[Object.keys(state.game.tanks).indexOf(id) % COLORS.length];

  // Where my tank will be, and how much AP I'll have, if everything queued goes through
  let px = mine.x, py = mine.y;
  const ghosts = new Map<string, number>();    // tile -> order of the queued move
  const targeted = new Set<string>();          // tank ids I've queued a shot/gift at
  let step = 0;
  for (const q of queue) {
    if (q.action.type === "move") {
      px += q.action.dx; py += q.action.dy;
      ghosts.set(`${px},${py}`, ++step);
    } else {
      targeted.add(q.action.targetId);
    }
  }
  const projectedAp = mine.ap - queue.reduce((sum, q) => sum + cost(q.action), 0);

  async function queueAction(body: object, message: string) {
    try {
      await api("/api/actions", token, body);
      setHint(message);
      refresh();
    } catch (e) {
      setHint((e as Error).message);
    }
  }

  function handleTileClick(x: number, y: number) {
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

    // shoot / gift need a target tank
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

  const tiles = [];
  for (let y = 0; y < state.game.height; y++) {
    for (let x = 0; x < state.game.width; x++) {
      const tank = tanks.find(t => t.hp > 0 && t.x === x && t.y === y);
      const inRange = dist({ x: px, y: py }, { x, y }) <= mine.range && !(x === px && y === py);
      const ghost = ghosts.get(`${x},${y}`);
      tiles.push(
        <div key={`${x},${y}`}
             className={"tile" + (inRange ? " in-range" : "")}
             onClick={() => handleTileClick(x, y)}>
          {ghost && <div className="ghost">{ghost}</div>}
          {tank && (
            <div className={"tank" + (tank.id === myId ? " mine" : "") + (targeted.has(tank.id) ? " targeted" : "")}
                 style={{ background: colorOf(tank.id) }}>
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
        <h2>{mine.name}{mine.hp <= 0 && " (destroyed)"}</h2>
        <p>HP {mine.hp} · AP {mine.ap} · Range {mine.range}</p>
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
          <ol>{queue.map(q => <li key={q.id}>{describeAction(q.action, n)}</li>)}</ol>
        )}

        <h3>While you were away</h3>
        {recap && recap.events.length > 0 ? (
          <>
            <ul className="recap">
              {recap.events.map((l, i) => <li key={i}>{describeEvent(l.event, n)}</li>)}
            </ul>
            <button onClick={markRead}>Mark as read</button>
          </>
        ) : <p className="muted">Nothing new.</p>}

        <button className="link" onClick={logout}>Leave game on this browser</button>
      </aside>
    </div>
  );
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
    case "rejected": return `Your action failed: ${e.reason}`;
  }
}