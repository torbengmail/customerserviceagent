import { describe, expect, test } from "vitest";
import { SYSTEM_PROMPT, TOOL_INSTRUCTIONS, TOOLS } from "../server/agent.ts";
import { createAccounts, createLog } from "../server/data.ts";
import { withoutPhoneNumbers } from "../server/phone.ts";
import { setSituation, SITUATIONS, type Situation } from "../server/router.ts";
import { fullMonthsUntil, openingNotes, pukCodes, runTool } from "../server/tools.ts";

const now = new Date("2026-12-26T12:00:00Z");
const setup = (customerId: string, date = now) => {
  const context = { db: createAccounts(date), log: createLog(), customerId, callId: "call-1", now: date };
  return Object.assign((name: string, args = {}) => runTool(context, name, args) as any, { context });
};

test("removes phone numbers however they are written, and keeps what is not one", () => {
  for (const number of ["+1 555 010 1142", "5550101142", "(555) 010-1142", "555.010.1142", "555\u2011010\u20111142", "five five five, oh one oh one one"]) {
    expect(withoutPhoneNumbers(`Call ${number} now`)).toBe("Call [number removed] now");
  }
  for (const text of ["$131.50, due on 15 December 2026", "Bill A106", "14 Harbour Street", "500 megabits"]) {
    expect(withoutPhoneNumbers(text)).toBe(text);
  }
});

test("nothing the agent receives holds a phone number or was mangled by the filter", () => {
  for (const month of [0, 1, 6, 11]) {
    const date = new Date(Date.UTC(2027, month, 1 + month * 2));
    for (const customerId of ["jens", "martin", "louise"]) {
      const run = setup(customerId, date);
      const { context } = run;
      const seen = [
        openingNotes(context),
        ...["get_account", "get_usage", "check_service"].map((name) => JSON.stringify(run(name))),
        JSON.stringify(run("get_bills", { months: 6 })),
        JSON.stringify(run("search_help", { query: "plans roaming bill" })),
        JSON.stringify(run("search_help", { query: "puk code" })),
        ...Object.keys(SITUATIONS).map((situation) => {
          setSituation(context.db, customerId, situation as Situation);
          return JSON.stringify(run("check_service"));
        }),
      ].join("\n");
      expect(seen).not.toMatch(/555|number removed|undefined|NaN|"error"/);
      const codes = pukCodes(context) as { puk: string }[];
      expect(codes.length).toBeGreaterThan(0);
      for (const { puk } of codes) expect(seen).not.toContain(puk);
      expect(openingNotes(context).length).toBeLessThan(2000);
    }
  }
});

test("what Nuance reviews is plain English letters and within its limits", () => {
  expect(JSON.stringify([SYSTEM_PROMPT, TOOL_INSTRUCTIONS, TOOLS])).toMatch(/^[\x20-\x7e]*$/);
  expect(SYSTEM_PROMPT.length).toBeLessThan(20_000);
  expect(TOOLS.length).toBeLessThanOrEqual(16);
  expect(new Set(TOOLS.map((tool) => tool.name)).size).toBe(TOOLS.length);
  for (const tool of TOOLS) expect(tool.description.length).toBeLessThan(2000);
});

test("explains a higher bill", () => {
  const bills = setup("jens")("get_bills");
  expect(bills.latest_compared_with_previous).toBe("$46.50 higher.");
  expect(bills.changes).toEqual([{ charge: "Data roaming in Switzerland, 12 to 14 November, Jens's mobile", difference: "$46.50" }]);
  expect(bills.bills[0].total).toBe("$131.50");
});

test("works out the fee for leaving early", () => {
  expect(fullMonthsUntil(now, "2027-04-30")).toBe(4);
  expect(fullMonthsUntil(now, "2026-12-31")).toBe(0);
  expect(fullMonthsUntil(now, "2026-01-31")).toBe(0);
  const [mobile] = setup("jens")("get_account").lines;
  expect(mobile).toMatchObject({ contract: "ends on 30 April 2027", fee_for_leaving_today: "$50.00" });
});

test("finds the right article, and says when there is none", () => {
  const search = (query: string) => setup("jens")("search_help", { query });
  expect(search("cancelling early fee").results[0].title).toBe("Cancelling and leaving early");
  expect(search("lost phone").results[0].title).toBe("Lost or stolen phone");
  expect(search("eSIM").results[0].title).toBe("SIM cards and eSIM");
  expect(search("xylophone").note).toMatch(/Do not guess/);
});

