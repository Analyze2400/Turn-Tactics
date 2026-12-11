// engine/engine.test.ts
import { test, expect } from "vitest";
import { applyAction, accrueAP } from "./engine";

const start = () => ({
  width: 10, height: 10,
  tanks: {
    a: { id: "a", name: "Ann", x: 1, y: 1, hp: 3, ap: 3, range: 2, playerNumber: 1 },
    b: { id: "b", name: "Ben", x: 3, y: 1, hp: 3, ap: 3, range: 2, playerNumber: 2 },
  },
});

// Returns a copy of the start state with one tank's fields overridden
const patch = (id: "a" | "b", changes: Partial<ReturnType<typeof start>["tanks"]["a"]>) => {
  const s = start();
  return { ...s, tanks: { ...s.tanks, [id]: { ...s.tanks[id], ...changes } } };
};

// ---------- move ----------

test("move costs 1 AP and changes position", () => {
  const { state, events } = applyAction(start(), { type: "move", tankId: "a", dx: 1, dy: 0 });
  expect(state.tanks.a.x).toBe(2);
  expect(state.tanks.a.ap).toBe(2);
  expect(events[0].type).toBe("moved");
});

test("can't walk off the board", () => {
  const s = patch("a", { x: 0, y: 0 });
  const { events } = applyAction(s, { type: "move", tankId: "a", dx: -1, dy: 0 });
  expect(events[0].type).toBe("rejected");
});

test("can't move onto an occupied tile", () => {
  const s = patch("a", { x: 2, y: 1 });
  const { events } = applyAction(s, { type: "move", tankId: "a", dx: 1, dy: 0 });
  expect(events[0].type).toBe("rejected");
});

// ---------- shoot ----------

test("shoot costs 1 AP and removes 1 HP", () => {
  const { state, events } = applyAction(start(), { type: "shoot", tankId: "a", targetId: "b" });
  expect(state.tanks.a.ap).toBe(2);
  expect(state.tanks.b.hp).toBe(2);
  expect(events).toEqual([{ type: "shot", tankId: "a", targetId: "b", hpLeft: 2 }]);
});

test("shooting a 1 HP tank kills it", () => {
  const s = patch("b", { hp: 1 });
  const { state, events } = applyAction(s, { type: "shoot", tankId: "a", targetId: "b" });
  expect(state.tanks.b.hp).toBe(0);
  expect(events.map(e => e.type)).toEqual(["shot", "died"]);
});

test("can't shoot a dead tank", () => {
  const s = patch("b", { hp: 0 });
  const { state, events } = applyAction(s, { type: "shoot", tankId: "a", targetId: "b" });
  expect(events[0].type).toBe("rejected");
  expect(state.tanks.a.ap).toBe(3); // no AP spent
});

test("can't shoot a target out of range", () => {
  const s = patch("b", { x: 5 });
  const { events } = applyAction(s, { type: "shoot", tankId: "a", targetId: "b" });
  expect(events[0].type).toBe("rejected");
});

test("can't shoot a tank that doesn't exist", () => {
  const { events } = applyAction(start(), { type: "shoot", tankId: "a", targetId: "zzz" });
  expect(events[0].type).toBe("rejected");
});

test("can't shoot yourself", () => {
  const { state, events } = applyAction(start(), { type: "shoot", tankId: "a", targetId: "a" });
  expect(events[0].type).toBe("rejected");
  expect(state.tanks.a.hp).toBe(3);
});

test("can't shoot with 0 AP", () => {
  const s = patch("a", { ap: 0 });
  const { events } = applyAction(s, { type: "shoot", tankId: "a", targetId: "b" });
  expect(events[0].type).toBe("rejected");
});

test("a dead tank can't act", () => {
  const s = patch("a", { hp: 0 });
  const { events } = applyAction(s, { type: "shoot", tankId: "a", targetId: "b" });
  expect(events[0].type).toBe("rejected");
});

// ---------- gift ----------

test("gift moves AP from giver to receiver", () => {
  const { state, events } = applyAction(start(), { type: "gift", tankId: "a", targetId: "b", amount: 2 });
  expect(state.tanks.a.ap).toBe(1);
  expect(state.tanks.b.ap).toBe(5);
  expect(events).toEqual([{ type: "gifted", tankId: "a", targetId: "b", amount: 2 }]);
});

test("can't gift a negative amount", () => {
  const { state, events } = applyAction(start(), { type: "gift", tankId: "a", targetId: "b", amount: -3 });
  expect(events[0].type).toBe("rejected");
  expect(state.tanks.b.ap).toBe(3);
});

test("can't gift zero or a fractional amount", () => {
  const zero = applyAction(start(), { type: "gift", tankId: "a", targetId: "b", amount: 0 });
  const frac = applyAction(start(), { type: "gift", tankId: "a", targetId: "b", amount: 1.5 });
  expect(zero.events[0].type).toBe("rejected");
  expect(frac.events[0].type).toBe("rejected");
});

test("can't gift more AP than you have", () => {
  const { events } = applyAction(start(), { type: "gift", tankId: "a", targetId: "b", amount: 4 });
  expect(events[0].type).toBe("rejected");
});

test("can't gift to yourself", () => {
  const { state, events } = applyAction(start(), { type: "gift", tankId: "a", targetId: "a", amount: 1 });
  expect(events[0].type).toBe("rejected");
  expect(state.tanks.a.ap).toBe(3);
});

test("can't gift to a tank out of range", () => {
  const s = patch("b", { x: 5 });
  const { events } = applyAction(s, { type: "gift", tankId: "a", targetId: "b", amount: 1 });
  expect(events[0].type).toBe("rejected");
});

test("can't gift to a dead tank", () => {
  const s = patch("b", { hp: 0 });
  const { events } = applyAction(s, { type: "gift", tankId: "a", targetId: "b", amount: 1 });
  expect(events[0].type).toBe("rejected");
});

test("accrueAP gives living tanks AP and skips dead ones", () => {
  const s = patch("b", { hp: 0 });
  const { state, events } = accrueAP(s, 2);
  expect(state.tanks.a.ap).toBe(5);
  expect(state.tanks.b.ap).toBe(3);
  expect(events).toEqual([{ type: "accrued", amount: 2 }]);
});

test("accrueAP with 0 does nothing", () => {
  const s = start();
  expect(accrueAP(s, 0)).toEqual({ state: s, events: [] });
});