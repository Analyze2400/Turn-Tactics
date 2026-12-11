// engine/types.ts
export type Tank = {
  id: string; name: string;
  x: number; y: number;
  hp: number; ap: number; range: number;
  playerNumber: number;  // turn order priority, assigned at join starting from 1
};

export type GameState = {
  width: number; height: number;
  tanks: Record<string, Tank>;
};

export type Action =
  | { type: "move"; tankId: string; dx: number; dy: number }
  | { type: "shoot"; tankId: string; targetId: string }
  | { type: "gift"; tankId: string; targetId: string; amount: number };

export type GameEvent =
  | { type: "moved"; tankId: string; x: number; y: number }
  | { type: "shot"; tankId: string; targetId: string; hpLeft: number }
  | { type: "died"; tankId: string }
  | { type: "gifted"; tankId: string; targetId: string; amount: number}
  | { type: "rejected"; action: Action; reason: string }
  | { type: "accrued"; amount: number}
  | { type: "won"; tankId: string }
  | { type: "ended"; by: string };   // match stopped early by the host