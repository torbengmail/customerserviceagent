// The live session against a stand-in for Nuance's SDK.
import { beforeEach, expect, test, vi } from "vitest";

const sdk = vi.hoisted(() => {
  const handlers: Record<string, (value: any) => any> = {};
  return {
    handlers,
    options: null as any,
    conversation: {
      onChange: (handler: any) => (handlers.change = handler),
      onInterfaceEvent: (handler: any) => (handlers.event = handler),
      onToolCall: (handler: any) => (handlers.tool = handler),
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      append: vi.fn(async () => {}),
      sendInterfaceEvent: vi.fn(async () => {}),
      sendToolResult: vi.fn(async () => {}),
    },
  };
});
vi.mock("@nuancelabs/js-sdk", async (original) => ({
  ...(await original<object>()),
  createNuanceConversation: (options: any) => ((sdk.options = options), sdk.conversation),
}));

const { ApiError, MediaAccessError } = await import("@nuancelabs/js-sdk");
const { createLiveSession, startProblem } = await import("../web/live.ts");

const events = { onLive: vi.fn(), onCustomer: vi.fn(), onAgent: vi.fn(), onAgentDone: vi.fn(), onNotice: vi.fn(), onEnded: vi.fn() };
const runTool = vi.fn(async () => ({ output: { ok: 1 }, reply: false }));
const create = () => createLiveSession({ callId: "c1", maxCallSeconds: 900, notes: "Notes", events, runTool, video: null, audio: null });
beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

test("greets only once the agent hears the customer and is in view", async () => {
  create();
  expect(sdk.options).toMatchObject({ mediaDevices: { cameraEnabled: false }, maxSessionSeconds: 900 });
  sdk.handlers.change!({ type: "avatar-presented" });
  expect(sdk.conversation.append).not.toHaveBeenCalled();
  sdk.handlers.event!({ type: "session.started" });
  await vi.waitFor(() => expect(sdk.conversation.sendInterfaceEvent).toHaveBeenCalledTimes(1));
  expect(sdk.conversation.append).toHaveBeenCalledWith("thinking", "Notes");
  expect(events.onLive).toHaveBeenCalledTimes(1);
});

test("answers a tool call and passes on whether to reply", async () => {
  create();
  await sdk.handlers.tool!({ callId: "t1", name: "show_card", arguments: null });
  expect(runTool).toHaveBeenCalledWith("show_card", {});
  expect(sdk.conversation.sendToolResult).toHaveBeenCalledWith("t1", { ok: 1 }, { reply: false });
});

test("captions: full text, pieces as a fallback, and corrections", () => {
  create();
  const heard = (event: object) => sdk.handlers.event!({ type: "session.input_transcript.done", ...event });
  sdk.handlers.event!({ type: "session.input_transcript.delta", delta: " my" });
  sdk.handlers.event!({ type: "session.input_transcript.delta", delta: " bill" });
  heard({ event_id: "e1" });
  heard({ event_id: "e2", replaces_event_id: "e1", transcript: "My bill?" });
  expect(events.onCustomer.mock.calls).toEqual([["e1", "my bill"], ["e1", "My bill?"]]);
});

test("gives up when the agent never answers", async () => {
  vi.useFakeTimers();
  create();
  sdk.handlers.change!({ type: "state-changed", state: "connected" });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(events.onEnded).toHaveBeenCalledWith("The agent didn't answer. Please start a new call.");
  expect(sdk.conversation.disconnect).toHaveBeenCalled();
});

const goLive = async () => {
  create();
  sdk.handlers.change!({ type: "avatar-presented" });
  sdk.handlers.event!({ type: "session.started" });
  await vi.advanceTimersByTimeAsync(0);
  sdk.conversation.append.mockClear();
  sdk.conversation.sendInterfaceEvent.mockClear();
};
const customerSays = (id: string) => sdk.handlers.event!({ type: "session.input_transcript.done", event_id: id, transcript: "Hello" });

test("asks once whether a silent customer is there, then hangs up", async () => {
  vi.useFakeTimers();
  await goLive();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sdk.conversation.sendInterfaceEvent).toHaveBeenCalledTimes(1);
  sdk.handlers.event!({ type: "session.output_transcript.delta", delta: "Still there?" });
  await vi.advanceTimersByTimeAsync(29_000);
  expect(events.onEnded).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(events.onEnded).toHaveBeenCalledWith("We ended the call because it went quiet.");
  expect(sdk.conversation.disconnect).toHaveBeenCalledTimes(1);
});

test("a customer who answers the check stays on the call", async () => {
  vi.useFakeTimers();
  await goLive();
  await vi.advanceTimersByTimeAsync(80_000);
  customerSays("e1");
  await vi.advanceTimersByTimeAsync(59_000);
  expect(events.onEnded).not.toHaveBeenCalled();
});

test("reminds the agent to stay on topic after five turns without a lookup", async () => {
  vi.useFakeTimers();
  await goLive();
  for (const id of ["1", "2", "3", "4"]) customerSays(id);
  expect(sdk.conversation.append).not.toHaveBeenCalled();
  await sdk.handlers.tool!({ callId: "t1", name: "get_bills", arguments: {} });
  for (const id of ["5", "6", "7", "8"]) customerSays(id);
  expect(sdk.conversation.append).not.toHaveBeenCalled();
  customerSays("9");
  expect(sdk.conversation.append).toHaveBeenCalledTimes(1);
});

test("tells the customer once why a call ended", async () => {
  const session = create();
  sdk.handlers.change!({ type: "session-ended", reason: "policy-violation", message: "Policy words" });
  await session.hangUp();
  expect(events.onEnded.mock.calls).toEqual([["Policy words"]]);
});

test("explains why a call can't start", () => {
  expect(startProblem(new ApiError(429, "full", { code: "capacity_unavailable" }))).toMatch(/busy/);
  expect(startProblem(new ApiError(429, "no", { code: "credits_spent" }))).toMatch(/credits_spent/);
  expect(startProblem(Object.assign(Object.create(MediaAccessError.prototype), { reason: "permission-denied" }))).toMatch(/Allow it/);
});
