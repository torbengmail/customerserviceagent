// Numbers for the business case: why customers call, whether the agent solved
// it, and what it cost.
import { useEffect, useState } from "react";
import { api } from "./api.ts";

interface CallRow {
  id: string;
  customer: string;
  live: boolean;
  answered: string;
  seconds: number;
  category: string | null;
  solved: boolean | null;
  summary: string | null;
  ticket: string | null;
}
interface Numbers {
  pricePerMinute: number;
  calls: CallRow[];
}

const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;
const dollars = (amount: number) => `${amount < 0 ? "-" : ""}$${Math.abs(amount).toFixed(2)}`;
const outcome = (call: CallRow) =>
  call.ticket ? `Passed on, ${call.ticket}` : call.solved === null ? "Not recorded" : call.solved ? "Solved" : "Not solved";

export function Dashboard() {
  const [numbers, setNumbers] = useState<Numbers | null>(null);
  const [problem, setProblem] = useState("");
  const [personCost, setPersonCost] = useState("");
  const load = () =>
    api<Numbers>("/dashboard").then(
      (found) => {
        setNumbers(found);
        setProblem("");
      },
      () => setProblem("The server isn't answering."),
    );
  useEffect(() => void load(), []);

  const calls = numbers?.calls ?? [];
  const cost = (seconds: number) => (seconds / 60) * (numbers?.pricePerMinute ?? 0);
  const total = calls.reduce((sum, call) => sum + call.seconds, 0);
  const solved = calls.filter((call) => call.solved).length;
  const reasons = new Map<string, number>();
  for (const call of calls) reasons.set(call.category ?? "Other", (reasons.get(call.category ?? "Other") ?? 0) + 1);
  const sorted = [...reasons].sort((a, b) => b[1] - a[1]);
  const most = sorted[0]?.[1] ?? 1;
  const saving = solved * Number(personCost) - cost(total);

  return (
    <div className="page">
      <header>
        <span className="brand">Larkfield</span>
        <nav>
          <a href="/">Support page</a>
          <a href="/handover">Tickets</a>
          <button className="link" onClick={load}>
            Refresh
          </button>
        </nav>
      </header>
      <main className="dashboard">
        <h1>What the agent handled</h1>
        {problem && <p className="alert">{problem}</p>}
        {numbers && calls.length === 0 && <p>No finished calls yet. They appear here when a call ends.</p>}
        {calls.length > 0 && (
          <>
            <div className="tiles">
              <Tile label="Calls" value={String(calls.length)} note={`${calls.filter((call) => call.ticket).length} passed to a colleague`} />
              <Tile label="Solved in the call" value={`${Math.round((solved / calls.length) * 100)}%`} note={`${solved} of ${calls.length}`} />
              <Tile label="Average length" value={length(total / calls.length)} note="minutes and seconds" />
              <Tile label="Average cost" value={dollars(cost(total / calls.length))} note={`${dollars(cost(total))} in total`} />
            </div>
            <section className="card">
              <h2>Why customers called</h2>
              <ul className="bars">
                {sorted.map(([reason, count]) => (
                  <li key={reason} title={`${reason}: ${count} of ${calls.length} calls`}>
                    <span>{reason}</span>
                    <span className="bar">
                      <i style={{ width: `${(count / most) * 85}%` }} />
                      {count}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            <section className="card">
              <h2>Compared with a person</h2>
              <label className="saving">
                What a call handled by a person costs you, in dollars
                <input type="number" min="0" step="0.5" value={personCost} onChange={(event) => setPersonCost(event.target.value)} />
              </label>
              {Number(personCost) > 0 && (
                <p>
                  {saving >= 0 ? "Saved" : "Lost"} so far: <strong>{dollars(Math.abs(saving))}</strong>. That is {solved} solved{" "}
                  {solved === 1 ? "call" : "calls"} at {dollars(Number(personCost))}, minus {dollars(cost(total))} for all calls with the agent.
                </p>
              )}
            </section>
            <section className="card scroll">
              <h2>All calls</h2>
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Customer</th>
                    <th>Reason</th>
                    <th>Outcome</th>
                    <th>Length</th>
                    <th>Cost</th>
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((call) => (
                    <tr key={call.id}>
                      <td>{new Date(call.answered).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</td>
                      <td>{call.customer}</td>
                      <td>{call.category}</td>
                      <td>{outcome(call)}</td>
                      <td>{length(call.seconds)}</td>
                      <td>{dollars(cost(call.seconds))}</td>
                      <td>{call.summary ?? "The call ended before the agent saved a summary."}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
        <p className="hint">
          Cost is the call's length times {dollars(numbers?.pricePerMinute ?? 0.1)} a minute, so it can differ slightly from Nuance's bill.
          {calls.some((call) => !call.live) && " Simulated calls are free; their cost shows what a real call of that length would be."} The numbers
          start over when the server restarts.
        </p>
      </main>
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <section className="card">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </section>
  );
}
