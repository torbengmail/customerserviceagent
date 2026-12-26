// The tools that change something. Each one checks its own rules, because the
// agent's arguments can't be trusted, and writes down what it did for the
// summary and the dashboard.
import { addDays, iso, money, spokenDate } from "./data.ts";
import { ROUTER_ACTIONS, runRouterAction, type RouterAction } from "./router.ts";
import { freeSlots, ownLine, readBills, ToolError, underContract, visitTime, type Args, type Row, type Tool, type ToolContext } from "./tools.ts";

/** The most the agent may credit one customer, in cents. More goes to a colleague. */
export const CREDIT_LIMIT = 2000;
export const CATEGORIES = ["Bill", "Plan", "Data and roaming", "Broadband", "SIM or phone", "Leaving", "Other"] as const;

function record({ log, callId }: ToolContext, description: string) {
  log.prepare("INSERT INTO actions VALUES (?, ?)").run(callId, description);
}
const cents = (value: unknown) => Math.round(Number(String(value ?? "").replace(/[$\s]/g, "") || NaN) * 100);
const text = (value: unknown, limit: number) => (typeof value === "string" ? value.trim().slice(0, limit) : "");

function mobileLine(context: ToolContext, id: unknown): Row {
  const line = ownLine(context, id);
  if (line.kind !== "mobile") throw new ToolError("This only works for a mobile line");
  return line;
}

const addPack: Tool = (context, args) => {
  const { db, now } = context;
  const line = mobileLine(context, args.line_id);
  const pack = db.prepare("SELECT * FROM packs WHERE id = ?").get(String(args.pack_id)) as Row | undefined;
  if (!pack) throw new ToolError("There is no pack with that id");
  if (cents(args.agreed_price) !== pack.price) {
    throw new ToolError(`The pack costs ${money(pack.price)}. Tell the customer this price and ask again`);
  }
  const { changes } = db.prepare("INSERT OR IGNORE INTO line_packs VALUES (?, ?, ?)").run(line.id, pack.id, iso(now));
  if (changes) record(context, `Added the ${pack.name} to ${line.label} for ${money(pack.price)}`);
  return {
    result: changes ? "added" : "already active on this line, so it was not added or charged again",
    pack: pack.name,
    line: line.label,
    price: money(pack.price),
    charged: "on the next bill",
    ...(pack.roaming && !line.roaming && { note: "Roaming is off on this line. Offer to turn it on, or the pack cannot be used." }),
  };
};

const changePlan: Tool = (context, args) => {
  const { db, now } = context;
  const line = ownLine(context, args.line_id);
  const plan = db.prepare("SELECT * FROM plans WHERE lower(name) = lower(?)").get(String(args.plan)) as Row | undefined;
  if (!plan || plan.kind !== line.kind) throw new ToolError(`There is no ${line.kind} plan with that name`);
  if (plan.name === line.plan) return { result: `${line.label} is already on ${plan.name}` };
  if (plan.price < line.price && underContract(line, now)) {
    throw new ToolError(`Moving to a smaller plan is only possible after the contract ends on ${spokenDate(line.contract_end)}`);
  }
  if (cents(args.agreed_price) !== plan.price) {
    throw new ToolError(`${plan.name} costs ${money(plan.price)} a month. Tell the customer this price and ask again`);
  }
  db.prepare("UPDATE lines SET plan = ? WHERE id = ?").run(plan.name, line.id);
  record(context, `Moved ${line.label} from ${line.plan} to ${plan.name}, ${money(plan.price)} a month`);
  const difference = plan.price - line.price;
  return {
    result: "changed, starts right away",
    line: line.label,
    plan: plan.name,
    price_per_month: money(plan.price),
    difference: `${money(Math.abs(difference))} ${difference > 0 ? "more" : "less"} a month`,
  };
};

