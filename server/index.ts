import express from "express";
import crypto from "node:crypto";
import { applyAction, accrueAP } from "../engine/engine";
import type { Action, GameEvent, GameState } from "../engine/types";
import { load, save, type DB, type Lobby, type LobbyPlayer, type LobbySettings, type LobbyStatus, type GameSession, type User, hashPassword, verifyPassword } from "./store";

const db: DB = load();
const app = express();
app.use(express.json());

// ---------- helpers ----------

// @types/express types route params as `string | string[]` (ParamsDictionary),
// so coerce one to a plain string before using it as a lookup key.
function pathParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function generateLobbyCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function defaultSettings(): LobbySettings {
  return {
    resolveIntervalMs: 5 * 60 * 1000, // 5 minutes
    startingHP: 3,
    apPerResolution: 1,
    range: 2,
    boardWidth: 12,
    boardHeight: 12,
  };
}

// Allowed range for every match setting, shared by lobby creation and the host's
// options panel so both refuse the same bad input.
const SETTING_LIMITS: Record<keyof LobbySettings, { min: number; max: number; label: string; range: string }> = {
  resolveIntervalMs: { min: 30_000, max: 7 * 24 * 60 * 60 * 1000, label: "resolution time", range: "30 seconds and 7 days" },
  startingHP:        { min: 1, max: 10, label: "starting HP", range: "1 and 10" },
  apPerResolution:   { min: 1, max: 10, label: "AP per resolution", range: "1 and 10" },
  range:             { min: 1, max: 6, label: "range", range: "1 and 6" },
  boardWidth:        { min: 6, max: 24, label: "grid width", range: "6 and 24" },
  boardHeight:       { min: 6, max: 24, label: "grid height", range: "6 and 24" },
};

// Validate a partial settings payload. Missing fields are left out, so callers
// can merge the result over the current settings. Reports the first bad field.
function readSettings(input: unknown): { values: Partial<LobbySettings>; error?: string } {
  if (input === undefined || input === null) return { values: {} };
  if (typeof input !== "object") return { values: {}, error: "settings must be an object" };
  const body = input as Record<string, unknown>;
  const values: Partial<LobbySettings> = {};
  for (const key of Object.keys(SETTING_LIMITS) as (keyof LobbySettings)[]) {
    const raw = body[key];
    if (raw === undefined) continue;
    const { min, max, label, range } = SETTING_LIMITS[key];
    if (typeof raw !== "number" || !Number.isInteger(raw)) {
      return { values: {}, error: `${label} must be a whole number` };
    }
    if (raw < min || raw > max) {
      return { values: {}, error: `${label} must be between ${range}` };
    }
    values[key] = raw;
  }
  return { values };
}

function emptyGameState(settings: LobbySettings): GameState {
  return { width: settings.boardWidth, height: settings.boardHeight, tanks: {} };
}

function placeTanksRandomly(state: GameState, playerOrder: string[]): GameState {
  let tanks = { ...state.tanks };
  let playerNumber = 1;
  for (const username of playerOrder) {
    let x = 0, y = 0;
    do {
      x = Math.floor(Math.random() * state.width);
      y = Math.floor(Math.random() * state.height);
    } while (Object.values(tanks).some(t => t.x === x && t.y === y));
    const tankId = crypto.randomUUID().slice(0, 8);
    tanks[tankId] = { id: tankId, name: username, x, y, hp: 3, ap: 3, range: 2, playerNumber };
    playerNumber++;
  }
  return { ...state, tanks };
}

function findLobbyByCode(code: string): Lobby | undefined {
  return Object.values(db.lobbies).find(l => l.code === code);
}

function findLobbyByGameId(gameId: string): Lobby | undefined {
  return Object.values(db.lobbies).find(l => l.gameId === gameId);
}

// Bots are ordinary lobby players flagged with isBot. Nothing ever queues
// actions for them, so they sit still and exist purely as test targets.
function nextBotName(lobby: Lobby): string {
  const taken = new Set(lobby.players.map(p => p.username));
  for (let i = 1; ; i++) {
    const name = `Bot ${i}`;
    // Skip names already in this lobby and any registered account, so a bot can
    // never shadow a real user.
    if (!taken.has(name) && !db.users[name]) return name;
  }
}

