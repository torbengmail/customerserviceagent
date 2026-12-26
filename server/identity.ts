// Who the customer is. In the POC a tester picks a made-up customer. A secure
// method replaces this file: the rest of the server only asks `customerOf`.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createAccounts, type Db } from "./data.ts";

const COOKIE = "larkfield_session";
/** Each session holds its own copy of the accounts, so the oldest make room. */
const MAX_SESSIONS = 200;

export function createIdentity(now: () => Date) {
  const sessions = new Map<string, { customerId: string; db: Db }>();
  const customers = createAccounts(now());
  const sessionOf = (request: IncomingMessage) =>
    request.headers.cookie?.match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`))?.[1] ?? "";
  return {
    choices() {
      return customers.prepare("SELECT id, name, address FROM customers ORDER BY name").all();
    },
    /** Opens a session for the chosen customer; false when there is no such customer. */
    identify(response: ServerResponse, customerId: unknown): boolean {
      if (typeof customerId !== "string") return false;
      if (!customers.prepare("SELECT 1 FROM customers WHERE id = ?").get(customerId)) return false;
      const session = randomUUID();
      sessions.set(session, { customerId, db: createAccounts(now()) });
      if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
      response.setHeader("Set-Cookie", `${COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/`);
      return true;
    },
    /** The customer and this session's copy of the accounts, or null when nobody is signed in. */
    accountsOf(request: IncomingMessage) {
      return sessions.get(sessionOf(request)) ?? null;
    },
    sessionOf,
  };
}
