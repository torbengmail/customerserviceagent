import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { closeCall } from "./actions.ts";
import { createLog } from "./data.ts";
import { createGate } from "./gate.ts";
import { createIdentity } from "./identity.ts";
import { NuanceError, type Nuance, type Turn } from "./nuance.ts";
import { isSituation, setSituation, touchRouter } from "./router.ts";
import { openingNotes, pageData, pukCodes, runTool, type ToolContext } from "./tools.ts";

export interface AppOptions {
  /** Left out, the page talks to the simulated agent. */
  nuance?: Nuance;
  staticDir?: string;
  now?: () => Date;
  /** Set on a hosted copy: visitors need it to see anything. */
  password?: string;
  maxCallSeconds?: number;
  /** Real calls in any 24 hours. Counted in memory, so a restart starts over. */
  maxCallsPerDay?: number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string | null,
  ) {
    super(message);
  }
}

const MAX_BODY = 200_000;
/** What Nuance charges, in dollars. */
const PRICE_PER_MINUTE = 0.1;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "Request too large");
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw new HttpError(400, "Expected a JSON object");
}

function readTurns(value: unknown): Turn[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((turn) => (turn?.role === "user" || turn?.role === "assistant") && typeof turn.content === "string")
    .slice(0, 500)
    .map((turn) => ({ role: turn.role, content: turn.content.slice(0, 4000) }));
}

