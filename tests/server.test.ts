import type { AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { createDb } from "../server/data.ts";
import { createNuance, NuanceError, tokenRequest, type Nuance } from "../server/nuance.ts";

const closing: (() => void)[] = [];
afterEach(() => closing.splice(0).forEach((close) => close()));

async function serve(nuance?: Nuance) {
  const server = createApp({ db: createDb(), nuance });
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
  const [emma, daniel, nobody] = [browser(), browser(), browser()];
  expect((await nobody("/me")).status).toBe(401);
  expect((await nobody("/calls", {})).status).toBe(401);
  expect((await nobody("/identify", { customerId: "root" })).status).toBe(400);
  await emma("/identify", { customerId: "emma" });
  await daniel("/identify", { customerId: "daniel" });
  const { callId } = (await emma("/calls", {})).body;
  const ask = { name: "get_account", arguments: { customer_id: "daniel" } };
  expect((await emma(`/calls/${callId}/tools`, ask)).body.name).toBe("Emma Larsen");
  expect((await daniel(`/calls/${callId}/tools`, ask)).status).toBe(404);
  expect((await nobody(`/calls/${callId}/tools`, ask)).status).toBe(401);
});

test("a simulated handover keeps the page's transcript", async () => {
  const user = (await serve())();
  await user("/identify", { customerId: "emma" });
  const { callId } = (await user("/calls", {})).body;
  await user(`/calls/${callId}/tools`, { name: "hand_over", arguments: { reason: "Refund", summary: "Wants money back" } });
  await user(`/calls/${callId}/end`, { transcript: [{ role: "user", content: "Refund please" }, { role: "system", content: "x" }] });
  const [ticket] = (await user("/tickets")).body;
  expect(ticket).toMatchObject({ id: "T101", customer: "Emma Larsen", reason: "Refund" });
  expect((await user(`/tickets/${ticket.id}/transcript`)).body.turns).toEqual([{ role: "user", content: "Refund please" }]);
});

test("a live handover takes its transcript from Nuance, not from the page", async () => {
  const turns = [{ role: "user" as const, content: "Real words" }];
  const transcript = vi.fn<Nuance["transcript"]>().mockResolvedValueOnce(null).mockResolvedValue(turns);
  const browser = await serve({ mintToken: async () => "st_test", transcript });
  const [emma, daniel] = [browser(), browser()];
  await emma("/identify", { customerId: "emma" });
  await daniel("/identify", { customerId: "daniel" });
  const { callId } = (await emma("/calls", {})).body;
  expect((await emma(`/calls/${callId}/token`, {})).body).toEqual({ token: "st_test" });
  expect((await emma(`/calls/${callId}/started`, { conversationId: "../usage" })).status).toBe(400);
  expect((await emma(`/calls/${callId}/started`, { conversationId: CONVERSATION })).status).toBe(200);
  const other = (await daniel("/calls", {})).body.callId;
  expect((await daniel(`/calls/${other}/started`, { conversationId: CONVERSATION })).status).toBe(409);
  await emma(`/calls/${callId}/tools`, { name: "hand_over", arguments: { reason: "Help", summary: "Needs help" } });
  await emma(`/calls/${callId}/end`, { transcript: [{ role: "user", content: "Made up" }] });
  expect((await emma("/tickets/T101/transcript")).body.turns).toBeNull();
  expect((await emma("/tickets/T101/transcript")).body.turns).toEqual(turns);
  await emma("/tickets/T101/transcript");
  expect(transcript).toHaveBeenCalledTimes(2);
});

test("passes on Nuance's reason when a token is refused, without its details", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const refuse = async () => {
    throw new NuanceError(429, "credits_spent", "secret detail");
  };
  const user = (await serve({ mintToken: refuse, transcript: async () => null }))();
  await user("/identify", { customerId: "emma" });
  const { callId } = (await user("/calls", {})).body;
  expect(await user(`/calls/${callId}/token`, {})).toEqual({ status: 502, body: { message: "Something went wrong", code: "credits_spent" } });
});

test("asks Nuance for the same reviewed prompt for everyone, with an anonymous id", async () => {
  const [emma, daniel] = [tokenRequest("emma"), tokenRequest("daniel")];
  expect({ ...emma, end_user_id: "" }).toEqual({ ...daniel, end_user_id: "" });
  expect(emma.end_user_id).toMatch(/^[0-9a-f]{32}$/);
  const fetcher = vi.fn(async () => Response.json({ detail: "no", error: { code: "app_review_refused" } }, { status: 400 }));
  await expect(createNuance("nk_test", fetcher).mintToken("emma")).rejects.toMatchObject({ status: 400, code: "app_review_refused" });
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://api.nuancelabs.ai/session-tokens");
  expect(init.headers).toMatchObject({ Authorization: "Bearer nk_test" });
});
