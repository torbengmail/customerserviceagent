// A real call: Nuance Live in the browser, through its SDK.
import {
  ActiveSessionError,
  ApiError,
  createNuanceConversation,
  JoinTimeoutError,
  MaintenanceError,
  MediaAccessError,
  PolicyCurfewError,
  WebRTCUnavailableError,
} from "@nuancelabs/js-sdk";
import { api, RequestError } from "./api.ts";
import { StartError, type Session, type SessionSetup } from "./session.ts";

/** Nuance's advice: start again if the persona hasn't begun this long after connecting. */
const START_TIMEOUT_MS = 30_000;
// Calls are billed by the second, so a silent or aimless one shouldn't run on.
const SILENCE_MS = 60_000;
const SILENCE_AFTER_CHECK_MS = 30_000;
/** Real questions need a lookup, so this many turns without one is worth a check. */
const TURNS_WITHOUT_LOOKUP = 5;

export function startProblem(error: unknown): string {
  if (error instanceof MediaAccessError) {
    return error.reason === "permission-denied"
      ? "Your browser blocked the microphone. Allow it in the address bar, then try again."
      : "We couldn't open your microphone. Check that it's connected and not in use, then try again.";
  }
  if (error instanceof ActiveSessionError) return "All agents are busy right now. Try again in a few minutes.";
  if (error instanceof JoinTimeoutError) return "The call didn't connect. A VPN or privacy extension may be blocking it.";
  if (error instanceof WebRTCUnavailableError) return "This browser can't make video calls. Try Chrome, Edge, Firefox or Safari.";
  if (error instanceof MaintenanceError) return error.message;
  if (error instanceof PolicyCurfewError) return "New calls are paused for now. Try again later.";
  if (error instanceof ApiError || error instanceof RequestError) {
    if (["capacity_unavailable", "busy", "unavailable", "start_limit", "concurrency_limit"].includes(error.code ?? "")) {
      return "All agents are busy right now. Try again in a few minutes.";
    }
    if (error.code === "daily_limit") return "This demo has used all its calls for today. Try again tomorrow.";
    return `The call couldn't start${error.code ? ` (${error.code})` : ""}. Try again, or check the server's log.`;
  }
  return "The call couldn't start. Try again.";
}

function endMessage(reason: string, message?: string): string {
  if (message && (reason === "policy-violation" || reason === "age-check")) return message;
  if (reason === "time-limit") return "The call reached its time limit.";
  if (reason === "connection-lost") return "The connection was lost.";
  return "The call has ended.";
}

