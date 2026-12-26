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
    // Lets the end of a call through when the customer closes the page.
    keepalive: path.endsWith("/end") && JSON.stringify(body).length < 60_000,
  });
  const answer = await response.json().catch(() => null);
  // The server restarted or the password is needed again: start over.
  if (response.status === 401) location.assign("/");
  if (!response.ok) throw new RequestError(response.status, answer?.code ?? null, answer?.message ?? "Request failed");
  return answer;
}

/** What the customer gets in writing after the call. */
export interface Receipt {
  summary: string | null;
  actions: string[];
  ticket: string | null;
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
    lines: { id: string; name: string; plan: string; price_per_month: string; contract: string; sim?: string; sim_order?: string; roaming?: string; paid_services_from_other_companies?: string }[];
    offers: { id: string; title: string; status: string }[];
  };
  bills: { bills: { id: string; issued: string; total: string; status: string; still_to_pay?: string; charges: { charge: string; amount: string }[]; credits: { for: string; amount: string }[] }[] };
  usage: { lines: { id: string; name: string; data_used: string; data_left: string; packs_added?: string[] }[] };
  service: {
    outages: { description: string; expected_fix: string }[];
    broadband: { line: string; plan_speed: string; speed_to_router: string; speed_on_wifi: string; finding: string };
    technician_visits: { id: string; reason: string; time: string }[];
  };
  router: { situation: string; power: boolean; cable: boolean; lights: Record<"power" | "internet" | "wifi", "green" | "red" | "off"> };
  /** What a tester can choose to be wrong with the broadband. */
  situations: Record<string, string>;
  phoneNumbers: Record<string, string>;
}
