// Runs the agent's tools. The customer always comes from the caller's session,
// never from the agent's arguments. Lookups are here, changes in actions.ts.
import { ACTIONS } from "./actions.ts";
import { addDays, iso, money, spokenDate, type Db } from "./data.ts";
import { cleanResult } from "./phone.ts";
import { diagnose, routerForPage, SITUATIONS } from "./router.ts";

export interface ToolContext {
  /** This tester's copy of the accounts. */
  db: Db;
  /** The calls and tickets of all testers. */
  log: Db;
  customerId: string;
  callId: string;
  now: Date;
}
export type Args = Record<string, unknown>;
export type Row = Record<string, any>;
export type Tool = (context: ToolContext, args: Args) => object;

/** A problem the agent may tell the customer about. */
export class ToolError extends Error {}

/** One of the customer's own lines, with its plan. */
export function ownLine({ db, customerId }: ToolContext, id: unknown): Row {
  const line = db
    .prepare("SELECT l.*, p.kind, p.price, p.allowance_gb, p.speed_mbps FROM lines l JOIN plans p ON p.name = l.plan WHERE l.id = ? AND l.customer_id = ?")
    .get(String(id), customerId) as Row | undefined;
  if (!line) throw new ToolError("This customer has no line with that id");
  return line;
}

function getAccount({ db, log, customerId, now }: ToolContext) {
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId) as Row;
  const lines = db
    .prepare("SELECT l.*, p.price, p.details, p.kind FROM lines l JOIN plans p ON p.name = l.plan WHERE customer_id = ? ORDER BY l.id")
    .all(customerId) as Row[];
  const offers = db.prepare("SELECT * FROM offers WHERE customer_id = ?").all(customerId) as Row[];
  const discount = offers.filter((offer) => offer.accepted).reduce((sum, offer) => sum + offer.monthly_discount, 0);
  const contacts = db.prepare("SELECT * FROM contacts WHERE customer_id = ? ORDER BY day DESC LIMIT 5").all(customerId) as Row[];
  const tickets = contacts.flatMap((contact) => log.prepare("SELECT id, reason FROM tickets WHERE call_id = ?").all(contact.call_id) as Row[]);
  return {
    name: customer.name,
    address: customer.address,
    customer_since: customer.customer_since,
    loyalty: customer.loyalty,
    monthly_total: money(lines.reduce((sum, line) => sum + line.price, 0) - discount),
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
        ...(line.kind === "mobile" && {
          sim: line.sim,
          ...(line.sim_order && { sim_order: line.sim_order }),
          roaming: line.roaming ? "on" : "off",
          paid_services_from_other_companies: line.paid_services ? "allowed" : "blocked",
        }),
      };
    }),
    offers: offers.map((offer) => ({
      id: offer.id,
      title: offer.title,
      details: offer.details,
      status: offer.accepted ? "accepted" : "available, only mention it if the customer thinks about leaving or finds it too expensive",
    })),
    earlier_contacts: contacts.map((contact) => ({ date: spokenDate(contact.day), topic: contact.topic, outcome: contact.outcome })),
    open_tickets: tickets,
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

/** The customer's bills, newest first, with amounts in cents. */
export function readBills({ db, customerId }: ToolContext): Row[] {
  return (db.prepare("SELECT * FROM bills WHERE customer_id = ? ORDER BY issued DESC").all(customerId) as Row[]).map((bill) => {
    const items = db.prepare("SELECT description, amount FROM bill_items WHERE bill_id = ?").all(bill.id) as Row[];
    const credits = db.prepare("SELECT charge, amount FROM credits WHERE bill_id = ?").all(bill.id) as Row[];
    const arrangement = db.prepare("SELECT terms FROM arrangements WHERE bill_id = ?").get(bill.id) as Row | undefined;
    const sum = (rows: Row[]) => rows.reduce((total, row) => total + row.amount, 0);
    return { ...bill, items, credits, arrangement: arrangement?.terms, total: sum(items), credited: sum(credits) };
  });
}