export function createApp(options: AppOptions) {
  const { nuance, staticDir, password, now = () => new Date(), maxCallSeconds = 900, maxCallsPerDay = 50 } = options;
  const gate = password ? createGate(password) : null;
  let recentCalls: number[] = [];

  function countCall() {
    recentCalls = recentCalls.filter((time) => now().getTime() - time < 86_400_000);
    if (recentCalls.length >= maxCallsPerDay) throw new HttpError(429, "The demo has used its calls for today", "daily_limit");
    recentCalls.push(now().getTime());
  }

  /** Ends the call if the page didn't: the page's own limit can be changed by whoever runs it. */
  function endLater(conversationId: string, callId: string) {
    setTimeout(
      () => {
        nuance?.end(conversationId).catch(console.error);
        log.prepare("UPDATE calls SET ended = ? WHERE id = ? AND ended IS NULL").run(now().toISOString(), callId);
      },
      (maxCallSeconds + 60) * 1000,
    ).unref();
  }

  const log = createLog();
  const identity = createIdentity(now);

  function contextOf(request: IncomingMessage, callId = ""): ToolContext {
    const session = identity.accountsOf(request);
    if (!session) throw new HttpError(401, "Choose a customer first");
    return { ...session, log, callId, now: now() };
  }

  /** The signed-in customer's own call, or a 404 that doesn't say whose it is. */
  function ownCall(request: IncomingMessage, callId: string) {
    const context = contextOf(request, callId);
    const call = log.prepare("SELECT * FROM calls WHERE id = ? AND session = ?").get(callId, identity.sessionOf(request));
    if (!call) throw new HttpError(404, "No such call");
    return { call: call as Record<string, string | null>, context };
  }

  async function transcriptOf(callId: string): Promise<Turn[] | null> {
    const call = log.prepare("SELECT nuance_id, transcript FROM calls WHERE id = ?").get(callId) as Record<string, string | null>;
    if (call.transcript) return JSON.parse(call.transcript);
    if (!nuance || !call.nuance_id) return null;
    // Nuance writes the transcript shortly after the call, so it is fetched
    // when a colleague opens the ticket and kept from then on.
    const turns = await nuance.transcript(call.nuance_id).catch((error) => {
      console.error("Couldn't fetch the transcript:", error);
      return null;
    });
    if (turns) log.prepare("UPDATE calls SET transcript = ? WHERE id = ?").run(JSON.stringify(turns), callId);
    return turns;
  }

  async function api(request: IncomingMessage, response: ServerResponse, path: string): Promise<unknown> {
    const route = `${request.method} ${path}`;
    const callRoute = path.match(/^\/api\/calls\/([^/]+)\/(token|started|tools|end)$/);

    if (route === "GET /api/customers") return identity.choices();
    if (route === "POST /api/identify") {
      const { customerId } = await readJson(request);
      if (!identity.identify(response, customerId)) throw new HttpError(400, "No such customer");
      return { ok: true };
    }
    if (route === "GET /api/me") {
      return { mode: nuance ? "live" : "simulated", shared: Boolean(gate), maxCallSeconds, ...pageData(contextOf(request)) };
    }
    if (route === "GET /api/puk") return pukCodes(contextOf(request));
    // The tester chooses what is wrong with the broadband, and works the router by hand.
    if (route === "POST /api/router") {
      const { db, customerId } = contextOf(request);
      const { situation, touch } = await readJson(request);
      if (isSituation(situation)) setSituation(db, customerId, situation);
      else if (touch === "power" || touch === "cable") touchRouter(db, customerId, touch);
      else throw new HttpError(400, "Expected a situation or a part to touch");
      return { ok: true };
    }
    if (route === "POST /api/calls") {
      const callId = randomUUID();
      const context = contextOf(request, callId);
      const { name } = context.db.prepare("SELECT name FROM customers WHERE id = ?").get(context.customerId) as { name: string };
      // A real call is answered once Nuance has given it an id.
      log
        .prepare("INSERT INTO calls (id, session, customer, live, answered) VALUES (?, ?, ?, ?, ?)")
        .run(callId, identity.sessionOf(request), name, Number(Boolean(nuance)), nuance ? null : now().toISOString());
      return { callId, notes: openingNotes(context) };
    }
    if (callRoute && request.method === "POST") {
      const [, callId, action] = callRoute as unknown as [string, string, string];
      const body = await readJson(request);
      const { call, context } = ownCall(request, callId);
      if (action === "tools") {
        const args = body.arguments && typeof body.arguments === "object" ? (body.arguments as Record<string, unknown>) : {};
        return runTool(context, String(body.name), args);
      }
      if (action === "token") {
        if (!nuance) throw new HttpError(409, "The server has no Nuance key");
        countCall();
        // One id per session, so a policy pause stops one tester, not everyone playing the same customer.
        return { token: await nuance.mintToken(identity.sessionOf(request)) };
      }
      if (action === "started") {
        // The page reports Nuance's id for the call. Each id counts once, so a
        // page can't attach another customer's conversation to its own call.
        if (typeof body.conversationId !== "string" || !UUID.test(body.conversationId)) {
          throw new HttpError(400, "Expected a conversation id");
        }
        const { changes } = log
          .prepare("UPDATE OR IGNORE calls SET nuance_id = ?, answered = ? WHERE id = ? AND nuance_id IS NULL")
          .run(body.conversationId, now().toISOString(), callId);
        if (!changes) throw new HttpError(409, "This call or conversation is already registered");
        endLater(body.conversationId, callId);
        return { ok: true };
      }
      // Only a simulated call takes its transcript from the page.
      const turns = nuance || call.transcript ? [] : readTurns(body.transcript);
      if (turns.length) log.prepare("UPDATE calls SET transcript = ? WHERE id = ?").run(JSON.stringify(turns), callId);
      return closeCall(context);
    }
    // The colleague's side. It has no sign-in of its own: anyone who can open the
    // demo can read it, which is fine only because the accounts are made up.
    if (route === "GET /api/tickets") {
      return log.prepare("SELECT id, created, reason, summary, customer FROM tickets ORDER BY created DESC, id DESC").all();
    }
    if (route === "GET /api/dashboard") {
      const calls = log
        .prepare(
          `SELECT c.id, c.customer, c.live, c.answered, c.ended, c.category, c.solved, c.summary, t.id AS ticket FROM calls c
           LEFT JOIN tickets t ON t.call_id = c.id WHERE c.answered IS NOT NULL AND c.ended IS NOT NULL ORDER BY c.answered DESC`,
        )
        .all() as Record<string, any>[];
      return {
        pricePerMinute: PRICE_PER_MINUTE,
        calls: calls.map(({ live, ended, solved, ...call }) => ({
          ...call,
          live: Boolean(live),
          solved: solved === null ? null : Boolean(solved),
          seconds: Math.round((Date.parse(ended) - Date.parse(call.answered)) / 1000),
        })),
      };
    }
    const ticketRoute = path.match(/^\/api\/tickets\/([^/]+)\/transcript$/);
    if (ticketRoute && request.method === "GET") {
      const ticket = log.prepare("SELECT call_id FROM tickets WHERE id = ?").get(ticketRoute[1]!) as { call_id: string } | undefined;
      if (!ticket) throw new HttpError(404, "No such ticket");
      return { turns: await transcriptOf(ticket.call_id) };
    }
    throw new HttpError(404, "Not found");
  }

  async function serveFile(response: ServerResponse, path: string) {
    if (!staticDir) throw new HttpError(404, "Not found");
    const wanted = extname(path) ? path : "/index.html";
    const file = normalize(join(staticDir, wanted));
    if (!file.startsWith(normalize(staticDir) + sep)) throw new HttpError(404, "Not found");
    const content = await readFile(file).catch(() => {
      throw new HttpError(404, "Not found");
    });
    response.writeHead(200, { "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" }).end(content);
  }

  return createServer(async (request, response) => {
    try {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("X-Frame-Options", "DENY");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("X-Robots-Tag", "noindex");
      if (path === "/healthz") return void response.writeHead(200).end("ok");
      if (gate && !(await gate(request, response, path))) return;
      if (!path.startsWith("/api/")) return await serveFile(response, path);
      const result = await api(request, response, path);
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(result));
    } catch (error) {
      const known = error instanceof HttpError || error instanceof NuanceError;
      if (!(error instanceof HttpError)) console.error(error);
      const status = error instanceof HttpError ? error.status : error instanceof NuanceError ? 502 : 500;
      const message = error instanceof HttpError ? error.message : "Something went wrong";
      response
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify({ message, code: known ? (error.code ?? null) : null }));
    }
  });
}