describe("adding a pack", () => {
  const pack = { line_id: "L1", pack_id: "data-10", agreed_price: "$10.00" };
  test("adds it once and raises the allowance once", () => {
    const run = setup("jens");
    expect(run("add_pack", pack).result).toBe("added");
    expect(run("add_pack", pack).result).toMatch(/already active/);
    expect(run("get_usage").lines[0]).toMatchObject({ data_left: "18.5 GB of 50 GB", packs_added: ["Extra 10 GB"] });
  });
  test.each([
    ["a price the customer didn't agree to", { agreed_price: "$5.00" }, /costs \$10\.00/],
    ["no price", { agreed_price: undefined }, /costs \$10\.00/],
    ["another customer's line", { line_id: "L4" }, /no line/],
    ["a broadband line", { line_id: "L3" }, /mobile line/],
    ["an unknown pack", { pack_id: "free" }, /no pack/],
  ])("refuses %s", (_name, change, message) => {
    const run = setup("jens");
    expect(run("add_pack", { ...pack, ...change }).error.message).toMatch(message);
    expect(run("get_usage").lines[0].packs_added).toEqual([]);
  });
});

test("one call makes one ticket", () => {
  const run = setup("louise");
  expect(run("hand_over", { reason: "Refund", summary: "First" }).ticket).toBe("T101");
  expect(run("hand_over", { reason: "Refund", summary: "Second" })).toEqual({ result: "ticket updated", ticket: "T101" });
  expect(run("hand_over", { reason: "Refund" }).error.message).toMatch(/summary/);
});

test("answers an unknown tool with an error", () => {
  expect(setup("jens")("constructor").error.message).toBe("There is no such tool");
});

test("every tool the agent is told about exists", () => {
  for (const { name } of TOOLS) {
    if (name !== "show_card") expect(setup("jens")(name).error?.message, name).not.toBe("There is no such tool");
  }
});

describe("credits", () => {
  const credit = { action: "credit", bill_id: "C106", charge: "GameVault subscription, bought from another company through Maya's mobile", amount: "$9.99" };
  test("are given once and lower the bill", () => {
    const run = setup("louise");
    const before = run("get_bills").bills[0].still_to_pay;
    expect(run("billing_action", credit).result).toBe("credited");
    expect(run("billing_action", credit).result).toMatch(/already credited/);
    expect([before, run("get_bills").bills[0].still_to_pay]).toEqual(["$134.99", "$125.00"]);
  });
  test("stop at the limit across all bills", () => {
    const run = setup("jens");
    const charge = "Mobile Start, Noah's mobile";
    expect(run("billing_action", { action: "credit", bill_id: "A106", charge, amount: "$15.00" }).result).toBe("credited");
    expect(run("billing_action", { action: "credit", bill_id: "A105", charge, amount: "$15.00" }).error.message).toMatch(/up to \$5\.00 more/);
  });
  test.each([
    ["more than the charge", { amount: "$10.00" }, /at most \$9\.99/],
    ["a negative amount", { amount: "-$5.00" }, /more than zero/],
    ["no amount", { amount: undefined }, /more than zero/],
    ["another customer's bill", { bill_id: "A106" }, /no bill/],
  ])("refuse %s", (_name, change, message) => {
    expect(setup("louise")("billing_action", { ...credit, ...change }).error.message).toMatch(message);
  });
});

test("plans: a smaller one waits for the contract, and the price must be agreed", () => {
  const run = setup("louise");
  expect(run("change_plan", { line_id: "L6", plan: "Mobile Plus", agreed_price: "$25.00" }).error.message).toMatch(/after the contract ends/);
  expect(run("change_plan", { line_id: "L8", plan: "Mobile Plus", agreed_price: "$20.00" }).error.message).toMatch(/costs \$25\.00/);
  expect(run("change_plan", { line_id: "L8", plan: "Fibre 100", agreed_price: "$35.00" }).error.message).toMatch(/no mobile plan/);
  expect(run("change_plan", { line_id: "L8", plan: "Mobile Plus", agreed_price: "$25.00" }).difference).toBe("$10.00 more a month");
});

test("the router: only the action that can work is run", () => {
  const run = setup("martin");
  expect(run("router_action", { action: "restart" }).error.message).toMatch(/cannot be reached/);
  expect(run("router_action", { action: "order_replacement" }).error.message).toMatch(/would not help/);
  setSituation(run.context.db, "martin", "old_software");
  run("router_action", { action: "optimize_wifi" });
  expect(run("check_service").broadband.suggested_action).toBe("update_software");
});

test("a second call knows what happened in the first", () => {
  const run = setup("jens");
  run("hand_over", { reason: "Wants a refund for roaming", summary: "Above the limit" });
  expect(run("finish_call", { category: "Bill", solved: true, summary: "Refund passed on" }).result).toMatch(/saved/);
  expect(openingNotes(run.context)).toMatch(/Wants a refund for roaming\. Passed to a colleague.*Open ticket T101/);
});
