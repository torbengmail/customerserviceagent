// The made-up broadband line and router. A tester picks a situation before the
// call; the diagnosis and the fix then follow from the state below.
import type { Db } from "./data.ts";

export const SITUATIONS = {
  healthy: "Everything works",
  frozen: "Slow: the router needs a restart",
  crowded_wifi: "Slow Wi-Fi: too many neighbours on the same channel",
  old_software: "Connection drops: the router's software is old",
  loose_cable: "No internet: the fibre cable is loose",
  no_power: "Router is dead: it has no power",
  dead_router: "Router is dead: it is broken",
  line_fault: "Slow: a fault on the line needs a technician",
  outage: "No internet: an outage in the area",
} as const;
export type Situation = keyof typeof SITUATIONS;
export const isSituation = (value: unknown): value is Situation => typeof value === "string" && Object.hasOwn(SITUATIONS, value);

export const ROUTER_ACTIONS = ["restart", "optimize_wifi", "update_software", "order_replacement"] as const;
export type RouterAction = (typeof ROUTER_ACTIONS)[number];

interface Row {
  situation: Situation;
  power: number;
  cable: number;
  restarts: number;
  power_cycles: number;
  replacement: number;
  plan_speed: number;
}
type Light = "green" | "red" | "off";
export interface Diagnosis {
  router: "online" | "not reachable";
  lights: { power: Light; internet: Light; wifi: Light };
  speed_to_router: number;
  speed_on_wifi: number;
  finding: string;
  suggested_action: RouterAction | "check_power" | "check_cable" | "power_cycle" | "book_technician" | "wait_for_repair" | "none";
  next_step: string;
}

/** Sets up a situation from the start. */
export function setSituation(db: Db, customerId: string, situation: Situation) {
  db.prepare("DELETE FROM routers WHERE customer_id = ?").run(customerId);
  db.prepare("INSERT INTO routers VALUES (?, ?, ?, ?, 0, 0, 0)").run(
    customerId,
    situation,
    situation === "no_power" ? 0 : 1,
    situation === "loose_cable" ? 0 : 1,
  );
}

function read(db: Db, customerId: string): Row {
  return db
    .prepare(
      `SELECT r.*, p.speed_mbps AS plan_speed FROM routers r
       JOIN lines l ON l.customer_id = r.customer_id JOIN plans p ON p.name = l.plan AND p.kind = 'broadband'
       WHERE r.customer_id = ?`,
    )
    .get(customerId) as unknown as Row;
}

export function diagnose(db: Db, customerId: string): Diagnosis {
  const row = read(db, customerId);
  const full = Math.round(row.plan_speed * 0.95);
  const wifi = Math.round(row.plan_speed * 0.7);
  const down = (
    lights: Diagnosis["lights"],
    finding: string,
    suggested_action: Diagnosis["suggested_action"],
    next_step: string,
  ): Diagnosis => ({ router: "not reachable", lights, speed_to_router: 0, speed_on_wifi: 0, finding, suggested_action, next_step });
  const up = (
    toRouter: number,
    onWifi: number,
    finding: string,
    suggested_action: Diagnosis["suggested_action"],
    next_step: string,
  ): Diagnosis => ({
    router: "online",
    lights: { power: "green", internet: "green", wifi: "green" },
    speed_to_router: toRouter,
    speed_on_wifi: onWifi,
    finding,
    suggested_action,
    next_step,
  });

  if (!row.power) {
    return down(
      { power: "off", internet: "off", wifi: "off" },
      "The router has no power",
      "check_power",
      "Ask the customer if any lights are on, then to check the power plug and the switch on the back. Then check again.",
    );
  }
  if (row.situation === "dead_router") {
    const lights = { power: "red", internet: "off", wifi: "off" } as const;
    if (row.replacement) return down(lights, "The router is broken and a new one is on its way", "none", "Nothing more to do until the new router arrives.");
    return row.power_cycles
      ? down(lights, "The router has power but does not start, even after switching it off and on, so it is broken", "order_replacement", "Offer a free replacement router.")
      : down(lights, "The router has power but does not start", "power_cycle", "Ask the customer to switch the router off, wait ten seconds and switch it on again. Then check again.");
  }
  const noSignal = { power: "green", internet: "red", wifi: "green" } as const;
  if (row.situation === "outage") {
    return down(noSignal, "An outage in the area, nothing is wrong at the customer's home", "wait_for_repair", "Explain the outage and when it should be fixed. Do not troubleshoot the router.");
  }
  if (!row.cable) {
    return down(noSignal, "The router has power but gets no signal through the fibre cable", "check_cable", "Ask the customer to push the white fibre cable firmly into the router until it clicks. Then check again.");
  }
  if (row.situation === "line_fault") {
    const speed = Math.round(row.plan_speed * 0.12);
    return row.restarts
      ? up(speed, speed, "The line itself is weak, and a restart did not help", "book_technician", "Offer a free technician visit and suggest two of the free times.")
      : up(speed, speed, "The speed is far below the plan", "restart", "Offer to restart the router from here. Then check again.");
  }
  if (row.situation === "frozen") {
    return up(Math.round(row.plan_speed * 0.15), Math.round(row.plan_speed * 0.1), "The router has run for 94 days and its memory is full", "restart", "Offer to restart the router from here. Then check again.");
  }
  if (row.situation === "old_software") {
    return up(full, wifi, "The router's software is old and has dropped the connection 14 times this week", "update_software", "Offer to update the router's software from here. Then check again.");
  }
  if (row.situation === "crowded_wifi") {
    return up(full, Math.round(row.plan_speed * 0.08), "The line is fine, but the Wi-Fi channel is crowded by the neighbours' networks", "optimize_wifi", "Offer to move the Wi-Fi to a free channel from here. Then check again.");
  }
  return up(full, wifi, "Everything works normally", "none", "Tell the customer the line and the router look fine.");
}

