import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type CardKind, type PageData, type Receipt } from "./api.ts";
import { Card } from "./Cards.tsx";
import { createLiveSession } from "./live.ts";
import { Router } from "./Router.tsx";
import { isCardKind, StartError, type Session, type ToolAnswer } from "./session.ts";
import { createSimulatedSession } from "./simulated.ts";

interface Choice {
  id: string;
  name: string;
  address: string;
}
interface Line {
  id: string;
  role: "user" | "assistant";
  content: string;
}
/** The card that shows what a lookup found or a change did. */
const CARD_FOR: Record<string, CardKind> = {
  get_account: "plan",
  change_plan: "plan",
  sim_action: "plan",
  line_settings: "plan",
  get_bills: "bill",
  billing_action: "bill",
  get_usage: "usage",
  add_pack: "usage",
  check_service: "service",
  router_action: "service",
  manage_visit: "service",
};
type Phase = "idle" | "starting" | "live" | "ended";

export function Support() {
  const [choices, setChoices] = useState<Choice[]>([]);
  const [data, setData] = useState<PageData | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    api<Choice[]>("/customers").then(setChoices, () => setProblem("The server isn't answering. Is it running?"));
  }, []);

  async function choose(customerId: string) {
    try {
      await api("/identify", { customerId });
      setData(await api<PageData>("/me"));
    } catch {
      setProblem("That didn't work. Try again.");
    }
  }

  return (
    <div className="page">
      <header>
        <span className="brand">Larkfield</span>
        {data && (
          <span className="who">
            {data.account.name}
            <button className="link" onClick={() => location.reload()}>
              Start over
            </button>
          </span>
        )}
      </header>
      {data ? (
        <Call data={data} refresh={async () => setData(await api<PageData>("/me"))} />
      ) : (
        <main className="choose">
          <h1>Who is calling?</h1>
          <p>Pick a made-up customer. A secure sign-in takes the place of this step later.</p>
          {choices.map((choice) => (
            <button key={choice.id} onClick={() => choose(choice.id)}>
              <strong>{choice.name}</strong>
              <span>{choice.address}</span>
            </button>
          ))}
          {problem && <p className="alert">{problem}</p>}
          <p>
            Choosing a customer starts with a fresh account. See the <a href="/dashboard">dashboard</a> or the{" "}
            <a href="/handover">tickets for colleagues</a>.
          </p>
        </main>
      )}
    </div>
  );
}

