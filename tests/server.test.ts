import type { AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { createApp, type AppOptions } from "../server/app.ts";
import { createNuance, NuanceError, tokenRequest, type Nuance } from "../server/nuance.ts";

const closing: (() => void)[] = [];
afterEach(() => closing.splice(0).forEach((close) => close()));

async function serve(nuance?: Nuance, options: Partial<AppOptions> = {}) {
  const server = createApp({ nuance, ...options });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  return function browser() {
    let cookie = "";
    return async (path: string, body?: object) => {
      const response = await fetch(base + path, { method: body ? "POST" : "GET", headers: { cookie }, body: body && JSON.stringify(body) });
      cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return { status: response.status, body: (await response.json()) as any };
    };
  };
}
const CONVERSATION = "497f6eca-6276-4993-bfeb-53cbbbba6f08";

test("a customer reaches only their own account and calls", async () => {
  const browser = await serve();
  const [jens, martin, nobody] = [browser(), browser(), browser()];
  expect((await nobody("/me")).status).toBe(401);
  expect((await nobody("/calls", {})).status).toBe(401);
  expect((await nobody("/identify", { customerId: "root" })).status).toBe(400);
  await jens("/identify", { customerId: "jens" });
  await martin("/identify", { customerId: "martin" });
  const { callId } = (await jens("/calls", {})).body;
  const ask = { name: "get_account", arguments: { customer_id: "martin" } };
  expect((await jens(`/calls/${callId}/tools`, ask)).body.name).toBe("Jens Jensen");
  expect((await martin(`/calls/${callId}/tools`, ask)).status).toBe(404);
  expect((await nobody(`/calls/${callId}/tools`, ask)).status).toBe(401);
});

test("a simulated handover keeps the page's transcript", async () => {
  const user = (await serve())();
  await user("/identify", { customerId: "jens" });
  const { callId } = (await user("/calls", {})).body;
  await user(`/calls/${callId}/tools`, { name: "hand_over", arguments: { reason: "Refund", summary: "Wants money back" } });
  await user(`/calls/${callId}/end`, { transcript: [{ role: "user", content: "Refund please" }, { role: "system", content: "x" }] });
  const [ticket] = (await user("/tickets")).body;
  expect(ticket).toMatchObject({ id: "T101", customer: "Jens Jensen", reason: "Refund" });
  expect((await user(`/tickets/${ticket.id}/transcript`)).body.turns).toEqual([{ role: "user", content: "Refund please" }]);
});

test("a live handover takes its transcript from Nuance, not from the page", async () => {
  const turns = [{ role: "user" as const, content: "Real words" }];
  const transcript = vi.fn<Nuance["transcript"]>().mockResolvedValueOnce(null).mockResolvedValue(turns);
  const browser = await serve({ mintToken: async () => "st_test", transcript, end: async () => {} });
  const [jens, martin] = [browser(), browser()];
  await jens("/identify", { customerId: "jens" });
  await martin("/identify", { customerId: "martin" });
  const { callId } = (await jens("/calls", {})).body;
  expect((await jens(`/calls/${callId}/token`, {})).body).toEqual({ token: "st_test" });
  expect((await jens(`/calls/${callId}/started`, { conversationId: "../usage" })).status).toBe(400);
  expect((await jens(`/calls/${callId}/started`, { conversationId: CONVERSATION })).status).toBe(200);
  const other = (await martin("/calls", {})).body.callId;
  expect((await martin(`/calls/${other}/started`, { conversationId: CONVERSATION })).status).toBe(409);
  await jens(`/calls/${callId}/tools`, { name: "hand_over", arguments: { reason: "Help", summary: "Needs help" } });
  await jens(`/calls/${callId}/end`, { transcript: [{ role: "user", content: "Made up" }] });
  expect((await jens("/tickets/T101/transcript")).body.turns).toBeNull();
  expect((await jens("/tickets/T101/transcript")).body.turns).toEqual(turns);
  await jens("/tickets/T101/transcript");
  expect(transcript).toHaveBeenCalledTimes(2);
});

test("passes on Nuance's reason when a token is refused, without its details", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const refuse = async () => {
    throw new NuanceError(429, "credits_spent", "secret detail");
  };
  const user = (await serve({ mintToken: refuse, transcript: async () => null, end: async () => {} }))();
  await user("/identify", { customerId: "jens" });
  const { callId } = (await user("/calls", {})).body;
  expect(await user(`/calls/${callId}/token`, {})).toEqual({ status: 502, body: { message: "Something went wrong", code: "credits_spent" } });
});

test("asks Nuance for the same reviewed prompt for everyone, with an anonymous id", async () => {
  const [jens, martin] = [tokenRequest("jens"), tokenRequest("martin")];
  expect({ ...jens, end_user_id: "" }).toEqual({ ...martin, end_user_id: "" });
  expect(jens.end_user_id).toMatch(/^[0-9a-f]{32}$/);
  const fetcher = vi.fn(async () => Response.json({ detail: "no", error: { code: "app_review_refused" } }, { status: 400 }));
  await expect(createNuance("nk_test", fetcher).mintToken("jens")).rejects.toMatchObject({ status: 400, code: "app_review_refused" });
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://api.nuancelabs.ai/session-tokens");
  expect(init.headers).toMatchObject({ Authorization: "Bearer nk_test" });
});

