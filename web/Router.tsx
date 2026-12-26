// The customer's router. The agent asks what the lights show and what to press;
// the tester does it here. Before the call, the tester chooses what is wrong.
import { useState } from "react";
import { api, type PageData } from "./api.ts";

const COLORS = { green: "#58d68d", red: "#ff6b57", off: "#38524a" };

export function Router({ data, locked, refresh }: { data: PageData; locked: boolean; refresh: () => Promise<void> }) {
  const { power, cable, lights, situation } = data.router;
  const [problem, setProblem] = useState(false);
  const change = (body: object) =>
    api("/router", body)
      .then(refresh)
      .then(
        () => setProblem(false),
        () => setProblem(true),
      );
  const names = [
    ["power", "Power"],
    ["internet", "Internet"],
    ["wifi", "Wi-Fi"],
  ] as const;
  const described = names.map(([id, name]) => `${name} light ${lights[id]}`).join(", ");
  return (
    <section className="card router">
      <h2>Your router</h2>
      <svg viewBox="0 0 420 150" role="img" aria-label={`${described}. The fibre cable is ${cable ? "in" : "loose"}.`}>
        <path
          d={cable ? "M20 140 C 20 100, 40 88, 76 88" : "M20 140 C 20 122, 34 118, 52 122"}
          fill="none"
          stroke="#fff"
          strokeWidth="9"
          strokeLinecap="round"
        />
        <path
          d={cable ? "M20 140 C 20 100, 40 88, 76 88" : "M20 140 C 20 122, 34 118, 52 122"}
          fill="none"
          stroke="#8aa39a"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <rect x="76" y="30" width="324" height="90" rx="16" fill="#17302a" />
        {names.map(([id, name], index) => (
          <g key={id}>
            <circle cx={136 + index * 102} cy="64" r="10" fill={COLORS[lights[id]]} />
            <text x={136 + index * 102} y="98" textAnchor="middle">
              {name}: {lights[id]}
            </text>
          </g>
        ))}
        <text className="outside" x="76" y="142">
          {cable ? "White fibre cable: in" : "White fibre cable: loose"}
        </text>
      </svg>
      <div className="parts">
        <button onClick={() => change({ touch: "power" })}>{power ? "Switch the power off" : "Switch the power on"}</button>
        <button onClick={() => change({ touch: "cable" })}>{cable ? "Pull the fibre cable out" : "Push the fibre cable in"}</button>
      </div>
      {!locked && (
        <label>
          <small>For testers: choose what is wrong before you call</small>
          <select value={situation} onChange={(event) => change({ situation: event.target.value })}>
            {Object.entries(data.situations).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {problem && <p className="alert">That didn't work. Try again.</p>}
    </section>
  );
}
