// Runs the agent's tools. The customer always comes from the caller's session,
// never from the agent's arguments.
import { money, spokenDate, type Db } from "./data.ts";
import { cleanResult } from "./phone.ts";

export interface ToolContext {
  db: Db;
  customerId: string;
  callId: string;
  now: Date;
}
type Args = Record<string, unknown>;
type Row = Record<string, any>;

/** A problem the agent may tell the customer about. */
export class ToolError extends Error {}

function getAccount({ db, customerId, now }: ToolContext) {
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId) as Row;
  const lines = db
    .prepare("SELECT l.*, p.price, p.details FROM lines l JOIN plans p ON p.name = l.plan WHERE customer_id = ? ORDER BY l.id")
    .all(customerId) as Row[];
  return {
    name: customer.name,
    address: customer.address,
    customer_since: customer.customer_since,
    monthly_total: money(lines.reduce((sum, line) => sum + line.price, 0)),
    lines: lines.map((line) => {
      const monthsLeft = line.contract_end ? fullMonthsUntil(now, line.contract_end) : 0;
      return {
        id: line.id,
        name: line.label,
        plan: line.plan,
        price_per_month: money(line.price),
        includes: line.details,
        contract: line.contract_end ? `ends on ${spokenDate(line.contract_end)}` : "no contract, 30 days of notice",
        fee_for_leaving_today: money(Math.round((line.price * monthsLeft) / 2)),
      };
    }),
  };
}

/** Whole months from `now` up to `end`. */
export function fullMonthsUntil(now: Date, end: string): number {
  const last = new Date(`${end}T00:00:00Z`);
  // A contract runs through its last day, so count up to the day after it.
  last.setUTCDate(last.getUTCDate() + 1);
  const months = (last.getUTCFullYear() - now.getUTCFullYear()) * 12 + last.getUTCMonth() - now.getUTCMonth();
  return Math.max(0, last.getUTCDate() < now.getUTCDate() ? months - 1 : months);
}

function getBills({ db, customerId, now }: ToolContext, args: Args) {
  const months = Math.min(6, Math.max(1, Math.trunc(Number(args.months ?? 2)) || 2));
  const rows = db.prepare("SELECT * FROM bills WHERE customer_id = ? ORDER BY issued DESC").all(customerId) as Row[];
  const bills = rows.map((bill) => {
    const items = db.prepare("SELECT description, amount FROM bill_items WHERE bill_id = ?").all(bill.id) as Row[];
    return { ...bill, items, total: items.reduce((sum, item) => sum + item.amount, 0) } as Row;
  });
  const [latest, previous] = bills as [Row, Row];
  const today = now.toISOString().slice(0, 10);
  const amounts = (bill: Row) => new Map<string, number>(bill.items.map((item: Row) => [item.description, item.amount]));
  const [after, before] = [amounts(latest), amounts(previous)];
  const changes = [...new Set([...after.keys(), ...before.keys()])]
    .map((description) => ({ description, cents: (after.get(description) ?? 0) - (before.get(description) ?? 0) }))
    .filter((change) => change.cents !== 0)
    .map((change) => ({ charge: change.description, difference: money(change.cents) }));
  const difference = latest.total - previous.total;
  return {
    latest_compared_with_previous:
      difference === 0
        ? "The same amount."
        : `${money(Math.abs(difference))} ${difference > 0 ? "higher" : "lower"}.`,
    changes,
    bills: bills.slice(0, months).map((bill) => ({
      id: bill.id,
      issued: spokenDate(bill.issued),
      total: money(bill.total),
      status: bill.paid_on
        ? `paid on ${spokenDate(bill.paid_on)}`
        : bill.due < today
          ? `overdue since ${spokenDate(bill.due)}`
          : `due on ${spokenDate(bill.due)}`,
      charges: bill.items.map((item: Row) => ({ charge: item.description, amount: money(item.amount) })),
    })),
  };
}