const billingAction: Tool = (context, args) => {
  const { db, customerId, now } = context;
  if (args.action === "accept_offer") {
    const offer = db.prepare("SELECT * FROM offers WHERE id = ? AND customer_id = ?").get(String(args.offer_id), customerId) as Row | undefined;
    if (!offer) throw new ToolError("This customer has no offer with that id");
    if (offer.accepted) return { result: "already accepted", offer: offer.title };
    db.prepare("UPDATE offers SET accepted = 1 WHERE id = ?").run(offer.id);
    record(context, `Accepted the offer: ${offer.title}`);
    return { result: "accepted, starts on the next bill", offer: offer.title, details: offer.details };
  }

  const bill = readBills(context).find((each) => each.id === args.bill_id);
  if (!bill) throw new ToolError("This customer has no bill with that id");

  if (args.action === "credit") {
    const item = bill.items.find((each: Row) => each.description === args.charge);
    if (!item) throw new ToolError("There is no such charge on this bill. Use the exact name of the charge from get_bills");
    const amount = cents(args.amount);
    if (!(amount > 0) || amount > item.amount) throw new ToolError(`The credit must be more than zero and at most ${money(item.amount)}`);
    if (bill.credits.some((credit: Row) => credit.charge === item.description)) return { result: "This charge was already credited, so nothing was added" };
    const given = readBills(context).reduce((sum, each) => sum + each.credited, 0);
    if (given + amount > CREDIT_LIMIT) {
      throw new ToolError(`You can credit up to ${money(CREDIT_LIMIT - given)} more for this customer. A colleague has to decide about a larger amount, so offer to hand it over`);
    }
    db.prepare("INSERT INTO credits VALUES (?, ?, ?)").run(bill.id, item.description, amount);
    record(context, `Credited ${money(amount)} for: ${item.description}`);
    return { result: "credited", amount: money(amount), when: bill.paid_on ? "on the next bill" : "taken off this bill now" };
  }

  if (args.action !== "split_payment" && args.action !== "more_time") throw new ToolError("There is no such billing action");
  if (bill.paid_on) throw new ToolError("This bill is already paid");
  if (bill.arrangement) return { result: `This bill already has an arrangement: ${bill.arrangement}` };
  const owed = bill.total - bill.credited;
  let terms: string;
  if (args.action === "split_payment") {
    const part = Math.floor(owed / 3);
    const dates = [14, 44, 74].map((days) => spokenDate(iso(addDays(now, days))));
    terms = `split into 3 payments: ${money(owed - 2 * part)} on ${dates[0]}, ${money(part)} on ${dates[1]} and ${money(part)} on ${dates[2]}`;
  } else {
    terms = `due on ${spokenDate(iso(addDays(now, 14)))} after an extension`;
  }
  db.prepare("INSERT INTO arrangements VALUES (?, ?, ?)").run(bill.id, args.action, terms);
  record(context, `Bill ${bill.id} is now ${terms}`);
  return { result: `The bill is now ${terms}`, late_fee: "none" };
};

const simAction: Tool = (context, args) => {
  const { db } = context;
  const line = mobileLine(context, args.line_id);
  const set = (column: "sim" | "sim_order", value: string) => db.prepare(`UPDATE lines SET ${column} = ? WHERE id = ?`).run(value, line.id);
  switch (args.action) {
    case "block":
      if (line.sim === "blocked") return { result: "The SIM was already blocked" };
      set("sim", "blocked");
      record(context, `Blocked the SIM of ${line.label}`);
      return { result: "blocked. Nobody can call or use data with this SIM", next: "Offer a new SIM card or an eSIM. The number stays the same." };
    case "unblock":
      if (line.sim === "active") return { result: "The SIM is not blocked" };
      set("sim", "active");
      record(context, `Unblocked the SIM of ${line.label}`);
      return { result: "unblocked. The SIM works again" };
    case "order_sim":
    case "order_esim": {
      if (line.sim_order) return { result: `Already ordered: ${line.sim_order}` };
      const order = args.action === "order_sim" ? "new SIM card for $5.00, arrives in 2 working days" : "free eSIM, ready in the Larkfield app in 10 minutes";
      set("sim_order", order);
      record(context, `Ordered for ${line.label}: ${order}`);
      return { result: `ordered: ${order}` };
    }
  }
  throw new ToolError("There is no such SIM action");
};