function findGameForPlayer(username: string): { lobbyId: string; gameId: string; session: GameSession } | undefined {
  for (const [lobbyId, lobby] of Object.entries(db.lobbies)) {
    if (lobby.status !== "started" || !lobby.gameId) continue;
    const player = lobby.players.find(p => p.username === username);
    if (!player || !player.tankId) continue;
    const session = db.games[lobby.gameId];
    if (session) return { lobbyId, gameId: lobby.gameId, session };
  }
  return undefined;
}

// End a match for good: stop its scheduler, drop its queue, record the winner.
function finishLobby(lobby: Lobby, winnerId: string | undefined, now = Date.now()) {
  const gameId = lobby.gameId;
  if (gameId) {
    const session = db.games[gameId];
    if (session) {
      session.queue = [];
      session.nextResolveAt = Number.MAX_SAFE_INTEGER; // never due again
    }
  }
  lobby.status = "finished";
  lobby.finishedAt = now;
  if (winnerId) lobby.winnerId = winnerId;
  else delete lobby.winnerId;
}

function resolveGame(gameId: string, now = Date.now()) {
  const session = db.games[gameId];
  if (!session) return;

  const lobby = Object.values(db.lobbies).find(l => l.gameId === gameId);
  if (!lobby || lobby.status === "finished") return;

  session.resolution += 1;
  const at = new Date(now).toISOString();
  const record = (events: GameEvent[]) => {
    for (const event of events) session.log.push({ resolution: session.resolution, at, event });
  };

  // 1. Pay out AP
  const ticks = Math.floor((now - session.lastAccruedAt) / lobby.settings.resolveIntervalMs);
  if (ticks > 0) {
    const r = accrueAP(session.game, ticks * lobby.settings.apPerResolution);
    session.game = r.state;
    record(r.events);
    session.lastAccruedAt += ticks * lobby.settings.resolveIntervalMs;
  }

  // 2. Run queued actions in priority queue order (round-robin by playerNumber)
  const byPlayer = new Map<number, typeof session.queue[number][]>();
  for (const q of session.queue) {
    const tank = session.game.tanks[q.action.tankId];
    const pn = tank?.playerNumber ?? 9999;
    if (!byPlayer.has(pn)) byPlayer.set(pn, []);
    byPlayer.get(pn)!.push(q);
  }
  for (const [, arr] of byPlayer) {
    arr.sort((a, b) => a.id - b.id);
  }
  const maxSeq = Math.max(0, ...Array.from(byPlayer.values()).map(arr => arr.length));
  const ordered: typeof session.queue[number][] = [];
  for (let seq = 0; seq < maxSeq; seq++) {
    for (const pn of Array.from(byPlayer.keys()).sort((a, b) => a - b)) {
      const arr = byPlayer.get(pn)!;
      if (seq < arr.length) ordered.push(arr[seq]);
    }
  }
  for (const q of ordered) {
    const { state, events } = applyAction(session.game, q.action);
    session.game = state;
    record(events);
  }
  session.queue = [];

  // 3. End the match once a single tank is left standing (or none at all)
  const survivors = Object.values(session.game.tanks).filter(t => t.hp > 0);
  if (survivors.length <= 1) {
    const winner = survivors[0];
    if (winner) record([{ type: "won", tankId: winner.id }]);
    finishLobby(lobby, winner?.id, now);
  } else {
    session.nextResolveAt = now + lobby.settings.resolveIntervalMs;
  }
  save(db);
}

// ---------- auth middleware ----------

function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const token = (req.headers.authorization ?? "").replace("Bearer ", "");
  const username = db.sessions[token];
  if (!username) { res.status(401).json({ error: "not authenticated" }); return; }
  res.locals.username = username;
  next();
}

// ---------- auth routes ----------

app.post("/api/register", (req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== "string" || !username.trim()) { res.status(400).json({ error: "username required" }); return; }
  if (typeof password !== "string" || password.length < 4) { res.status(400).json({ error: "password must be at least 4 characters" }); return; }
  const name = username.trim();
  if (db.users[name]) { res.status(409).json({ error: "username already taken" }); return; }
  db.users[name] = { username: name, passwordHash: hashPassword(password), createdAt: Date.now() };
  save(db);
  const token = crypto.randomUUID();
  db.sessions[token] = name;
  save(db);
  res.json({ token, username: name });
});

