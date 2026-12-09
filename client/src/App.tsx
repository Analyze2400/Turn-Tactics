import { useState } from "react";
import type { CSSProperties } from "react";
import { applyAction, dist } from "../../engine/engine";
import type { GameState, GameEvent } from "../../engine/types";
import "./App.css";

const initial: GameState = {
  width: 10,
  height: 10,
  tanks: {
    a: { id: "a", name: "Ann", x: 1, y: 1, hp: 3, ap: 3, range: 2 },
    b: { id: "b", name: "Ben", x: 5, y: 4, hp: 3, ap: 3, range: 2 },
    c: { id: "c", name: "Cy",  x: 8, y: 8, hp: 2, ap: 5, range: 3 },
  },
};

const COLORS = ["#4f8cff", "#ff5d73", "#3ecf8e", "#f5b83d"];

export default function App() {
  const [game, setGame] = useState(initial);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [log, setLog] = useState<GameEvent[]>([]);

  const tanks = Object.values(game.tanks);
  const selected = selectedId ? game.tanks[selectedId] : null;
  const colorOf = (id: string) => COLORS[Object.keys(game.tanks).indexOf(id) % COLORS.length];

  function handleTileClick(x: number, y: number) {
    const tankHere = tanks.find(t => t.hp > 0 && t.x === x && t.y === y);
    if (tankHere) {
      if (selected && tankHere.id !== selected.id && dist(selected, tankHere) <= selected.range
        && selected.ap > 0) {
        const { state, events } = applyAction(game, {
          type: "shoot", 
          tankId: selected.id,
          targetId: tankHere.id,
        });
        setGame(state);
        setLog(prev => [...events, ...prev].slice(0, 8));
        setSelectedId(tankHere.id);
        return;
        }
    }
    if (!selected) return;

    // The engine decides whether this is legal. The UI only asks.
    const { state, events } = applyAction(game, {
      type: "move", tankId: selected.id, dx: x - selected.x, dy: y - selected.y,
    });
    setGame(state);
    setLog(prev => [...events, ...prev].slice(0, 8));
  }

  const tiles = [];
  for (let y = 0; y < game.height; y++) {
    for (let x = 0; x < game.width; x++) {
      const tank = tanks.find(t => t.hp > 0 && t.x === x && t.y === y);
      const inRange = selected && dist(selected, { x, y }) <= selected.range
        && !(x === selected.x && y === selected.y);
      tiles.push(
        <div key={`${x},${y}`}
             className={"tile" + (inRange ? " in-range" : "")}
             onClick={() => handleTileClick(x, y)}>
          {tank && (
            <div className={"tank" + (tank.id === selectedId ? " selected" : "")}
                 style={{ background: colorOf(tank.id) }}>
              <span className="label">{tank.name[0]}</span>
              <span className="pips">
                {Array.from({ length: tank.hp }, (_, i) => <i key={i} />)}
              </span>
            </div>
          )}
        </div>
      );
    }
  }

  return (
    <div className="app">
      <div className="board" style={{ "--cols": game.width } as CSSProperties}>
        {tiles}
      </div>
      <aside className="hud">
        {selected ? (
          <>
            <h2>{selected.name}</h2>
            <p>HP {selected.hp} · AP {selected.ap} · Range {selected.range}</p>
          </>
        ) : <p>Select a tank</p>}
        <h3>Recent events</h3>
        <ul>{log.map((e, i) => <li key={i}>{describe(e)}</li>)}</ul>
      </aside>
    </div>
  );
}

function describe(e: GameEvent): string {
  switch (e.type) {
    case "moved":    return `${e.tankId} moved to (${e.x}, ${e.y})`;
    case "rejected": return `Rejected: ${e.reason}`;
    case "shot": return `${e.tankId} shot ${e.targetId}. He has ${e.hpLeft} HP left`;
    case "died": return `${e.tankId} died`;
    default:         return e.type;
  }
}