export function createLiveSession({ callId, notes, events, runTool, maxCallSeconds, video, audio }: SessionSetup): Session {
  let hearing = false;
  let inView = false;
  let greeted = false;
  let over = false;
  let connectedTimer: ReturnType<typeof setTimeout> | undefined;
  let heard = "";
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let checkingSilence = false;
  let turnsWithoutLookup = 0;
  let turn = 0;

  const conversation = createNuanceConversation({
    token: async () => (await api<{ token: string }>(`/calls/${callId}/token`, {})).token,
    visitorId: false,
    maxSessionSeconds: maxCallSeconds,
    mediaDevices: { cameraEnabled: false },
  });

  function end(message: string) {
    if (over) return;
    over = true;
    clearTimeout(connectedTimer);
    clearTimeout(silenceTimer);
    events.onEnded(message);
  }

  /** Restarts the silence clock. The agent's own "are you still there?" doesn't reset the check. */
  function active(byCustomer: boolean) {
    if (over || !greeted) return;
    if (byCustomer) checkingSilence = false;
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(
      () => {
        if (checkingSilence) {
          end("We ended the call because it went quiet.");
          void conversation.disconnect();
          return;
        }
        checkingSilence = true;
        conversation
          .sendInterfaceEvent({ type: "response.create", response: { instructions: "Ask in a few words if the customer is still there." } })
          .catch(console.warn);
        active(false);
      },
      checkingSilence ? SILENCE_AFTER_CHECK_MS : SILENCE_MS,
    );
  }

  function countTurn() {
    if (++turnsWithoutLookup < TURNS_WITHOUT_LOOKUP) return;
    turnsWithoutLookup = 0;
    conversation
      .append(
        "thinking",
        "The last few turns needed no lookup. If the customer is off topic, say you can only help with their Larkfield service, say goodbye and end the call. If they are on topic, carry on.",
      )
      .catch(console.warn);
  }

  // Nothing may be sent before session.started, and the persona never speaks
  // first, so greet once it both hears the customer and is in view.
  async function greet() {
    if (greeted || !hearing || !inView) return;
    greeted = true;
    clearTimeout(connectedTimer);
    events.onLive();
    active(false);
    await conversation.append("thinking", notes);
    await conversation.sendInterfaceEvent({
      type: "response.create",
      response: { instructions: "Greet the customer by first name, say you are Mira from Larkfield, tell them about an outage at their address if the notes mention one, and ask how you can help." },
    });
  }

  conversation.onChange((event) => {
    switch (event.type) {
      case "session-created":
        api(`/calls/${callId}/started`, { conversationId: event.id }).catch(console.error);
        break;
      case "tracks-changed":
        if (video) conversation.avatar.videoTrack?.attach(video);
        if (audio) conversation.avatar.audioTrack?.attach(audio);
        break;
      case "avatar-presented":
        inView = true;
        greet().catch(console.error);
        break;
      case "state-changed":
        if (event.state === "connected" && !greeted) {
          connectedTimer = setTimeout(() => {
            end("The agent didn't answer. Please start a new call.");
            void conversation.disconnect();
          }, START_TIMEOUT_MS);
        }
        break;
      case "join-slow":
        events.onNotice("Still connecting. A VPN or privacy extension can slow this down.");
        break;
      case "network-changed":
        events.onNotice(event.quality === "good" ? null : "Your connection is weak, so the call may stutter.");
        break;
      case "mic-silent-changed":
        events.onNotice(event.silent ? "We can't hear your microphone. You can type instead." : null);
        break;
      case "media-failed":
        events.onNotice("Your microphone isn't available. You can type instead.");
        break;
      case "session-ended":
        end(endMessage(event.reason, event.message));
        break;
    }
  });

  conversation.onInterfaceEvent((event) => {
    switch (event.type) {
      case "session.started":
        hearing = true;
        greet().catch(console.error);
        break;
      case "session.input_transcript.delta":
        heard += String(event.delta ?? "");
        active(true);
        break;
      case "session.input_transcript.done": {
        // The docs don't name the field with the full text, so fall back to the pieces.
        const full = [event.transcript, event.text, heard].find((value) => typeof value === "string" && value.trim());
        heard = "";
        if (full) events.onCustomer(String(event.replaces_event_id ?? event.event_id ?? `turn-${++turn}`), String(full).trim());
        active(true);
        // A correction of an earlier turn isn't a new one.
        if (full && !event.replaces_event_id) countTurn();
        break;
      }
      case "session.output_transcript.delta":
        events.onAgent(String(event.delta ?? ""));
        active(false);
        break;
      case "session.output_audio.done":
        events.onAgentDone();
        break;
      case "error":
        console.warn("Nuance refused an event:", event.error);
        break;
    }
  });

  conversation.onToolCall(async (call) => {
    turnsWithoutLookup = 0;
    active(false);
    const { output, reply } = await runTool(call.name, call.arguments ?? {});
    // The call may have ended while the tool ran.
    await conversation.sendToolResult(call.callId, output, { reply }).catch(console.warn);
  });

  return {
    async start() {
      try {
        await conversation.connect();
      } catch (error) {
        if (over) return; // The customer cancelled while it was starting.
        over = true;
        clearTimeout(connectedTimer);
        console.error(error);
        throw new StartError(startProblem(error));
      }
    },
    async type(text) {
      active(true);
      countTurn();
      await conversation.sendInterfaceEvent({
        type: "response.item.create",
        item: { type: "message", role: "user", content: text },
      });
      await conversation.sendInterfaceEvent({ type: "response.create" });
    },
    async setMuted(muted) {
      await (muted ? conversation.user.muteAudio() : conversation.user.unmuteAudio());
    },
    async hangUp() {
      end("You ended the call.");
      await conversation.disconnect();
    },
  };
}