app.post("/api/login", (req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== "string" || typeof password !== "string") { res.status(400).json({ error: "username and password required" }); return; }
  const user = db.users[username];
  if (!user || !verifyPassword(password, user.passwordHash)) { res.status(401).json({ error: "invalid username or password" }); return; }
  const token = crypto.randomUUID();
  db.sessions[token] = username;
  save(db);
  res.json({ token, username });
});

app.post("/api/logout", requireAuth, (req, res) => {
  const token = (req.headers.authorization ?? "").replace("Bearer ", "");
  delete db.sessions[token];
  save(db);
  res.json({ ok: true });
});

// ---------- lobby routes ----------

// List public open lobbies
app.get("/api/lobbies", (_req, res) => {
  const list = Object.values(db.lobbies)
    .filter(l => l.isPublic && l.status === "open")
    .map(l => ({
      id: l.id,
      name: l.name,
      code: l.code,
      playerCount: l.players.length,
      isPublic: l.isPublic,
    }));
  res.json({ lobbies: list });
});

// Create a lobby
app.post("/api/lobbies", requireAuth, (req, res) => {
  const ownerId = res.locals.username as string;
  const { name, isPublic, settings } = req.body ?? {};
  const parsed = readSettings(settings);
  if (parsed.error) { res.status(400).json({ error: parsed.error }); return; }
  const lobbyId = crypto.randomUUID();
  let code = generateLobbyCode();
  while (findLobbyByCode(code)) code = generateLobbyCode();
  const lobby: Lobby = {
    id: lobbyId,
    code,
    ownerId,
    name: typeof name === "string" && name.trim() ? name.trim() : "Untitled Lobby",
    isPublic: isPublic === true || isPublic === false ? Boolean(isPublic) : true,
    settings: { ...defaultSettings(), ...parsed.values },
    status: "open",
    players: [{ username: ownerId, joinedAt: Date.now() }],
    createdAt: Date.now(),
  };
  db.lobbies[lobbyId] = lobby;
  save(db);
  res.json({ lobby });
});

// Get lobby details
app.get("/api/lobbies/:id", requireAuth, (req, res) => {
  const lobby = db.lobbies[pathParam(req.params.id)];
  if (!lobby) { res.status(404).json({ error: "lobby not found" }); return; }
  const username = res.locals.username as string;
  const isMember = lobby.players.some(p => p.username === username);
  if (!lobby.isPublic && !isMember && lobby.ownerId !== username) {
    res.status(403).json({ error: "private lobby" }); return;
  }
  res.json({ lobby });
});

// Join a lobby
app.post("/api/lobbies/:id/join", requireAuth, (req, res) => {
  const lobby = db.lobbies[pathParam(req.params.id)];
  if (!lobby) { res.status(404).json({ error: "lobby not found" }); return; }
  if (lobby.status !== "open") { res.status(409).json({ error: "lobby is not open" }); return; }
  const username = res.locals.username as string;
  if (lobby.players.some(p => p.username === username)) { res.json({ lobby }); return; }
  if (!lobby.isPublic) {
    const { code } = req.body ?? {};
    if (!code || code !== lobby.code) { res.status(403).json({ error: "invalid lobby code" }); return; }
  }
  lobby.players.push({ username, joinedAt: Date.now() });
  save(db);
  res.json({ lobby });
});

// Join a private lobby by code
app.post("/api/lobbies/join-by-code", requireAuth, (req, res) => {
  const { code } = req.body ?? {};
  if (typeof code !== "string") { res.status(400).json({ error: "code required" }); return; }
  const lobby = findLobbyByCode(code);
  if (!lobby) { res.status(404).json({ error: "lobby code not found" }); return; }
  if (lobby.status !== "open") { res.status(409).json({ error: "lobby is not open" }); return; }
  const username = res.locals.username as string;
  if (lobby.players.some(p => p.username === username)) { res.json({ lobby }); return; }
  lobby.players.push({ username, joinedAt: Date.now() });
  save(db);
  res.json({ lobby });
});

