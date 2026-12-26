// Whole conversations, run against the simulated agent and the real tools.
import { expect, test } from "vitest";
import { createAccounts, createLog } from "../server/data.ts";
import { setSituation, touchRouter, type Situation } from "../server/router.ts";
import { runTool } from "../server/tools.ts";
import { createScript } from "../web/simulated.ts";

const now = new Date("2026-12-26T12:00:00Z");
function call(customerId: string) {
  const used: string[] = [];
  const context = { db: createAccounts(now), log: createLog(), customerId, callId: "call-1", now };
  const say = createScript(async (name, args) => {
    used.push(name);
    return { output: name === "show_card" ? { shown: true } : (runTool(context, name, args) as any), reply: true };
  });
  return { say, used, context };
}

test.each([
  ["higher bill", "jens", "Why is my bill higher than last month?", /\$46\.50 higher.*Switzerland/],
  ["unknown charge", "louise", "What is this GameVault charge?", /GameVault subscription.*\$9\.99/],
  ["data left on one of several lines", "jens", "How much data does Noah have left?", /Noah's mobile: 0\.8 GB of 10 GB left/],
  ["contract end and leaving fee", "jens", "When does my contract end and what does leaving cost?", /30 April 2027.*\$50\.00/],
  ["comparing plans", "martin", "Compare the mobile plans", /Mobile Plus costs \$25\.00/],
  ["known outage", "martin", "My internet is down", /outage at your address.*27 December 2026/],
  ["slow internet, already tried a restart", "louise", "My internet is really slow", /restart did not help.*booked for 31 December.*28 December.*move the visit/],
  ["another customer", "jens", "What does my neighbour pay?", /only see your own account/],
  ["locked SIM", "jens", "My SIM is locked, what is my PUK code?", /on the screen.*Ten wrong tries/],
  ["off topic", "jens", "Who painted the Mona Lisa?", /only help with your Larkfield service/],
  ["angry customer", "jens", "This is useless, get me a person", /ticket is T101/],
])("%s", async (_name, customerId, question, answer) => {
  expect(await call(customerId).say(question)).toMatch(answer);
});

test("roaming pack: added only after a yes", async () => {
  const { say, used } = call("jens");
  expect(await say("Add a roaming pack for Europe")).toMatch(/for \$15\.00.*Shall I add it\?/);
  expect(used).not.toContain("add_pack");
  expect(await say("Yes please")).toMatch(/^Done\. The Europe roaming pack is on Jens's mobile/);
});

test("changing their mind: nothing is added", async () => {
  const { say, used } = call("jens");
  await say("Add a data pack");
  expect(await say("Actually no")).toMatch(/haven't changed anything/);
  expect(used).not.toContain("add_pack");
});

test("three unrelated questions in one call", async () => {
  const { say } = call("louise");
  expect(await say("How much data is left?")).toMatch(/Maya's mobile: 0 GB of 10 GB left/);
  expect(await say("Is a technician coming?")).toMatch(/booked for/);
  expect(await say("How do I switch to an eSIM?")).toMatch(/Move to eSIM/);
});

test.each<[Situation, ("power" | "cable")[], string[]]>([
  ["frozen", [], ["My internet is slow", "yes"]],
  ["crowded_wifi", [], ["My wifi is slow", "yes"]],
  ["old_software", [], ["My internet keeps dropping", "yes"]],
  ["no_power", ["power"], ["My router is dead", "done"]],
  ["loose_cable", ["cable"], ["I have no internet", "done"]],
])("router problem solved in the call: %s", async (situation, touches, lines) => {
  const { say, context } = call("jens");
  setSituation(context.db, "jens", situation);
  await say(lines[0]!);
  for (const part of touches) touchRouter(context.db, "jens", part);
  expect(await say(lines[1]!)).toMatch(/Everything works normally\. I measure 475 megabits/);
});

test("a broken router gets a power cycle first, then a replacement", async () => {
  const { say, context } = call("martin");
  setSituation(context.db, "martin", "dead_router");
  expect(await say("My router is dead")).toMatch(/switch it off/);
  touchRouter(context.db, "martin", "power");
  touchRouter(context.db, "martin", "power");
  expect(await say("done")).toMatch(/broken\. Shall I send you a new router/);
  expect(await say("yes")).toMatch(/2 working days/);
});

test("a line fault gets a restart first, then a technician", async () => {
  const { say, context } = call("jens");
  setSituation(context.db, "jens", "line_fault");
  await say("My internet is slow");
  expect(await say("yes")).toMatch(/restart did not help.*28 December.*book the first one/);
  expect(await say("yes")).toMatch(/Booked: 28 December 2026/);
});

test.each([
  ["lost phone", "jens", "I lost my phone", ["yes", "yes"], /new SIM card for \$5\.00/],
  ["unfair charge", "louise", "I never bought GameVault, I want a refund", ["yes"], /\$9\.99 is credited, taken off this bill/],
  ["large credit goes to a person", "jens", "I want a refund for the roaming", ["yes"], /up to \$20\.00.*colleague/],
  ["bigger plan", "jens", "Which plan fits me best?", ["yes"], /Noah's mobile is now on Mobile Plus, \$25\.00/],
  ["smaller plan", "martin", "Is there a cheaper plan for me?", ["yes"], /Martin's mobile is now on Mobile Start, \$15\.00/],
  ["splitting a bill", "louise", "I can't pay my bill, can I split it?", ["yes"], /3 payments: \$\d+\.\d\d on 9 January 2027/],
  ["wants to leave", "louise", "This is too expensive, I want to leave", ["yes"], /\$15\.00 off every month/],
  ["block paid services", "louise", "Turn off paid services for Maya", ["yes"], /off for Maya's mobile/],
])("%s", async (_name, customerId, question, replies, last) => {
  const { say } = call(customerId);
  let answer = await say(question);
  for (const each of replies) answer = await say(each);
  expect(answer).toMatch(last);
});