function getUsage({ db, customerId }: ToolContext) {
  const lines = db
    .prepare(
      `SELECT l.id, l.label, p.kind, p.allowance_gb, u.* FROM lines l
       JOIN plans p ON p.name = l.plan JOIN usage u ON u.line_id = l.id
       WHERE l.customer_id = ? ORDER BY l.id`,
    )
    .all(customerId) as Row[];
  const gb = (amount: number) => `${Math.round(amount * 10) / 10} GB`;
  return {
    period: "this month so far",
    lines: lines.map((line) => {
      if (line.kind === "broadband") {
        return { id: line.id, name: line.label, data_used: gb(line.data_gb), data_left: "unlimited" };
      }
      const packs = db
        .prepare("SELECT p.* FROM line_packs lp JOIN packs p ON p.id = lp.pack_id WHERE lp.line_id = ?")
        .all(line.id) as Row[];
      const extra = packs.filter((pack) => !pack.roaming).reduce((sum, pack) => sum + pack.extra_gb, 0);
      const allowance = line.allowance_gb === null ? null : line.allowance_gb + extra;
      return {
        id: line.id,
        name: line.label,
        data_used: gb(line.data_gb),
        data_left: allowance === null ? "unlimited" : `${gb(Math.max(0, allowance - line.data_gb))} of ${gb(allowance)}`,
        call_minutes: line.call_minutes,
        roaming_data_used: gb(line.roaming_gb),
        packs_added: packs.map((pack) => pack.name),
      };
    }),
    packs_that_can_be_added: (db.prepare("SELECT * FROM packs").all() as Row[]).map((pack) => ({
      id: pack.id,
      name: pack.name,
      price: money(pack.price),
      details: pack.details,
    })),
  };
}

function checkService({ db, customerId }: ToolContext) {
  const outages = db
    .prepare("SELECT o.* FROM outages o JOIN customers c ON c.area = o.area WHERE c.id = ?")
    .all(customerId) as Row[];
  const broadband = db
    .prepare(
      `SELECT l.label, p.speed_mbps, u.measured_mbps FROM lines l
       JOIN plans p ON p.name = l.plan JOIN usage u ON u.line_id = l.id
       WHERE l.customer_id = ? AND p.kind = 'broadband'`,
    )
    .all(customerId) as Row[];
  const faults = db.prepare("SELECT * FROM faults WHERE customer_id = ?").all(customerId) as Row[];
  return {
    outages: outages.map((outage) => ({
      description: outage.description,
      started: spokenDate(outage.started),
      expected_fix: spokenDate(outage.expected_fix),
    })),
    broadband: broadband.map((line) => ({
      line: line.label,
      plan_speed: `${line.speed_mbps} megabits per second`,
      measured_now: `${line.measured_mbps} megabits per second`,
      result:
        line.measured_mbps === 0
          ? "no connection"
          : line.measured_mbps < line.speed_mbps / 2
            ? "well below the plan speed"
            : "normal",
    })),
    faults: faults.map((fault) => ({
      id: fault.id,
      description: fault.description,
      status: fault.status,
      ...(fault.visit ? { technician_visit: spokenDate(fault.visit) } : {}),
    })),
  };
}

const STOP_WORDS = new Set(
  "a an and are at be can do does for from how i if in is it me my of on or the to want we what when with you your much cost".split(" "),
);
const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
    // Crude stemming, so "cancelling" finds "cancel" and "charges" finds "charge".
    .map((word) => (word.length > 4 ? word.replace(/(ling|ing|ed|es|s|e)$/, "") : word));

function searchHelp({ db }: ToolContext, args: Args) {
  if (typeof args.query !== "string" || !args.query.trim()) throw new ToolError("The search needs some keywords");
  const wanted = [...new Set(words(args.query))];
  const results = (db.prepare("SELECT * FROM articles").all() as Row[])
    .map((article) => {
      const title = new Set(words(article.title));
      const body = new Set(words(article.body));
      const score = wanted.reduce((sum, word) => sum + (title.has(word) ? 3 : 0) + (body.has(word) ? 1 : 0), 0);
      return { article, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ article }) => ({ title: article.title, text: article.body }));
  return results.length ? { results } : { results, note: "No article covers this. Do not guess the answer." };
}

function addPack({ db, customerId, now }: ToolContext, args: Args) {
  const line = db
    .prepare("SELECT l.*, p.kind FROM lines l JOIN plans p ON p.name = l.plan WHERE l.id = ? AND l.customer_id = ?")
    .get(String(args.line_id), customerId) as Row | undefined;
  if (!line) throw new ToolError("This customer has no line with that id");
  if (line.kind !== "mobile") throw new ToolError("Packs can only be added to a mobile line");
  const pack = db.prepare("SELECT * FROM packs WHERE id = ?").get(String(args.pack_id)) as Row | undefined;
  if (!pack) throw new ToolError("There is no pack with that id");
  const agreed = Number(String(args.agreed_price ?? "").replace(/[$\s]/g, "") || NaN);
  if (Math.round(agreed * 100) !== pack.price) {
    throw new ToolError(`The pack costs ${money(pack.price)}. Tell the customer this price and ask again`);
  }
  const { changes } = db
    .prepare("INSERT OR IGNORE INTO line_packs VALUES (?, ?, ?)")
    .run(line.id, pack.id, now.toISOString().slice(0, 10));
  return {
    result: changes ? "added" : "already active on this line, so it was not added or charged again",
    pack: pack.name,
    line: line.label,
    price: money(pack.price),
    charged: "on the next bill",
  };
}