/** Runs a remote action, or returns why it can't. */
export function runRouterAction(db: Db, customerId: string, action: RouterAction): { done: string } | { problem: string } {
  const before = diagnose(db, customerId);
  const fixes = (situation: Situation, done: string) => {
    db.prepare("UPDATE routers SET situation = 'healthy' WHERE customer_id = ? AND situation = ?").run(customerId, situation);
    return { done };
  };
  if (action === "order_replacement") {
    if (before.suggested_action !== "order_replacement") return { problem: `A new router would not help now. ${before.next_step}` };
    db.prepare("UPDATE routers SET replacement = 1 WHERE customer_id = ?").run(customerId);
    return { done: "Ordered a free replacement router, delivered in 2 working days" };
  }
  if (before.router === "not reachable") return { problem: `The router cannot be reached from here. ${before.next_step}` };
  if (action === "restart") {
    db.prepare("UPDATE routers SET restarts = restarts + 1 WHERE customer_id = ?").run(customerId);
    return fixes("frozen", "Restarted the router");
  }
  if (action === "update_software") return fixes("old_software", "Updated the router's software");
  return fixes("crowded_wifi", "Moved the Wi-Fi to a free channel");
}

/** What the customer does with their hands, on the drawing of the router. */
export function touchRouter(db: Db, customerId: string, part: "power" | "cable") {
  if (part === "cable") {
    db.prepare("UPDATE routers SET cable = 1 - cable WHERE customer_id = ?").run(customerId);
    db.prepare("UPDATE routers SET situation = 'healthy' WHERE customer_id = ? AND situation = 'loose_cable' AND cable = 1").run(customerId);
    return;
  }
  // Switching it back on counts as a power cycle, and starts a frozen router afresh.
  db.prepare("UPDATE routers SET power = 1 - power, power_cycles = power_cycles + (1 - power), restarts = restarts + (1 - power) WHERE customer_id = ?").run(customerId);
  db.prepare("UPDATE routers SET situation = 'healthy' WHERE customer_id = ? AND situation = 'frozen' AND power = 1").run(customerId);
  // Turning the switch is all a router without power needed.
  db.prepare("UPDATE routers SET situation = 'healthy' WHERE customer_id = ? AND situation = 'no_power' AND power = 1").run(customerId);
}

export function routerForPage(db: Db, customerId: string) {
  const row = read(db, customerId);
  const { router, lights, speed_to_router, speed_on_wifi } = diagnose(db, customerId);
  return { situation: row.situation, power: Boolean(row.power), cable: Boolean(row.cable), online: router === "online", lights, speed_to_router, speed_on_wifi };
}