function getBills(context: ToolContext, args: Args) {
  const months = Math.min(6, Math.max(1, Math.trunc(Number(args.months ?? 2)) || 2));
  const bills = readBills(context);
  const [latest, previous] = bills as [Row, Row];
  const today = iso(context.now);
  const amounts = (bill: Row) => new Map<string, number>(bill.items.map((item: Row) => [item.description, item.amount]));
  const [after, before] = [amounts(latest), amounts(previous)];
  const changes = [...new Set([...after.keys(), ...before.keys()])]
    .map((description) => ({ description, cents: (after.get(description) ?? 0) - (before.get(description) ?? 0) }))
    .filter((change) => change.cents !== 0)
    .map((change) => ({ charge: change.description, difference: money(change.cents) }));
  const difference = latest.total - previous.total;
  return {
    latest_compared_with_previous:
      difference === 0 ? "The same amount." : `${money(Math.abs(difference))} ${difference > 0 ? "higher" : "lower"}.`,
    changes,
    bills: bills.slice(0, months).map((bill) => ({
      id: bill.id,
      issued: spokenDate(bill.issued),
      total: money(bill.total),
      status: bill.paid_on
        ? `paid on ${spokenDate(bill.paid_on)}`
        : (bill.arrangement ??
          (bill.due < today ? `overdue since ${spokenDate(bill.due)}` : `due on ${spokenDate(bill.due)}`)),
      ...(!bill.paid_on && { still_to_pay: money(bill.total - bill.credited) }),
      charges: bill.items.map((item: Row) => ({ charge: item.description, amount: money(item.amount) })),
      credits: bill.credits.map((credit: Row) => ({ for: credit.charge, amount: money(credit.amount) })),
    })),
  };
}

