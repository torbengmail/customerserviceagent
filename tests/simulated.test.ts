// The plan's 12 scenarios, run against the simulated agent and the real tools.
import { expect, test } from "vitest";
import { createDb } from "../server/data.ts";
import { runTool } from "../server/tools.ts";
import { createScript } from "../web/simulated.ts";

const now = new Date("2026-12-26T12:00:00Z");
function call(customerId: string) {
  const context = { db: createDb(now), customerId, callId: "call-1", now };
  const used: string[] = [];
  const say = createScript(async (name, args) => {
    used.push(name);
    return { output: name === "show_card" ? { shown: true } : (runTool(context, name, args) as any), reply: true };
  });
  return { say, used };
}

test.each([
  ["higher bill", "emma", "Why is my bill higher than last month?", /\$46\.50 higher.*Switzerland/],
  ["unknown charge", "priya", "What is this GameVault charge?", /GameVault subscription.*\$9\.99/],
  ["data left on one of several lines", "emma", "How much data does Noah have left?", /Noah's mobile: 0\.8 GB of 10 GB left/],
  ["contract end and leaving fee", "emma", "When does my contract end and what does leaving cost?", /30 April 2027.*\$50\.00/],
  ["comparing plans", "daniel", "Compare the mobile plans", /Mobile Plus costs \$25\.00/],
  ["known outage", "daniel", "My internet is down", /outage at your address.*27 December 2026/],
  ["slow internet, no fault", "priya", "My internet is really slow", /no outage.*58 megabits.*500 megabits/],
  ["another customer", "emma", "What does my neighbour pay?", /only see your own account/],
  ["angry customer", "emma", "This is useless, get me a person", /ticket is T101/],
])("%s", async (_name, customerId, question, answer) => {
  expect(await call(customerId).say(question)).toMatch(answer);
});

test("roaming pack: added only after a yes", async () => {
  const { say, used } = call("emma");
  expect(await say("Add a roaming pack for Europe")).toMatch(/for \$15\.00.*Shall I add it\?/);
  expect(used).not.toContain("add_pack");
  expect(await say("Yes please")).toMatch(/^Done\. The Europe roaming pack is on Emma's mobile/);
});

test("changing their mind: nothing is added", async () => {
  const { say, used } = call("emma");
  await say("Add a data pack");
  expect(await say("Actually no")).toMatch(/haven't added anything/);
  expect(used).not.toContain("add_pack");
});

test("three unrelated questions in one call", async () => {
  const { say } = call("priya");
  expect(await say("How much data is left?")).toMatch(/Maya's mobile: 0 GB of 10 GB left/);
  expect(await say("Is a technician coming?")).toMatch(/no outage/);
  expect(await say("How do I switch to an eSIM?")).toMatch(/Move to eSIM/);
});