const lineSettings: Tool = (context, args) => {
  const { db } = context;
  const line = mobileLine(context, args.line_id);
  const changed: string[] = [];
  for (const [setting, name] of [["roaming", "Roaming"], ["paid_services", "Paid services from other companies"]] as const) {
    if (typeof args[setting] !== "boolean") continue;
    db.prepare(`UPDATE lines SET ${setting} = ? WHERE id = ?`).run(Number(args[setting]), line.id);
    changed.push(`${name} ${args[setting] ? "on" : "off"}`);
  }
  if (!changed.length) throw new ToolError("Say which setting to turn on or off");
  record(context, `${line.label}: ${changed.join(", ")}`);
  return { result: "saved", line: line.label, now: changed };
};

const routerAction: Tool = (context, args) => {
  if (!ROUTER_ACTIONS.includes(args.action as RouterAction)) throw new ToolError("There is no such router action");
  const outcome = runRouterAction(context.db, context.customerId, args.action as RouterAction);
  if ("problem" in outcome) throw new ToolError(outcome.problem);
  record(context, outcome.done);
  return { result: outcome.done, next: args.action === "order_replacement" ? "Tell the customer when it arrives." : "Use check_service to see if it helped, and tell the customer the new speed." };
};

const manageVisit: Tool = (context, args) => {
  const { db, customerId } = context;
  const booked = db.prepare("SELECT * FROM visits WHERE customer_id = ? AND status = 'booked'").all(customerId) as Row[];
  const slot = () => {
    const found = freeSlots(context).find((each) => each.id === args.time_id);
    if (!found) throw new ToolError("That time is not free. Use an id from free_technician_times in check_service");
    return found;
  };
  if (args.action === "book") {
    if (booked.length) throw new ToolError("A technician visit is already booked. Offer to move it instead");
    const reason = text(args.reason, 200) || "Broadband fault";
    const time = slot();
    const { total } = db.prepare("SELECT COUNT(*) AS total FROM visits").get() as { total: number };
    const visit = { id: `V${34 + total}`, day: time.day, part: time.part };
    db.prepare("INSERT INTO visits VALUES (?, ?, ?, ?, ?, 'booked')").run(visit.id, customerId, reason, visit.day, visit.part);
    record(context, `Booked a technician for ${visitTime(visit)}`);
    return { result: "booked", visit: visit.id, time: visitTime(visit), price: "free" };
  }
  const visit = booked.find((each) => each.id === args.visit_id);
  if (!visit) throw new ToolError("This customer has no booked visit with that id");
  if (args.action === "move") {
    const time = slot();
    db.prepare("UPDATE visits SET day = ?, part = ? WHERE id = ?").run(time.day, time.part, visit.id);
    record(context, `Moved the technician visit to ${visitTime(time)}`);
    return { result: "moved", time: visitTime(time) };
  }
  if (args.action === "cancel") {
    db.prepare("UPDATE visits SET status = 'cancelled' WHERE id = ?").run(visit.id);
    record(context, `Cancelled the technician visit on ${visitTime(visit)}`);
    return { result: "cancelled" };
  }
  throw new ToolError("There is no such visit action");
};

const customerName = ({ db, customerId }: ToolContext) => (db.prepare("SELECT name FROM customers WHERE id = ?").get(customerId) as Row).name;

/** Keeps the contact in this tester's copy, so a second call knows about the first. */
function remember({ db, customerId, callId, now }: ToolContext, topic: string, outcome: string) {
  db.prepare("INSERT OR REPLACE INTO contacts VALUES (?, ?, ?, ?, ?)").run(callId, customerId, iso(now), topic, outcome);
}

