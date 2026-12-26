import { useEffect, useState } from "react";
import { api } from "./api.ts";

interface Ticket {
  id: string;
  created: string;
  reason: string;
  summary: string;
  customer: string;
}
type Turns = { role: string; content: string }[] | null;

export function Handover() {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [problem, setProblem] = useState("");
  const load = () =>
    api<Ticket[]>("/tickets").then(
      (found) => {
        setTickets(found);
        setProblem("");
      },
      () => setProblem("The server isn't answering."),
    );
  useEffect(() => void load(), []);
  return (
    <div className="page">
      <header>
        <span className="brand">Larkfield</span>
        <nav>
          <a href="/">Support page</a>
          <a href="/dashboard">Dashboard</a>
          <button className="link" onClick={load}>
            Refresh
          </button>
        </nav>
      </header>
      <main className="tickets">
        <h1>Customers waiting for a colleague</h1>
        {problem && <p className="alert">{problem}</p>}
        {tickets?.length === 0 && <p>No tickets yet. They appear when the agent hands a call over.</p>}
        {tickets?.map((ticket) => <TicketCard key={ticket.id} ticket={ticket} />)}
      </main>
    </div>
  );
}

function TicketCard({ ticket }: { ticket: Ticket }) {
  const [turns, setTurns] = useState<Turns | undefined>();
  const open = () =>
    api<{ turns: Turns }>(`/tickets/${ticket.id}/transcript`).then(({ turns }) => setTurns(turns), () => setTurns(null));
  return (
    <article className="card">
      <h2>
        {ticket.customer}: {ticket.reason}
      </h2>
      <small>
        {ticket.id}, {new Date(ticket.created).toLocaleString()}
      </small>
      <p>{ticket.summary}</p>
      {turns ? (
        <ol className="transcript">
          {turns.map((turn, index) => (
            <li key={index} className={turn.role}>
              <span>{turn.role === "user" ? ticket.customer.split(" ")[0] : "Mira"}</span>
              {turn.content}
            </li>
          ))}
        </ol>
      ) : (
        <button onClick={open}>Show transcript</button>
      )}
      {turns === null && <p>The transcript isn't ready. It appears shortly after the call ends.</p>}
    </article>
  );
}
