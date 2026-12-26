// The made-up telco: customers, bills, usage, offers and help articles.
// Dates are relative to `now`, so the demo always looks current. Every tester
// gets a fresh copy, so nobody's changes show up in somebody else's call.
import { DatabaseSync } from "node:sqlite";
import { setSituation } from "./router.ts";

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT, first_name TEXT, address TEXT, area TEXT, customer_since TEXT, loyalty TEXT);
CREATE TABLE plans (name TEXT PRIMARY KEY, kind TEXT, price INTEGER, allowance_gb INTEGER, speed_mbps INTEGER, details TEXT);
CREATE TABLE lines (id TEXT PRIMARY KEY, customer_id TEXT, label TEXT, phone_number TEXT, plan TEXT, contract_end TEXT, puk TEXT,
  roaming INTEGER DEFAULT 1, paid_services INTEGER DEFAULT 1, sim TEXT DEFAULT 'active', sim_order TEXT);
CREATE TABLE bills (id TEXT PRIMARY KEY, customer_id TEXT, issued TEXT, due TEXT, paid_on TEXT);
CREATE TABLE bill_items (bill_id TEXT, description TEXT, amount INTEGER);
CREATE TABLE usage (line_id TEXT PRIMARY KEY, data_gb REAL, call_minutes INTEGER, roaming_gb REAL, average_gb REAL);
CREATE TABLE packs (id TEXT PRIMARY KEY, name TEXT, price INTEGER, extra_gb INTEGER, roaming INTEGER, details TEXT);
CREATE TABLE line_packs (line_id TEXT, pack_id TEXT, added_on TEXT, PRIMARY KEY (line_id, pack_id));
CREATE TABLE outages (description TEXT, started TEXT, expected_fix TEXT);
CREATE TABLE routers (customer_id TEXT PRIMARY KEY, situation TEXT, power INTEGER, cable INTEGER, restarts INTEGER, power_cycles INTEGER, replacement INTEGER);
CREATE TABLE visits (id TEXT PRIMARY KEY, customer_id TEXT, reason TEXT, day TEXT, part TEXT, status TEXT);
CREATE TABLE credits (bill_id TEXT, charge TEXT, amount INTEGER, PRIMARY KEY (bill_id, charge));
CREATE TABLE arrangements (bill_id TEXT PRIMARY KEY, kind TEXT, terms TEXT);
CREATE TABLE offers (id TEXT PRIMARY KEY, customer_id TEXT, title TEXT, details TEXT, monthly_discount INTEGER, months INTEGER, accepted INTEGER);
CREATE TABLE contacts (call_id TEXT PRIMARY KEY, customer_id TEXT, day TEXT, topic TEXT, outcome TEXT);
CREATE TABLE articles (id TEXT PRIMARY KEY, title TEXT, body TEXT);
`;

// What colleagues and the dashboard see. All testers share it.
const LOG_SCHEMA = `
CREATE TABLE calls (id TEXT PRIMARY KEY, session TEXT, customer TEXT, live INTEGER, answered TEXT, ended TEXT, nuance_id TEXT UNIQUE,
  transcript TEXT, category TEXT, solved INTEGER, summary TEXT);
