// engine/engine.ts
import type { GameState, Action, GameEvent } from "./types";

// Chebyshev distance: diagonals count as 1 step
export const dist = (a: {x:number;y:number}, b: {x:number;y:number}) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

export function applyAction(
  state: GameState, action: Action
): { state: GameState; events: GameEvent[] } {
  const reject = (reason: string) =>
    ({ state, events: [{ type: "rejected", action, reason } as GameEvent] });

  const me = state.tanks[action.tankId];
  if (!me || me.hp <= 0) return reject("tank is not alive");
  if (me.ap < 1) return reject("not enough AP");

  if (action.type === "move") {
    const x = me.x + action.dx, y = me.y + action.dy;
    if (Math.abs(action.dx) > 1 || Math.abs(action.dy) > 1) return reject("too far");
    if (x < 0 || y < 0 || x >= state.width || y >= state.height) return reject("off board");
    if (Object.values(state.tanks).some(t => t.hp > 0 && t.x === x && t.y === y))
      return reject("tile occupied");
    const next = { ...state, tanks: { ...state.tanks, [me.id]: { ...me, x, y, ap: me.ap - 1 } } };
    return { state: next, events: [{ type: "moved", tankId: me.id, x, y }] };
  }

  if (action.targetId === me.id) return reject ("can't target yourself");

  if (action.type === "shoot") {
    const target = state.tanks[action.targetId];
    if (!target || target.hp <= 0) return reject("target is not alive");
    const distance = dist(me, target);
    if (distance > me.range) return reject ("target out of range");
    const next = { ...state, tanks: { ...state.tanks, [me.id]: { ...me, ap: me.ap - 1}, [target.id]: { ...target, hp: target.hp - 1 }}};
    const events: GameEvent[] = [{ type: "shot", tankId: me.id, targetId: target.id, hpLeft: target.hp - 1}];
    if (target.hp - 1 <= 0) {
        events.push({type: "died", tankId: target.id});
    }
    return { state: next, events: events};
  }

  if (action.type === "gift") {
    if (!Number.isInteger(action.amount) || action.amount < 1) return reject("invalid amount");
    if (action.amount > me.ap) return reject("not enough AP to gift");
    if (action.amount === 0) return reject("cannot gift 0 AP");
    const target = state.tanks[action.targetId];
    if (!target || target.hp <= 0) return reject("target is not alive");
    const distance = dist(me, target);
    if (distance > me.range) return reject("target out of range");
    const next = { ...state, tanks: { ...state.tanks, [me.id]: {...me, ap: me.ap - action.amount},
        [target.id]: {...target, ap: target.ap + action.amount}}};
    return { state: next, events: [{ type: "gifted", tankId: me.id, targetId: target.id, amount: action.amount}]};
  }

  return reject("not implemented yet");
}

export function accrueAP(
  state: GameState, amount: number
): { state: GameState; events: GameEvent[] } {
  if (amount < 1) return { state, events: [] };
  const tanks = Object.fromEntries(
    Object.entries(state.tanks).map(([id, t]) => [id, t.hp > 0 ? { ...t, ap: t.ap + amount } : t])
  );
  return { state: { ...state, tanks }, events: [{ type: "accrued", amount }] };
}