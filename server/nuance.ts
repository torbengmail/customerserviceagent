// The two Nuance Live calls the server makes. The API key never leaves this file.
import { createHash } from "node:crypto";
import { SYSTEM_PROMPT, TOOL_INSTRUCTIONS, TOOLS } from "./agent.ts";

const API = "https://api.nuancelabs.ai";

export interface Turn {
  role: "user" | "assistant";
  content: string;
}
export interface Nuance {
  /** `person` identifies the tester to Nuance, hashed. */
  mintToken(person: string): Promise<string>;
  end(conversationId: string): Promise<void>;
  /** The call's turns, or null while Nuance is still writing them. */
  transcript(conversationId: string): Promise<Turn[] | null>;
}

export class NuanceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    detail: string,
  ) {
    super(detail);
  }
}

export function tokenRequest(person: string) {
  return {
    personality: { persona_id: "mira", system_prompt: SYSTEM_PROMPT },
    interface_setup: {
      delegation: { type: "responses", responses: { model: "default", instructions: TOOL_INSTRUCTIONS, tools: TOOLS } },
      runtime_tools: { end_call: true },
      // The agent doesn't need to see the customer, so the camera is never used or recorded.
      video: { input: { camera: false } },
    },
    end_user_id: createHash("sha256").update(`larkfield:${person}`).digest("hex").slice(0, 32),
  };
}

export function createNuance(apiKey: string, fetcher: typeof fetch = fetch): Nuance {
  async function call(path: string, body?: object): Promise<any> {
    const response = await fetcher(`${API}${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok) {
      const code = answer?.error?.code ?? answer?.code ?? null;
      throw new NuanceError(response.status, code, JSON.stringify(answer?.detail ?? "no detail"));
    }
    return answer;
  }
  return {
    async mintToken(person) {
      const { token, warnings } = await call("/session-tokens", tokenRequest(person));
      for (const warning of warnings ?? []) console.warn("Nuance warning:", warning);
      return token;
    },
    async end(conversationId) {
      await call(`/conversation/${encodeURIComponent(conversationId)}/end`, {});
    },
    async transcript(conversationId) {
      const answer = await call(`/conversation/${encodeURIComponent(conversationId)}/transcript`);
      return answer?.turns?.map(({ role, content }: Turn) => ({ role, content })) ?? null;
    },
  };
}
