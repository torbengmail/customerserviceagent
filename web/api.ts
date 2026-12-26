export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: body ? "POST" : "GET",
    headers: body && { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    // A new prompt's first token waits for Nuance's review, so allow for that.
    signal: AbortSignal.timeout(35_000),
  });
  const answer = await response.json().catch(() => null);
  // The server restarted or the password is needed again: start over.
  if (response.status === 401) location.assign("/");
  if (!response.ok) throw new RequestError(response.status, answer?.code ?? null, answer?.message ?? "Request failed");
  return answer;
}

export type CardKind = "bill" | "usage" | "plan" | "service" | "puk";
export interface PageData {
  mode: "live" | "simulated";
  /** A hosted copy, where testers share the accounts and tickets. */
  shared: boolean;
  maxCallSeconds: number;
  account: {
    name: string;
    address: string;
    monthly_total: string;
    lines: { id: string; name: string; plan: string; price_per_month: string; contract: string }[];
  };
  bills: { bills: { id: string; issued: string; total: string; status: string; charges: { charge: string; amount: string }[] }[] };
  usage: { lines: { id: string; name: string; data_used: string; data_left: string; packs_added?: string[] }[] };
  service: {
    outages: { description: string; expected_fix: string }[];
    broadband: { line: string; plan_speed: string; measured_now: string; result: string }[];
    faults: { id: string; description: string; status: string; technician_visit?: string }[];
  };
  phoneNumbers: Record<string, string>;
}