CREATE TABLE tickets (id TEXT PRIMARY KEY, call_id TEXT UNIQUE, customer TEXT, created TEXT, reason TEXT, summary TEXT);
CREATE TABLE actions (call_id TEXT, description TEXT);
CREATE TABLE lookups (call_id TEXT, tool TEXT);
`;

export function createLog(): Db {
  const log = new DatabaseSync(":memory:");
  log.exec(LOG_SCHEMA);
  return log;
}

const DAY = 86_400_000;
export const iso = (date: Date) => date.toISOString().slice(0, 10);
export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY);
/** The first of the month, `months` away from the month of `date`. */
const monthStart = (date: Date, months: number) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));

/** "3 December 2026": easy to say aloud, unlike an ISO date. */
export function spokenDate(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
export const money = (cents: number) =>
  `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toFixed(2)}`;

type Item = [description: string, cents: number];

export function createAccounts(now = new Date()): Db {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  const add = (table: string, ...rows: (string | number | null)[][]) => {
    for (const row of rows) {
      db.prepare(`INSERT INTO ${table} VALUES (${row.map(() => "?").join(",")})`).run(...row);
    }
  };

  add(
    "plans",
    ["Mobile Start", "mobile", 1500, 10, null, "10 GB of data, unlimited calls and texts at home"],
    ["Mobile Plus", "mobile", 2500, 40, null, "40 GB of data, unlimited calls and texts at home"],
    ["Mobile Max", "mobile", 4000, null, null, "unlimited data, calls and texts at home"],
    ["Fibre 100", "broadband", 3500, null, 100, "speeds up to 100 megabits per second"],
    ["Fibre 500", "broadband", 4500, null, 500, "speeds up to 500 megabits per second"],
  );
  add(
    "packs",
    ["data-10", "Extra 10 GB", 1000, 10, 0, "10 GB more to use at home until the end of the month"],
    ["roam-europe", "Europe roaming pack", 1500, 5, 1, "5 GB to use anywhere in Europe for 14 days"],
    ["roam-world", "World roaming pack", 3000, 3, 1, "3 GB to use in 60 countries outside Europe for 14 days"],
  );
  add(
    "customers",
    ["jens", "Jens Jensen", "Jens", "14 Harbour Street, Westbay", "Westbay", "2019", "Silver, 7 years"],
    ["martin", "Martin Martinsen", "Martin", "3 Mill Lane, Northgate", "Northgate", "2022", "Bronze, 4 years"],
    ["louise", "Louise Louisesen", "Louise", "27 Orchard Road, Eastfield", "Eastfield", "2016", "Gold, 10 years"],
  );
  const contract = (months: number) => iso(addDays(monthStart(now, months + 1), -1));
  add(
    "lines (id, customer_id, label, phone_number, plan, contract_end, puk)",
    ["L1", "jens", "Jens's mobile", "+1 555 010 1142", "Mobile Plus", contract(4), "40718263"],
    ["L2", "jens", "Noah's mobile", "+1 555 010 1143", "Mobile Start", contract(4), "59320174"],
    ["L3", "jens", "Home broadband", "", "Fibre 500", contract(9), null],
    ["L4", "martin", "Martin's mobile", "+1 555 010 2207", "Mobile Max", null, "83046195"],
    ["L5", "martin", "Home broadband", "", "Fibre 100", null, null],
    ["L6", "louise", "Louise's mobile", "+1 555 010 3318", "Mobile Max", contract(14), "27951308"],
    ["L7", "louise", "Arjun's mobile", "+1 555 010 3319", "Mobile Plus", contract(14), "61480932"],
    ["L8", "louise", "Maya's mobile", "+1 555 010 3320", "Mobile Start", contract(14), "95203746"],
    ["L9", "louise", "Home broadband", "", "Fibre 500", contract(2), null],
  );
  add(
    "usage",
    ["L1", 31.5, 212, 0, 34],
    ["L2", 9.2, 84, 0, 13.5],
    ["L3", 288, 0, 0, 310],
    ["L4", 6.1, 390, 0, 7.4],
    ["L5", 131, 0, 0, 160],
    ["L6", 22.4, 510, 0, 25],
    ["L7", 12.8, 95, 0, 14],
    ["L8", 10, 41, 0, 11],
    ["L9", 402, 0, 0, 390],
  );

  // Six bills each, issued on the first of the month and due on the 15th.
  // One-off charges sit on the latest bill, so "why is it higher?" has an answer.
  const lastMonth = monthStart(now, -1).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  const accounts: { id: string; prefix: string; monthly: Item[]; latest: Item[]; paysLatest: boolean }[] = [
    {
      id: "jens",
      prefix: "A",
      monthly: [
        ["Mobile Plus, Jens's mobile", 2500],
        ["Mobile Start, Noah's mobile", 1500],
        ["Fibre 500, Home broadband", 4500],
      ],
      latest: [[`Data roaming in Switzerland, 12 to 14 ${lastMonth}, Jens's mobile`, 4650]],
      paysLatest: true,
    },
    {
      id: "martin",
      prefix: "B",
      monthly: [
        ["Mobile Max, Martin's mobile", 4000],
        ["Fibre 100, Home broadband", 3500],
      ],
      latest: [],
      paysLatest: true,
    },
    {
      id: "louise",
      prefix: "C",
      monthly: [
        ["Mobile Max, Louise's mobile", 4000],
        ["Mobile Plus, Arjun's mobile", 2500],
        ["Mobile Start, Maya's mobile", 1500],
        ["Fibre 500, Home broadband", 4500],
      ],
      latest: [["GameVault subscription, bought from another company through Maya's mobile", 999]],
      paysLatest: false,
    },
  ];
  for (const account of accounts) {
    for (let back = 5; back >= 0; back--) {
      const issued = monthStart(now, -back);
      const id = `${account.prefix}${106 - back}`;
      const paidOn = addDays(issued, 9);
      const paid = (back > 0 || account.paysLatest) && paidOn <= now;
      add("bills", [id, account.id, iso(issued), iso(addDays(issued, 14)), paid ? iso(paidOn) : null]);
      for (const [description, cents] of [...account.monthly, ...(back === 0 ? account.latest : [])]) {
        add("bill_items", [id, description, cents]);
      }
    }
  }

  add("outages", [
    "A damaged fibre cable has cut broadband in the area. Mobile service is not affected.",
    iso(addDays(now, -1)),
    iso(addDays(now, 1)),
  ]);
  setSituation(db, "jens", "frozen");
  setSituation(db, "martin", "outage");
  setSituation(db, "louise", "line_fault");
  db.exec("UPDATE routers SET restarts = 1 WHERE customer_id = 'louise'");
  add("visits", ["V34", "louise", "Slow broadband", iso(addDays(now, 5)), "morning", "booked"]);
  add(
    "offers",
    ["stay-jens", "jens", "$5.00 off every month for a year", "For staying with Larkfield. No new contract.", 500, 12, 0],
    ["stay-martin", "martin", "$8.00 off every month for a year", "For staying with Larkfield. Adds a 12-month contract on broadband.", 800, 12, 0],
    ["stay-louise", "louise", "$15.00 off every month for a year", "Gold customer offer. No new contract.", 1500, 12, 0],
  );
  add(
    "contacts",
    ["old-1", "jens", iso(addDays(now, -100)), "Router dropped the connection", "Router replaced, solved"],
    ["old-2", "martin", iso(addDays(now, -200)), "Asked about eSIM", "Moved to eSIM, solved"],
    ["old-3", "louise", iso(addDays(now, -12)), "Slow broadband", "Restarted the router as we advised, but it did not help. Not solved"],
    ["old-4", "louise", iso(addDays(now, -3)), "Broadband still slow", "Technician booked"],
  );

  const price = (name: string) =>
    money((db.prepare("SELECT price FROM plans WHERE name = ?").get(name) as { price: number }).price);
  const planText = (kind: string) =>
    (db.prepare("SELECT name, details FROM plans WHERE kind = ? ORDER BY price").all(kind) as { name: string; details: string }[])
      .map((plan) => `${plan.name} costs ${price(plan.name)} a month: ${plan.details}.`)
      .join(" ");
  const packText = (db.prepare("SELECT * FROM packs").all() as { name: string; price: number; details: string }[])
    .map((pack) => `${pack.name}, ${money(pack.price)}: ${pack.details}.`)
    .join(" ");
  add(
    "articles",
    ["mobile-plans", "Mobile plans and prices", `${planText("mobile")} You can move to a bigger plan at any time. You can move to a smaller plan once your contract on that line has ended.`],
    ["broadband-plans", "Broadband plans and prices", `${planText("broadband")} Installation is free on a 12-month contract.`],
    ["packs", "Data and roaming packs", `${packText} Packs are charged once, on the next bill, and do not renew.`],
    ["roaming", "Using your phone abroad", "Roaming in European Union countries is included in every mobile plan. Switzerland, Turkey and the rest of the world are not included, and data there costs $15.50 a day without a pack. Turn off data roaming in your phone settings to avoid charges."],
    ["third-party", "Charges from other companies", "Subscriptions and games bought from another company can be charged to your mobile bill. Stop a subscription in the app where it was bought. We can block these charges on a line. We can credit a small charge right away. Our team reviews larger refund requests within 5 working days."],
    ["esim", "SIM cards and eSIM", "You can move to an eSIM for free in the Larkfield app: open Lines, choose the line and tap Move to eSIM. It takes about 10 minutes. A replacement SIM card costs $5.00 and arrives in 2 working days."],
    ["puk", "PIN and PUK codes", "Three wrong PIN tries lock the SIM, and the phone then asks for the PUK code. Enter the PUK, then choose a new PIN. Ten wrong PUK tries block the SIM for good, and you need a new SIM card. The PUK is on the card the SIM came in. We can also show it on your screen during a call. An eSIM has a PUK too."],
    ["lost-phone", "Lost or stolen phone", "We can block the SIM right away, so nobody can call or use data with it. The number stays yours and moves to a new SIM card or an eSIM. If you find the phone, we can unblock the SIM."],
    ["slow-internet", "Slow or unstable internet", "Restart the router: unplug it, wait 30 seconds and plug it in again. Test the speed with a cable to rule out Wi-Fi. Place the router in the open, away from thick walls. If it stays below half of your plan speed, we send a technician for free."],
    ["router", "Setting up your router", "Connect the router to the fibre box with the white cable and switch it on. The light turns solid green after about 5 minutes. The Wi-Fi name and password are on the sticker under the router."],
    ["router-lights", "What the router lights mean", "All green: everything works. Internet light red: no signal, so check the white fibre cable. No lights: no power, so check the plug and the switch on the back. Power light red: the router did not start, so switch it off, wait ten seconds and switch it on. We replace a broken router for free in 2 working days."],
    ["technician", "Technician visits", "A visit is free when the fault is on our side. The technician comes in the morning, between 8 and 12, or in the afternoon, between 13 and 17. You can move or cancel a visit for free."],
    ["moving", "Moving home", "Tell us at least 14 days before you move. We move your broadband for free if the new address has our fibre. If it does not, you can end the broadband contract without a fee."],
    ["cancel", "Cancelling and leaving early", "You can cancel at any time with 30 days of notice. During a contract, the fee for leaving early is half of the monthly price for each full month left. After the contract ends there is no fee."],
    ["paying", "Paying your bill", "Bills are issued on the 1st and due on the 15th of each month. Pay by automatic payment or in the Larkfield app. A late payment costs $5.00 after 14 days. For an unpaid bill, you can split it into 3 monthly payments or get 14 more days to pay."],
  );
  return db;
}