function handOver({ db, customerId, callId, now }: ToolContext, args: Args) {
  const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 200) : "";
  const summary = typeof args.summary === "string" ? args.summary.trim().slice(0, 4000) : "";
  if (!reason || !summary) throw new ToolError("The handover needs a reason and a summary");
  const existing = db.prepare("SELECT id FROM tickets WHERE call_id = ?").get(callId) as Row | undefined;
  if (existing) {
    db.prepare("UPDATE tickets SET reason = ?, summary = ? WHERE id = ?").run(reason, summary, existing.id);
    return { result: "ticket updated", ticket: existing.id };
  }
  const { total } = db.prepare("SELECT COUNT(*) AS total FROM tickets").get() as { total: number };
  const id = `T${101 + total}`;
  db.prepare("INSERT INTO tickets VALUES (?, ?, ?, ?, ?, ?)").run(id, callId, customerId, now.toISOString(), reason, summary);
  return { result: "ticket created", ticket: id, next: "A colleague will follow up after the call" };
}

const RUNNERS: Record<string, (context: ToolContext, args: Args) => object> = {
  get_account: getAccount,
  get_bills: getBills,
  get_usage: getUsage,
  check_service: checkService,
  search_help: searchHelp,
  add_pack: addPack,
  hand_over: handOver,
};

/** Runs one tool call. Always returns a result the agent can use, never throws. */
export function runTool(context: ToolContext, name: string, args: Args): Record<string, unknown> {
  const run = Object.hasOwn(RUNNERS, name) ? RUNNERS[name] : undefined;
  try {
    if (!run) throw new ToolError("There is no such tool");
    return cleanResult(run(context, args)) as Record<string, unknown>;
  } catch (error) {
    if (!(error instanceof ToolError)) console.error(`Tool ${name} failed:`, error);
    const message = error instanceof ToolError ? error.message : "The lookup failed. Try again";
    return { error: { message } };
  }
}

/** Everything the page may show the signed-in customer, phone numbers included. */
export function pageData(context: ToolContext) {
  const { db, customerId } = context;
  const numbers = db.prepare("SELECT id, phone_number FROM lines WHERE customer_id = ?").all(customerId) as Row[];
  return {
    account: getAccount(context),
    bills: getBills(context, { months: 1 }),
    usage: getUsage(context),
    service: checkService(context),
    phoneNumbers: Object.fromEntries(numbers.map((line) => [line.id, line.phone_number])),
  };
}

/**
 * PUK codes, for the page only. No tool returns them: calls are recorded, so
 * the agent must never know or say one. Before real customers use this, ask
 * for a secure identification first.
 */
export function pukCodes({ db, customerId }: ToolContext) {
  return db
    .prepare("SELECT id, label AS name, phone_number AS phoneNumber, puk FROM lines WHERE customer_id = ? AND puk IS NOT NULL ORDER BY id")
    .all(customerId);
}

/** The notes the agent gets when the call starts. Nuance allows 2,000 characters. */
export function openingNotes(context: ToolContext): string {
  const account = getAccount(context);
  const service = checkService(context);
  const [bill] = getBills(context, { months: 1 }).bills;
  const first = context.db.prepare("SELECT first_name FROM customers WHERE id = ?").get(context.customerId) as Row;
  const notes = [
    `Notes about this customer. First name: ${first.first_name}. Customer since ${account.customer_since}.`,
    `Lines: ${account.lines.map((line) => `${line.name} on ${line.plan}`).join("; ")}.`,
    `Latest bill: ${bill?.total}, ${bill?.status}.`,
    ...service.outages.map((outage) => `Outage at their address: ${outage.description} Expected fix: ${outage.expected_fix}.`),
    "Look up anything else you need.",
  ].join(" ");
  return (cleanResult(notes) as string).slice(0, 2000);
}