// Update match settings (owner only, before the match starts). Only the fields
// present in the body change; everything else keeps its current value.
app.patch("/api/lobbies/:id/settings", requireAuth, (req, res) => {
  const lobby = db.lobbies[pathParam(req.params.id)];
  if (!lobby) { res.status(404).json({ error: "lobby not found" }); return; }
  const username = res.locals.username as string;
  if (lobby.ownerId !== username) { res.status(403).json({ error: "only the owner can change settings" }); return; }
  if (lobby.status !== "open") { res.status(409).json({ error: "settings are locked once the match starts" }); return; }

  const parsed = readSettings((req.body ?? {}).settings);
  if (parsed.error) { res.status(400).json({ error: parsed.error }); return; }

  const next: LobbySettings = { ...lobby.settings, ...parsed.values };
  // placeTanksRandomly picks a free tile per player, so a grid smaller than the
  // player count would spin forever at start.
  if (next.boardWidth * next.boardHeight < lobby.players.length) {
    res.status(409).json({ error: "grid is too small for the current player count" }); return;
  }
  lobby.settings = next;
  save(db);
  res.json({ lobby });
});

// Add a bot player (owner only, open lobby). Bots never act on their own.
app.post("/api/lobbies/:id/bots", requireAuth, (req, res) => {
  const lobby = db.lobbies[pathParam(req.params.id)];
  if (!lobby) { res.status(404).json({ error: "lobby not found" }); return; }
  const username = res.locals.username as string;
  if (lobby.ownerId !== username) { res.status(403).json({ error: "only the owner can add bots" }); return; }
  if (lobby.status !== "open") { res.status(409).json({ error: "lobby is not open" }); return; }
  if (lobby.players.length >= lobby.settings.boardWidth * lobby.settings.boardHeight) {
    res.status(409).json({ error: "lobby is full" }); return;
  }

  const bot: LobbyPlayer = { username: nextBotName(lobby), joinedAt: Date.now(), isBot: true };
  lobby.players.push(bot);
  save(db);
  res.json({ lobby });
});

// Remove a bot player (owner only, open lobby)
app.delete("/api/lobbies/:id/bots/:name", requireAuth, (req, res) => {
  const lobby = db.lobbies[pathParam(req.params.id)];
  if (!lobby) { res.status(404).json({ error: "lobby not found" }); return; }
  const username = res.locals.username as string;
  if (lobby.ownerId !== username) { res.status(403).json({ error: "only the owner can remove bots" }); return; }
  if (lobby.status !== "open") { res.status(409).json({ error: "lobby is not open" }); return; }

  const name = pathParam(req.params.name);
  const idx = lobby.players.findIndex(p => p.isBot === true && p.username === name);
  if (idx === -1) { res.status(404).json({ error: "bot not found" }); return; }
  lobby.players.splice(idx, 1);
  save(db);
  res.json({ lobby });
});

// Start a match (owner only, 4+ players)
app.post("/api/lobbies/:id/start", requireAuth, (req, res) => {
  const lobby = db.lobbies[pathParam(req.params.id)];
  if (!lobby) { res.status(404).json({ error: "lobby not found" }); return; }
  const username = res.locals.username as string;
  if (lobby.ownerId !== username) { res.status(403).json({ error: "only the owner can start" }); return; }
  if (lobby.players.length < 4) { res.status(409).json({ error: "need at least 4 players to start" }); return; }
  if (lobby.status !== "open") { res.status(409).json({ error: "match already started" }); return; }

  const gameState = placeTanksRandomly(emptyGameState(lobby.settings), lobby.players.map(p => p.username));
  const gameId = crypto.randomUUID();
  const now = Date.now();
  const session: GameSession = {
    game: gameState,
    queue: [],
    log: [],
    resolution: 0,
    nextActionId: 1,
    lastAccruedAt: now,
    nextResolveAt: now + lobby.settings.resolveIntervalMs,
  };
  db.games[gameId] = session;

  for (let i = 0; i < lobby.players.length; i++) {
    const tank = Object.values(gameState.tanks).find(t => t.name === lobby.players[i].username);
    if (tank) {
      lobby.players[i].tankId = tank.id;
      const token = crypto.randomUUID();
      db.players[token] = tank.id;
      (lobby.players[i] as any).actionToken = token;
    }
  }

  lobby.status = "started";
  lobby.startedAt = now;
  lobby.gameId = gameId;
  save(db);
  res.json({ gameId, lobby });
});

