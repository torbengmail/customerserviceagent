// Who the customer is. In the POC a tester picks a made-up customer. A secure
// method replaces this file: the rest of the server only asks `customerOf`.
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "./data.ts";

const COOKIE = "larkfield_session";

export function createIdentity(db: Db) {
  const sessions = new Map<string, string>();
  const sessionOf = (request: IncomingMessage) =>
    request.headers.cookie?.match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`))?.[1] ?? "";
  return {
    choices() {
      return db.prepare("SELECT id, name, address FROM customers ORDER BY name").all();
    },
    /** Opens a session for the chosen customer; false when there is no such customer. */
    identify(response: ServerResponse, customerId: unknown): boolean {
      if (typeof customerId !== "string") return false;
      if (!db.prepare("SELECT 1 FROM customers WHERE id = ?").get(customerId)) return false;
      const session = randomUUID();
      sessions.set(session, customerId);
      response.setHeader("Set-Cookie", `${COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/`);
      return true;
    },
    customerOf(request: IncomingMessage): string | null {
      return sessions.get(sessionOf(request)) ?? null;
    },
    sessionOf,
  };
}
