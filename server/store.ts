import fs from "node:fs";
import crypto from "node:crypto";
import type { GameState, Action, GameEvent, Tank } from "../engine/types";

export type QueuedAction = { id: number; action: Action; submittedAt: string };

export type LobbySettings = {
  resolveIntervalMs: number;  // how often the lobby's match resolves (ms)
  startingHP: number;
  apPerResolution: number;
  range: number;
  boardWidth: number;
  boardHeight: number;
};

export type LobbyStatus = "open" | "started" | "finished";

export type LobbyPlayer = {
  username: string;
  tankId?: string;        // assigned when the match starts
  joinedAt: number;
  isBot?: boolean;        // test bot: joined by the host, never queues actions
};

export type Lobby = {
  id: string;             // uuid
  code: string;           // short shareable code (e.g. "ABC123")
  ownerId: string;        // username
  name: string;
  isPublic: boolean;
  settings: LobbySettings;
  status: LobbyStatus;
  players: LobbyPlayer[];
  createdAt: number;
  startedAt?: number;
  gameId?: string;        // set once the match starts
  finishedAt?: number;    // set once the match is ended
  winnerId?: string;      // tank left standing when the match ended
  endedEarly?: boolean;   // true when the host ended the match before it was won
};

export type GameSession = {
  game: GameState;
  queue: QueuedAction[];                                        // submitted, not yet resolved
  log: { resolution: number; at: string; event: GameEvent }[];  // the recap replays this
  resolution: number;
  nextActionId: number;
  lastAccruedAt: number;   // ms timestamp that AP has been paid out up to
  nextResolveAt: number;   // ms timestamp of the next scheduled resolution (0 = unset)
};

export type User = {
  username: string;
  passwordHash: string;
  createdAt: number;
};

export type DB = {
  users: Record<string, User>;                         // username -> user
  sessions: Record<string, string>;                    // session token -> username (lobby auth)
  players: Record<string, string>;                     // game action token -> tankId
  lobbies: Record<string, Lobby>;                      // lobby id -> lobby
  games: Record<string, GameSession>;                  // game id -> session (one per started lobby)
};

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const verify = crypto.scryptSync(password, salt, 64).toString("hex");
  return verify === hash;
}

export { hashPassword, verifyPassword };

const FILE = "server/data.json";

export function load(): DB {
  if (fs.existsSync(FILE)) {
    const db = JSON.parse(fs.readFileSync(FILE, "utf8")) as DB;
    // Backfill missing fields for older save files
    db.users ??= {};
    db.sessions ??= {};
    db.players ??= {};
    db.lobbies ??= {};
    db.games ??= {};
    return db;
  }
  return {
    users: {},
    sessions: {},
    players: {},
    lobbies: {},
    games: {},
  };
}

export function save(db: DB) {
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}