const PASSWORD = "correct horse battery";
test("a hosted copy shows nothing without the password", async () => {
  const server = createApp({ password: PASSWORD });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, cookie = "") => fetch(base + path, { headers: { cookie } });
  const signIn = (password: string) =>
    fetch(`${base}/login`, { method: "POST", body: new URLSearchParams({ password }), redirect: "manual" });

  expect((await get("/healthz")).status).toBe(200);
  for (const path of ["/api/customers", "/api/tickets", "/api/dashboard", "/api/me", "/assets/index.js"]) expect((await get(path)).status).toBe(401);
  expect(await (await get("/handover")).text()).toContain("Enter the password");
  expect((await get("/api/tickets", "larkfield_visitor=guess")).status).toBe(401);
  expect((await signIn("wrong")).status).toBe(401);

  const response = await signIn(PASSWORD);
  expect(response.status).toBe(303);
  const cookie = response.headers.get("set-cookie")!;
  expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Lax/);
  expect((await get("/api/tickets", cookie.split(";")[0])).status).toBe(200);

  for (let i = 0; i < 29; i++) await signIn("wrong");
  expect((await signIn(PASSWORD)).status).toBe(429);
  expect((await get("/api/tickets", cookie.split(";")[0])).status).toBe(200);
});

test("stops real calls at the daily limit, and again allows them a day later", async () => {
  let time = new Date("2026-12-26T12:00:00Z");
  const mintToken = vi.fn(async () => "st_test");
  const user = (await serve({ mintToken, transcript: async () => null, end: async () => {} }, { maxCallsPerDay: 1, now: () => time }))();
  await user("/identify", { customerId: "jens" });
  const { callId } = (await user("/calls", {})).body;
  expect((await user(`/calls/${callId}/token`, {})).status).toBe(200);
  expect(await user(`/calls/${callId}/token`, {})).toMatchObject({ status: 429, body: { code: "daily_limit" } });
  expect(mintToken).toHaveBeenCalledTimes(1);
  time = new Date("2026-12-27T12:00:01Z");
  expect((await user(`/calls/${callId}/token`, {})).status).toBe(200);
});

test("ends a call that outlives its limit", async () => {
  const end = vi.fn(async () => {});
  const user = (await serve({ mintToken: async () => "st_test", transcript: async () => null, end }, { maxCallSeconds: -59.9 }))();
  await user("/identify", { customerId: "jens" });
  const { callId } = (await user("/calls", {})).body;
  await user(`/calls/${callId}/started`, { conversationId: CONVERSATION });
  await vi.waitFor(() => expect(end).toHaveBeenCalledWith(CONVERSATION));
});

test("shows PUK codes only for the customer's own lines", async () => {
  const browser = await serve();
  const [jens, nobody] = [browser(), browser()];
  expect((await nobody("/puk")).status).toBe(401);
  await jens("/identify", { customerId: "jens" });
  expect((await jens("/puk")).body.map((line: any) => line.name)).toEqual(["Jens's mobile", "Noah's mobile"]);
  expect(JSON.stringify((await jens("/me")).body)).not.toContain("puk");
});

test("two testers playing the same customer don't see each other's changes", async () => {
  const browser = await serve();
  const [one, two] = [browser(), browser()];
  for (const user of [one, two]) await user("/identify", { customerId: "jens" });
  await one("/router", { situation: "no_power" });
  expect((await one("/me")).body.router).toMatchObject({ situation: "no_power", power: false });
  expect((await two("/me")).body.router).toMatchObject({ situation: "frozen", power: true });
  await one("/router", { touch: "power" });
  expect((await one("/me")).body.router.lights).toEqual({ power: "green", internet: "green", wifi: "green" });
  expect((await one("/router", { situation: "constructor" })).status).toBe(400);
  const { callId } = (await one("/calls", {})).body;
  expect((await two(`/calls/${callId}/tools`, { name: "get_account" })).status).toBe(404);
});

test("the dashboard counts answered calls with their length and outcome", async () => {
  let time = new Date("2026-12-26T12:00:00Z");
  const nuance = { mintToken: async () => "st_test", transcript: async () => null, end: async () => {} };
  const user = (await serve(nuance, { now: () => time }))();
  await user("/identify", { customerId: "jens" });
  const unanswered = (await user("/calls", {})).body.callId;
  await user(`/calls/${unanswered}/end`, {});
  const { callId } = (await user("/calls", {})).body;
  await user(`/calls/${callId}/started`, { conversationId: CONVERSATION });
  await user(`/calls/${callId}/tools`, { name: "router_action", arguments: { action: "restart" } });
  await user(`/calls/${callId}/tools`, { name: "finish_call", arguments: { category: "Broadband", solved: true, summary: "Restarted your router." } });
  time = new Date("2026-12-26T12:03:00Z");
  expect((await user(`/calls/${callId}/end`, {})).body).toEqual({ summary: "Restarted your router.", actions: ["Restarted the router"], ticket: null });
  const { calls } = (await user("/dashboard")).body;
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ customer: "Jens Jensen", live: true, category: "Broadband", solved: true, seconds: 180 });
});