// End a match early (host/owner only). The queue is dropped and the scheduler is
// stopped, so everyone sees the final board. No winner is recorded: the match
// stopped before a last tank was standing.
app.post("/api/games/:gameId/finish", requireAuth, (req, res) => {
  const gameId = pathParam(req.params.gameId);
  const lobby = findLobbyByGameId(gameId);
  if (!lobby) { res.status(404).json({ error: "match not found" }); return; }
  const username = res.locals.username as string;
  if (lobby.ownerId !== username) { res.status(403).json({ error: "only the host can end the match" }); return; }
  if (lobby.status !== "started") { res.status(409).json({ error: "match is not active" }); return; }

  const now = Date.now();
  const session = db.games[gameId];
  if (session) {
    // Log the early end under its own resolution so it shows up in every recap.
    session.resolution += 1;
    session.log.push({
      resolution: session.resolution,
      at: new Date(now).toISOString(),
      event: { type: "ended", by: username },
    });
  }
  lobby.endedEarly = true;
  finishLobby(lobby, undefined, now);
  save(db);
  res.json({ lobby });
});

// ---------- game routes ----------

// Public: board state for a specific game (also usable by spectators)
app.get("/api/state", (req, res) => {
  const { gameId } = req.query as { gameId?: string };
  if (!gameId) { res.status(400).json({ error: "gameId required" }); return; }
  const session = db.games[gameId];
  if (!session) { res.status(404).json({ error: "game not found" }); return; }
  const lobby = Object.values(db.lobbies).find(l => l.gameId === gameId);
  const winner = lobby?.winnerId ? session.game.tanks[lobby.winnerId] : undefined;
  res.json({
    game: session.game,
    resolution: session.resolution,
    nextResolveAt: session.nextResolveAt,
    status: lobby?.status ?? "started",
    finishedAt: lobby?.finishedAt ?? null,
    endedEarly: Boolean(lobby?.endedEarly),
    winner: winner?.name ?? null,
  });
});

// Private: who am I, and what have I queued? (scoped to a game)
app.get("/api/me", requireAuth, (req, res) => {
  const { gameId } = req.query as { gameId?: string };
  const username = res.locals.username as string;
  const active = gameId ? undefined : findGameForPlayer(username);
  const session = gameId ? db.games[gameId] : active?.session;
  const lobby = gameId ? findLobbyByGameId(gameId) : (active ? db.lobbies[active.lobbyId] : undefined);
  // Used by the in-game HUD: only the host gets the "End Now" control.
  const isHost = Boolean(lobby && lobby.ownerId === username);
  if (!session) { res.json({ tankId: "", queue: [], isHost }); return; }
  const tank = Object.values(session.game.tanks).find(t => t.name === username);
  res.json({ tankId: tank?.id ?? "", queue: session.queue.filter(q => q.action.tankId === tank?.id), isHost });
});

// Private: queue an action for the next resolution (scoped to a game)
app.post("/api/actions", requireAuth, (req, res) => {
  const { gameId, ...body } = req.body ?? {};
  const lobby = Object.values(db.lobbies).find(l => l.gameId === gameId);
  if (lobby && lobby.status !== "started") { res.status(409).json({ error: "match is not active" }); return; }
  const session = db.games[gameId];
  if (!session) { res.status(404).json({ error: "game not found" }); return; }
  const username = res.locals.username as string;
  const tank = Object.values(session.game.tanks).find(t => t.name === username);
  if (!tank) { res.status(404).json({ error: "no tank in this game" }); return; }

  const action = parseAction(tank.id, body);
  if (!action) { res.status(400).json({ error: "invalid action" }); return; }
  session.queue.push({ id: session.nextActionId++, action, submittedAt: new Date().toISOString() });
  save(db);
  res.json({ queued: true });
});