const handOver: Tool = (context, args) => {
  const { log, callId, now } = context;
  const reason = text(args.reason, 200);
  const summary = text(args.summary, 4000);
  if (!reason || !summary) throw new ToolError("The handover needs a reason and a summary");
  remember(context, reason, "Passed to a colleague, not solved yet");
  log.prepare("UPDATE calls SET solved = 0 WHERE id = ?").run(callId);
  const existing = log.prepare("SELECT id FROM tickets WHERE call_id = ?").get(callId) as Row | undefined;
  if (existing) {
    log.prepare("UPDATE tickets SET reason = ?, summary = ? WHERE id = ?").run(reason, summary, existing.id);
    return { result: "ticket updated", ticket: existing.id };
  }
  const { total } = log.prepare("SELECT COUNT(*) AS total FROM tickets").get() as { total: number };
  const id = `T${101 + total}`;
  log.prepare("INSERT INTO tickets VALUES (?, ?, ?, ?, ?, ?)").run(id, callId, customerName(context), now.toISOString(), reason, summary);
  record(context, `Passed to a colleague, ticket ${id}`);
  return { result: "ticket created", ticket: id, next: "A colleague will follow up after the call" };
};

const finishCall: Tool = (context, args: Args) => {
  const { log, callId } = context;
  const category = CATEGORIES.find((each) => each === args.category) ?? "Other";
  const summary = text(args.summary, 1500);
  if (!summary || typeof args.solved !== "boolean") throw new ToolError("Say if it was solved, and add a summary");
  // A call that needs a colleague isn't solved, whatever the agent thinks.
  const handedOver = log.prepare("SELECT 1 FROM tickets WHERE call_id = ?").get(callId);
  log.prepare("UPDATE calls SET category = ?, solved = ?, summary = ? WHERE id = ?").run(category, Number(args.solved && !handedOver), summary, callId);
  if (!handedOver) remember(context, summary, args.solved ? "Solved" : "Not solved");
  return { result: "saved. The customer gets the summary when the call ends", next: "Say goodbye and end the call." };
};

/** When the customer hangs up before the agent saved the call, its lookups still show the topic. */
const TOPICS: [tools: string[], category: (typeof CATEGORIES)[number]][] = [
  [["sim_action"], "SIM or phone"],
  [["router_action", "manage_visit", "check_service"], "Broadband"],
  [["change_plan"], "Plan"],
  [["billing_action", "get_bills"], "Bill"],
  [["add_pack", "line_settings", "get_usage"], "Data and roaming"],
];

/** Closes the call's record, and returns what the customer gets in writing. */
export function closeCall(context: ToolContext) {
  const { log, callId, now } = context;
  const actions = (log.prepare("SELECT description FROM actions WHERE call_id = ?").all(callId) as Row[]).map((row) => row.description as string);
  const used = new Set((log.prepare("SELECT tool FROM lookups WHERE call_id = ?").all(callId) as Row[]).map((row) => row.tool));
  const topic = TOPICS.find(([tools]) => tools.some((tool) => used.has(tool)))?.[1] ?? "Other";
  log
    .prepare("UPDATE calls SET ended = COALESCE(ended, ?), category = COALESCE(category, ?) WHERE id = ?")
    .run(now.toISOString(), topic, callId);
  const call = log.prepare("SELECT summary FROM calls WHERE id = ?").get(callId) as Row;
  const ticket = log.prepare("SELECT id FROM tickets WHERE call_id = ?").get(callId) as Row | undefined;
  if (!call.summary && !ticket && actions.length) remember(context, topic, actions.join(". "));
  return { summary: call.summary as string | null, actions, ticket: (ticket?.id ?? null) as string | null };
}

export const ACTIONS: Record<string, Tool> = {
  add_pack: addPack,
  change_plan: changePlan,
  billing_action: billingAction,
  sim_action: simAction,
  line_settings: lineSettings,
  router_action: routerAction,
  manage_visit: manageVisit,
  hand_over: handOver,
  finish_call: finishCall,
};
