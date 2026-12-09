import express from "express";
import crypto from "node:crypto";
import { applyAction, accrueAP } from "../engine/engine";
import type { Action, GameEvent } from "../engine/types";
import { load, save } from "./store";
import type { DB } from "./store";

const db: DB = load();
const app = express();
app.use(express.json());

// Defaults: 1 AP per day, resolve daily at 08:00 UTC.
// The env vars let you speed it up for testing.
const AP_INTERVAL_MS = Number(process.env.AP_EVERY_MS) || 24 * 60 * 60 * 1000;
const RESOLVE_HOUR_UTC = 8;

function nextResolveTime(from: number): number {
  const override = Number(process.env.RESOLVE_EVERY_MS);
  if (override > 0) return from + override;
  const d = new Date(from);
  d.setUTCHours(RESOLVE_HOUR_UTC, 0, 0, 0);
  if (d.getTime() <= from) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
}

if (!db.nextResolveAt) { db.nextResolveAt = nextResolveTime(Date.now()); save(db); }

// Build the action ourselves from validated fields. The tankId comes from
// the login token, never from the request body.
function parseAction(tankId: string, body: any): Action | null {
  switch (body?.type) {
    case "move":
      return Number.isInteger(body.dx) && Number.isInteger(body.dy)
        ? { type: "move", tankId, dx: body.dx, dy: body.dy } : null;
    case "shoot":
      return typeof body.targetId === "string"
        ? { type: "shoot", tankId, targetId: body.targetId } : null;
    case "gift":
      return typeof body.targetId === "string" && Number.isInteger(body.amount)
        ? { type: "gift", tankId, targetId: body.targetId, amount: body.amount } : null;
    default:
      return null;
  }
}

function auth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const token = (req.headers.authorization ?? "").replace("Bearer ", "");
  const tankId = db.players[token];
  if (!tankId) { res.status(401).json({ error: "unknown player" }); return; }
  res.locals.tankId = tankId;
  next();
}

function resolve(now = Date.now()) {
  db.resolution += 1;
  const at = new Date(now).toISOString();
  const record = (events: GameEvent[]) => {
    for (const event of events) db.log.push({ resolution: db.resolution, at, event });
  };

  // 1. Pay out AP for every full interval since the last payout
  const ticks = Math.floor((now - db.lastAccruedAt) / AP_INTERVAL_MS);
  if (ticks > 0) {
    const r = accrueAP(db.game, ticks);
    db.game = r.state;
    record(r.events);
    db.lastAccruedAt += ticks * AP_INTERVAL_MS; // keep the remainder, don't reset to `now`
  }

  // 2. Run the queued actions, oldest first
  for (const q of db.queue) {
    const { state, events } = applyAction(db.game, q.action);
    db.game = state;
    record(events);
  }
  db.queue = [];

  db.nextResolveAt = nextResolveTime(now);
  save(db);
}

// Join: hand back a secret token for a tank. Reuse an existing tank with
// the same name if one exists (so a player returning from another browser
// controls their original tank instead of a duplicate), otherwise create one.
app.post("/api/join", (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) { res.status(400).json({ error: "name required" }); return; }
  const { game } = db;

  const existing = Object.values(game.tanks).find(t => t.name === name);
  const token = crypto.randomUUID();
  if (existing) {
    db.players[token] = existing.id;
    save(db);
    return res.json({ token, tankId: existing.id });
  }

  if (Object.keys(game.tanks).length >= game.width * game.height) {
    res.status(409).json({ error: "board is full" }); return;
  }
  let x = 0, y = 0;
  do {
    x = Math.floor(Math.random() * game.width);
    y = Math.floor(Math.random() * game.height);
  } while (Object.values(game.tanks).some(t => t.x === x && t.y === y));

  const tankId = crypto.randomUUID().slice(0, 8);
  game.tanks[tankId] = { id: tankId, name, x, y, hp: 3, ap: 3, range: 2 };
  db.players[token] = tankId;
  save(db);
  res.json({ token, tankId });
});

// Public: the board as of the last resolution
app.get("/api/state", (_req, res) => {
  res.json({ game: db.game, resolution: db.resolution, nextResolveAt: db.nextResolveAt });
});

// Private: who am I, and what have I queued?
app.get("/api/me", auth, (_req, res) => {
  const tankId = res.locals.tankId as string;
  res.json({ tankId, queue: db.queue.filter(q => q.action.tankId === tankId) });
});

// Private: queue an action for the next resolution
app.post("/api/actions", auth, (req, res) => {
  const action = parseAction(res.locals.tankId as string, req.body);
  if (!action) { res.status(400).json({ error: "invalid action" }); return; }
  db.queue.push({ id: db.nextActionId++, action, submittedAt: new Date().toISOString() });
  save(db);
  res.json({ queued: true });
});

// Private: what happened since resolution `since`? (the "while you were away" data)
app.get("/api/recap", auth, (req, res) => {
  const tankId = res.locals.tankId as string;
  const since = Number(req.query.since) || 0;
  const events = db.log.filter(l =>
    l.resolution > since &&
    // a rejected action is private to the player who tried it
    !(l.event.type === "rejected" && l.event.action.tankId !== tankId)
  );
  const names = Object.fromEntries(Object.values(db.game.tanks).map(t => [t.id, t.name]));
  res.json({ resolution: db.resolution, events, names });
});

// Dev only: run the resolution by hand
app.post("/api/dev/resolve", (_req, res) => {
  resolve();
  res.json({ resolution: db.resolution });
});

// Check every 30 seconds whether a resolution is due
function tick() { if (Date.now() >= db.nextResolveAt) resolve(); }
tick();
setInterval(tick, 30_000);

app.listen(3001, () => console.log("Server on http://localhost:3001"));