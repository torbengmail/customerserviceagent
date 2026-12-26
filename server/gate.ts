// The shared password in front of a hosted copy. Everything sits behind it,
// tickets included, except the health check and the sign-in page itself.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const COOKIE = "larkfield_visitor";
const MAX_FAILURES = 30;
const WINDOW_MS = 10 * 60_000;

const digest = (text: string) => createHash("sha256").update(text).digest();

const signInPage = (message = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Larkfield support demo</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f1f5f2;color:#17302a;font:16px/1.5 "Avenir Next","Segoe UI",system-ui,sans-serif}
form{width:min(360px,calc(100vw - 40px));display:grid;gap:12px}h1{font-size:1.35rem;margin:0;color:#0b5d4a}p{margin:0}
input,button{font:inherit;padding:.6rem 1rem;border-radius:10px;border:1px solid #d3ded8}button{background:#0b5d4a;color:#fff;font-weight:600;cursor:pointer}
:focus-visible{outline:3px solid #f4c14f;outline-offset:2px}.alert{background:#fdf0cf;border-radius:8px;padding:8px 12px}</style></head>
<body><form method="post" action="/login"><h1>Larkfield support demo</h1>
<p>This is a test of an AI customer service agent. Enter the password you were given.</p>
${message && `<p class="alert" role="alert">${message}</p>`}
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button>Continue</button></form></body></html>`;

export function createGate(password: string, now = Date.now) {
  const expected = digest(password);
  const visitors = new Set<string>();
  let failures: number[] = [];

  const page = (response: ServerResponse, status: number, message?: string) =>
    void response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(signInPage(message));

  async function signIn(request: IncomingMessage, response: ServerResponse) {
    failures = failures.filter((time) => now() - time < WINDOW_MS);
    if (failures.length >= MAX_FAILURES) return page(response, 429, "Too many wrong passwords. Try again in 10 minutes.");
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 2000) return page(response, 413, "That password is too long.");
    }
    if (!timingSafeEqual(digest(new URLSearchParams(body).get("password") ?? ""), expected)) {
      failures.push(now());
      return page(response, 401, "That password isn't right.");
    }
    const visitor = randomUUID();
    visitors.add(visitor);
    // The host ends HTTPS in front of this server, so the cookie is always Secure.
    response.writeHead(303, { "Set-Cookie": `${COOKIE}=${visitor}; HttpOnly; Secure; SameSite=Lax; Path=/`, Location: "/" }).end();
  }

  /** True when the request may go on. Otherwise it has been answered. */
  return async function admit(request: IncomingMessage, response: ServerResponse, path: string): Promise<boolean> {
    if (path === "/login" && request.method === "POST") {
      await signIn(request, response);
      return false;
    }
    const visitor = request.headers.cookie?.match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`))?.[1];
    if (visitor && visitors.has(visitor)) return true;
    if (path.startsWith("/api/")) {
      response.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ message: "Enter the password first", code: "signed_out" }));
    } else page(response, path === "/" || path === "/handover" ? 200 : 401);
    return false;
  };
}
