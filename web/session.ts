// What the page needs from a call, whoever is on the other end.
import type { CardKind } from "./api.ts";

export interface SessionEvents {
  /** The agent can hear the customer. */
  onLive(): void;
  /** The whole of what the customer said; a later text with the same id corrects it. */
  onCustomer(id: string, text: string): void;
  /** The next words of the agent's current reply. */
  onAgent(words: string): void;
  onAgentDone(): void;
  /** Something the customer should know while the call goes on, or null when it is over. */
  onNotice(text: string | null): void;
  onEnded(message: string): void;
}
export interface SessionSetup {
  callId: string;
  maxCallSeconds: number;
  notes: string;
  events: SessionEvents;
  runTool(name: string, args: Record<string, unknown>): Promise<ToolAnswer>;
  video: HTMLVideoElement | null;
  audio: HTMLAudioElement | null;
}
export interface ToolAnswer {
  output: Record<string, any>;
  /** False when the agent has nothing to say about the result. */
  reply: boolean;
}
export interface Session {
  start(): Promise<void>;
  type(text: string): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  hangUp(): Promise<void>;
}
/** The call couldn't start; the message is written for the customer. */
export class StartError extends Error {}

export const isCardKind = (kind: unknown): kind is CardKind =>
  kind === "bill" || kind === "usage" || kind === "plan" || kind === "service" || kind === "puk";