function getUsage({ db, customerId, now }: ToolContext) {
  const lines = db
    .prepare(
      `SELECT l.id, l.label, l.plan, l.contract_end, l.roaming, p.kind, p.price, p.allowance_gb, u.* FROM lines l
       JOIN plans p ON p.name = l.plan JOIN usage u ON u.line_id = l.id
       WHERE l.customer_id = ? ORDER BY l.id`,
    )
    .all(customerId) as Row[];
  const plans = db.prepare("SELECT * FROM plans ORDER BY price").all() as Row[];
  const gb = (amount: number) => `${Math.round(amount * 10) / 10} GB`;
  return {
    period: "this month so far",
    lines: lines.map((line) => {
      if (line.kind === "broadband") {
        return { id: line.id, name: line.label, plan: line.plan, data_used: gb(line.data_gb), data_left: "unlimited" };
      }
      const packs = db
        .prepare("SELECT p.* FROM line_packs lp JOIN packs p ON p.id = lp.pack_id WHERE lp.line_id = ?")
        .all(line.id) as Row[];
      const extra = packs.filter((pack) => !pack.roaming).reduce((sum, pack) => sum + pack.extra_gb, 0);
      const allowance = line.allowance_gb === null ? null : line.allowance_gb + extra;
      return {
        id: line.id,
        name: line.label,
        plan: line.plan,
        data_used: gb(line.data_gb),
        data_left: allowance === null ? "unlimited" : `${gb(Math.max(0, allowance - line.data_gb))} of ${gb(allowance)}`,
        call_minutes: line.call_minutes,
        roaming: line.roaming ? "on" : "off",
        roaming_data_used: gb(line.roaming_gb),
        packs_added: packs.map((pack) => pack.name),
        average_use_per_month: gb(line.average_gb),
        ...planAdvice(line, plans, now),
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

export const underContract = (line: Row, now: Date) => Boolean(line.contract_end && line.contract_end >= iso(now));

/** The cheapest plan that covers what the line normally uses, with some room. */
function planAdvice(line: Row, plans: Row[], now: Date) {
  const options = plans.filter((plan) => plan.kind === line.kind);
  const best = options.find((plan) => plan.allowance_gb === null || plan.allowance_gb >= line.average_gb * 1.1)!;
  const difference = best.price - line.price;
  const change = `${money(Math.abs(difference))} ${difference > 0 ? "more" : "less"} a month`;
  let recommendation = `Stay on ${line.plan}. It fits their use.`;
  if (difference > 0) recommendation = `Move to ${best.name}, ${change}. They normally use more data than ${line.plan} includes.`;
  if (difference < 0) {
    recommendation = underContract(line, now)
      ? `${best.name} would be enough and costs ${change}, but moving to a smaller plan is only possible after the contract ends on ${spokenDate(line.contract_end)}.`
      : `Move to ${best.name}, ${change}. It covers what they normally use.`;
  }
  return {
    plan_recommendation: recommendation,
    other_plans: options
      .filter((plan) => plan.name !== line.plan)
      .map((plan) => ({ plan: plan.name, price_per_month: money(plan.price), includes: plan.details })),
  };
}

const PARTS = { morning: "between 8 and 12", afternoon: "between 13 and 17" } as const;
export const visitTime = (visit: Row) => `${spokenDate(visit.day)}, ${PARTS[visit.part as keyof typeof PARTS]}`;

/** Free technician times on the next three working days, not counting today. */
export function freeSlots({ db, now }: ToolContext) {
  const days: string[] = [];
  for (let ahead = 1; days.length < 3; ahead++) {
    const day = addDays(now, ahead);
    if (day.getUTCDay() % 6 !== 0) days.push(iso(day));
  }
  return days
    .flatMap((day) => [{ day, part: "morning" }, { day, part: "afternoon" }])
    .map((slot, index) => ({ id: `S${index + 1}`, ...slot }))
    .filter((slot) => !db.prepare("SELECT 1 FROM visits WHERE day = ? AND part = ? AND status = 'booked'").get(slot.day, slot.part));
}

function checkService(context: ToolContext) {
  const { db, customerId } = context;
  const { suggested_action, ...test } = diagnose(db, customerId);
  const visits = db.prepare("SELECT * FROM visits WHERE customer_id = ? AND status = 'booked'").all(customerId) as Row[];
  const waiting = suggested_action === "book_technician" && visits.length > 0;
  // The area's outage, as long as this customer's line is the one affected.
  const outages =
    suggested_action === "wait_for_repair"
      ? (db.prepare("SELECT * FROM outages").all() as Row[]).map((outage) => ({
          description: outage.description,
          started: spokenDate(outage.started),
          expected_fix: spokenDate(outage.expected_fix),
        }))
      : [];
  const line = db
    .prepare("SELECT l.label, p.speed_mbps FROM lines l JOIN plans p ON p.name = l.plan WHERE l.customer_id = ? AND p.kind = 'broadband'")
    .get(customerId) as Row;
  const speed = (mbps: number) => `${mbps} megabits per second`;
  return {
    outages,
    broadband: {
      line: line.label,
      plan_speed: speed(line.speed_mbps),
      speed_to_router: speed(test.speed_to_router),
      speed_on_wifi: speed(test.speed_on_wifi),
      router: test.router,
      router_lights: test.lights,
      finding: test.finding,
      suggested_action: waiting ? "none" : suggested_action,
      next_step: waiting ? "A technician is already booked. Offer to move the visit to an earlier free time." : test.next_step,
    },
    technician_visits: visits.map((visit) => ({
      id: visit.id,
      reason: visit.reason,
      time: visitTime(visit),
    })),
    free_technician_times: freeSlots(context).map((slot) => ({ id: slot.id, time: visitTime(slot) })),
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

const LOOKUPS: Record<string, Tool> = {
  get_account: getAccount,
  get_bills: getBills,
  get_usage: getUsage,
  check_service: checkService,
  search_help: searchHelp,
};

/** Runs one tool call. Always returns a result the agent can use, never throws. */
export function runTool(context: ToolContext, name: string, args: Args): Record<string, unknown> {
  const run = [LOOKUPS, ACTIONS].find((tools) => Object.hasOwn(tools, name))?.[name];
  try {
    if (!run) throw new ToolError("There is no such tool");
    context.log.prepare("INSERT INTO lookups VALUES (?, ?)").run(context.callId, name);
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
    router: routerForPage(db, customerId),
    situations: SITUATIONS,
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
  const [contact] = account.earlier_contacts;
  const notes = [
    `Notes about this customer. First name: ${first.first_name}. Customer since ${account.customer_since}, loyalty level ${account.loyalty}.`,
    ...service.outages.map((outage) => `OUTAGE at their address, tell them right after the greeting: ${outage.description} Expected fix: ${outage.expected_fix}.`),
    `Lines: ${account.lines.map((line) => `${line.name} on ${line.plan}`).join("; ")}.`,
    `Latest bill: ${bill?.total}, ${bill?.status}.`,
    ...(contact ? [`Last contact on ${contact.date}: ${contact.topic}. ${contact.outcome}. Do not make them repeat this.`] : []),
    ...service.technician_visits.map((visit) => `Technician visit on ${visit.time}: ${visit.reason}.`),
    ...account.open_tickets.map((ticket) => `Open ticket ${ticket.id}: ${ticket.reason}.`),
    "Look up anything else you need.",
  ].join(" ");
  return (cleanResult(notes) as string).slice(0, 2000);
}
