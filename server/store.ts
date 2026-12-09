import fs from "node:fs";
import type { GameState, Action, GameEvent } from "../engine/types";

export type QueuedAction = { id: number; action: Action; submittedAt: string };

export type DB = {
  game: GameState;
  players: Record<string, string>;                              // secret token -> tankId
  queue: QueuedAction[];                                        // submitted, not yet resolved
  log: { resolution: number; at: string; event: GameEvent }[];  // the recap replays this
  resolution: number;
  nextActionId: number;
  lastAccruedAt: number;   // ms timestamp that AP has been paid out up to
  nextResolveAt: number;   // ms timestamp of the next scheduled resolution (0 = unset)
};

const FILE = "server/data.json";

export function load(): DB {
  if (fs.existsSync(FILE)) {
    const db = JSON.parse(fs.readFileSync(FILE, "utf8")) as DB;
    db.lastAccruedAt ??= Date.now();   // files saved before this step lack these
    db.nextResolveAt ??= 0;
    return db;
  }
  return {
    game: { width: 12, height: 12, tanks: {} },
    players: {}, queue: [], log: [], resolution: 0, nextActionId: 1,
    lastAccruedAt: Date.now(), nextResolveAt: 0,
  };
}

export function save(db: DB) {
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}