import { describe, expect, test } from "vitest";
import { SYSTEM_PROMPT, TOOL_INSTRUCTIONS, TOOLS } from "../server/agent.ts";
import { createDb } from "../server/data.ts";
import { withoutPhoneNumbers } from "../server/phone.ts";
import { fullMonthsUntil, openingNotes, pukCodes, runTool } from "../server/tools.ts";

const now = new Date("2026-12-26T12:00:00Z");
const setup = (customerId: string, date = now) => {
  const context = { db: createDb(date), customerId, callId: "call-1", now: date };
  return (name: string, args = {}) => runTool(context, name, args) as any;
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
      const context = { db: createDb(date), customerId, callId: "x", now: date };
      const seen = [
        openingNotes(context),
        ...["get_account", "get_usage", "check_service"].map((name) => JSON.stringify(run(name))),
        JSON.stringify(run("get_bills", { months: 6 })),
        JSON.stringify(run("search_help", { query: "plans roaming bill" })),
        JSON.stringify(run("search_help", { query: "puk code" })),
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