// Private: remove your most recent queued action (undo)
app.delete("/api/actions/:id", requireAuth, (req, res) => {
  const { gameId } = req.query as { gameId?: string };
  if (!gameId) { res.status(400).json({ error: "gameId required" }); return; }
  const session = db.games[gameId];
  if (!session) { res.status(404).json({ error: "game not found" }); return; }
  const username = res.locals.username as string;
  const tank = Object.values(session.game.tanks).find(t => t.name === username);
  if (!tank) { res.status(404).json({ error: "no tank in this game" }); return; }

  const actionId = Number(req.params.id);
  if (!Number.isFinite(actionId)) { res.status(400).json({ error: "invalid action id" }); return; }

  const myActions = session.queue.filter(q => q.action.tankId === tank.id);
  const latest = myActions.reduce((best, q) => (q.id > best.id ? q : best), myActions[0]);
  if (!latest || latest.id !== actionId) {
    res.status(400).json({ error: "can only undo your most recent action" }); return;
  }

  const idx = session.queue.findIndex(q => q.id === actionId);
  if (idx === -1) { res.status(404).json({ error: "queued action not found" }); return; }
  session.queue.splice(idx, 1);
  save(db);
  res.json({ removed: true });
});

// Private: recap for a game
app.get("/api/recap", requireAuth, (req, res) => {
  const { gameId, since } = req.query as { gameId?: string; since?: string };
  if (!gameId) { res.status(400).json({ error: "gameId required" }); return; }
  const session = db.games[gameId];
  if (!session) { res.status(404).json({ error: "game not found" }); return; }
  const sinceNum = Number(since) || 0;
  const username = res.locals.username as string;
  const events = session.log.filter(l =>
    l.resolution > sinceNum &&
    !(l.event.type === "rejected" && (l.event as any).action?.tankId &&
      session.game.tanks[(l.event as any).action.tankId]?.name !== username)
  );
  const names = Object.fromEntries(Object.values(session.game.tanks).map(t => [t.id, t.name]));
  res.json({ resolution: session.resolution, events, names });
});



// ---------- dev route ----------

// Dev-only: disabled in production, reachable from localhost only unless
// DEV_TOKEN is set (then requests must send it as the x-dev-token header).
const devToken = process.env.DEV_TOKEN ?? "";

app.use("/api/dev", (req, res, next) => {
  if (process.env.NODE_ENV === "production") { res.status(404).json({ error: "not found" }); return; }
  if (devToken) {
    if (req.get("x-dev-token") !== devToken) { res.status(401).json({ error: "invalid dev token" }); return; }
    next(); return;
  }
  const addr = req.socket.remoteAddress ?? "";
  const ip = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  if (ip !== "127.0.0.1" && ip !== "::1") {
    res.status(403).json({ error: "dev routes are localhost only" }); return;
  }
  next();
});

// End a match immediately. Accepts { gameId } or { lobbyId }; with neither
// it finishes every started lobby.
app.post("/api/dev/finish", (req, res) => {
  const { gameId, lobbyId } = req.body ?? {};
  let candidates: (Lobby | undefined)[];
  if (lobbyId) candidates = [db.lobbies[lobbyId]];
  else if (gameId) candidates = [Object.values(db.lobbies).find(l => l.gameId === gameId)];
  else candidates = Object.values(db.lobbies).filter(l => l.status === "started");

  const targets = candidates.filter((l): l is Lobby => Boolean(l?.gameId));
  if (targets.length === 0) { res.status(404).json({ error: "no started match found" }); return; }

  const now = Date.now();
  for (const lobby of targets) finishLobby(lobby, undefined, now);
  save(db);
  res.json({ finished: targets.length, lobbies: targets });
});

app.post("/api/dev/resolve", (req, res) => {
  const { gameId } = req.body ?? {};
  if (gameId) {
    resolveGame(gameId);
    res.json({ resolution: db.games[gameId]?.resolution });
  } else {
    for (const gid of Object.keys(db.games)) resolveGame(gid);
    res.json({ ok: true });
  }
});

// ---------- scheduler ----------

function tick() {
  const now = Date.now();
  for (const gameId of Object.keys(db.games)) {
    const session = db.games[gameId];
    if (session && now >= session.nextResolveAt) resolveGame(gameId, now);
  }
}
tick();
setInterval(tick, 30_000);

// Build the action ourselves from validated fields. The tankId comes from
// the auth token lookup, never from the request body.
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

app.listen(3001, () => {
  console.log("Server on http://localhost:3001");
  if (process.env.NODE_ENV !== "production") {
    console.log(`Dev routes enabled at /api/dev (${devToken ? "x-dev-token required" : "localhost only"})`);
  }
});