function Call({ data, refresh }: { data: PageData; refresh: () => Promise<void> }) {
  const live = data.mode === "live";
  const [phase, setPhase] = useState<Phase>("idle");
  const [lines, setLines] = useState<Line[]>([]);
  const [card, setCard] = useState<CardKind | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [muted, setMuted] = useState(false);
  const [draft, setDraft] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const session = useRef<Session | null>(null);
  const transcript = useRef<Line[]>([]);
  const captions = useRef<HTMLOListElement>(null);

  useEffect(() => {
    captions.current?.scrollTo({ top: captions.current.scrollHeight });
  }, [lines]);
  useEffect(() => {
    const leave = () => void session.current?.hangUp();
    addEventListener("pagehide", leave);
    return () => removeEventListener("pagehide", leave);
  }, []);

  function update(change: (current: Line[]) => Line[]) {
    transcript.current = change(transcript.current);
    setLines(transcript.current);
  }

  async function start() {
    setPhase("starting");
    setNotice(null);
    setMuted(false);
    setCard(null);
    setReceipt(null);
    update(() => []);
    let replying = false;
    let count = 0;
    try {
      const { callId, notes } = await api<{ callId: string; notes: string }>("/calls", {});

      const runTool = async (name: string, args: Record<string, unknown>): Promise<ToolAnswer> => {
        setBusy(true);
        try {
          if (name === "show_card") {
            if (!isCardKind(args.kind)) return { output: { error: { message: "There is no such card" } }, reply: true };
            await refresh();
            setCard(args.kind);
            if (args.kind === "puk") {
              return { output: { shown: "The PUK codes are on the customer's screen, one for each mobile line. You cannot see them." }, reply: true };
            }
            return { output: { shown: args.kind }, reply: false };
          }
          const output = await api<Record<string, unknown>>(`/calls/${callId}/tools`, { name, arguments: args });
          const kind = args.action === "accept_offer" ? "plan" : CARD_FOR[name];
          // The agent shouldn't wait for the card.
          if (kind && !output.error) refresh().then(() => setCard(kind), console.error);
          return { output, reply: true };
        } catch (error) {
          // Every tool call needs an answer, or the agent waits forever.
          console.error(error);
          return { output: { error: { message: "The lookup didn't answer" } }, reply: true };
        } finally {
          setBusy(false);
        }
      };

      const next = (live ? createLiveSession : createSimulatedSession)({
        callId,
        maxCallSeconds: data.maxCallSeconds,
        notes,
        runTool,
        video: video.current,
        audio: audio.current,
        events: {
          onLive: () => {
            setNotice(null);
            setPhase("live");
          },
          onCustomer: (id, content) =>
            update((current) =>
              current.some((line) => line.id === id)
                ? current.map((line) => (line.id === id ? { ...line, content } : line))
                : [...current, { id, role: "user", content }],
            ),
          onAgent: (words) => {
            if (!replying) {
              replying = true;
              count++;
            }
            const id = `agent-${count}`;
            update((current) =>
              current.some((line) => line.id === id)
                ? current.map((line) => (line.id === id ? { ...line, content: line.content + words } : line))
                : [...current, { id, role: "assistant", content: words.trimStart() }],
            );
          },
          onAgentDone: () => {
            replying = false;
          },
          onNotice: setNotice,
          onEnded: (message) => {
            session.current = null;
            setNotice(message);
            setPhase("ended");
            setCard((shown) => (shown === "puk" ? null : shown));
            const turns = transcript.current.map(({ role, content }) => ({ role, content }));
            api<Receipt>(`/calls/${callId}/end`, live ? {} : { transcript: turns }).then(setReceipt, console.error);
          },
        },
      });
      session.current = next;
      await next.start();
    } catch (error) {
      session.current = null;
      setNotice(error instanceof StartError ? error.message : "The call couldn't start. Try again.");
      setPhase("ended");
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !session.current) return;
    setDraft("");
    // Nuance doesn't send typed words back, so the page shows them itself.
    if (live) update((current) => [...current, { id: `typed-${current.length}`, role: "user", content: text }]);
    await session.current.type(text).catch(() => setNotice("That message didn't get through. Try again."));
  }

  async function toggleMute() {
    await session.current?.setMuted(!muted);
    setMuted(!muted);
  }

  const active = phase === "starting" || phase === "live";
  return (
    <main className="call">
      <div className="stage">
        <div className={`screen ${phase}`}>
          <video ref={video} autoPlay playsInline muted hidden={!live || phase !== "live"} />
          <audio ref={audio} autoPlay />
          {!(live && phase === "live") && (
            <div className="still">
              <span className="initial">M</span>
              <strong>{phase === "starting" ? "Mira is getting ready" : "Mira, AI agent"}</strong>
              {phase === "starting" && live && <span>This can take up to half a minute.</span>}
              {!live && <span>Simulated: scripted answers, no voice or video</span>}
            </div>
          )}
        </div>
        <div className="controls">
          {active ? (
            <>
              {live && phase === "live" && <button onClick={toggleMute}>{muted ? "Unmute" : "Mute"}</button>}
              <button className="danger" onClick={() => session.current?.hangUp()}>
                {phase === "live" ? "Hang up" : "Cancel"}
              </button>
            </>
          ) : (
            <button className="primary" onClick={start}>
              {phase === "ended" ? "Call again" : "Start the call"}
            </button>
          )}
          <span role="status">{notice ?? (busy ? "Looking that up" : "")}</span>
        </div>
        {!active && live && (
          <p className="hint">
            You talk with an AI agent. Nuance Labs records and transcribes the call, so use made-up details only. A call lasts up to{" "}
            {Math.round(data.maxCallSeconds / 60)} minutes.
            {data.shared && " If the agent hands over your call, other testers can read the transcript."}
          </p>
        )}
        {receipt && phase === "ended" && <Summary receipt={receipt} />}
        {card && <Card kind={card} data={data} />}
      </div>
      <div className="stage">
        <section className="talk">
          <h1>Conversation</h1>
          <ol ref={captions}>
            {lines.length === 0 && (
              <li className="empty">
                Ask about a bill, a plan, data, roaming, a lost phone or broadband. Try “My internet is slow”, “Which plan fits me best?” or “I
                lost my phone”.
              </li>
            )}
            {lines.map((line) => (
              <li key={line.id} className={line.role}>
                <span>{line.role === "user" ? "You" : "Mira"}</span>
                {line.content}
              </li>
            ))}
          </ol>
          <form onSubmit={send}>
            <input
              aria-label="Type a message"
              placeholder={phase === "live" ? "Type instead of talking" : "Start the call to type"}
              value={draft}
              maxLength={2000}
              disabled={phase !== "live"}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button disabled={phase !== "live" || !draft.trim()}>Send</button>
          </form>
        </section>
        <Router data={data} locked={active} refresh={refresh} />
      </div>
    </main>
  );
}

function Summary({ receipt }: { receipt: Receipt }) {
  if (!receipt.summary && !receipt.actions.length) return null;
  return (
    <section className="card">
      <h2>Summary of your call</h2>
      {receipt.summary && <p>{receipt.summary}</p>}
      {receipt.actions.length > 0 && (
        <ul>
          {receipt.actions.map((action, index) => (
            <li key={index}>{action}</li>
          ))}
        </ul>
      )}
      <small>A real service would also send this by email or text.</small>
    </section>
  );
}
