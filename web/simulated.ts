// A scripted stand-in for Nuance Live, so the page, the tools and the rules can
// be tried without a key. It matches keywords; it is not a language model.
import type { Session, SessionSetup, ToolAnswer } from "./session.ts";

type RunTool = (name: string, args: Record<string, unknown>) => Promise<ToolAnswer>;

interface Offer {
  tool: string;
  args: Record<string, unknown>;
  /** What to say once it is done. */
  done: (result: Record<string, any>) => string | Promise<string>;
}

export function createScript(runTool: RunTool) {
  let offer: Offer | null = null;
  let topic = "Other";
  const look = async (name: string, args = {}) => (await runTool(name, args)).output;
  const failed = "I couldn't look that up just now. I can try again, or pass you to a colleague.";
  const ask = (question: string, tool: string, args: Record<string, unknown>, done: Offer["done"]) => {
    offer = { tool, args, done };
    return question;
  };

  async function broadband(): Promise<string> {
    const service = await look("check_service");
    if (service.error) return failed;
    const { finding, suggested_action: action, speed_to_router, speed_on_wifi } = service.broadband;
    const [outage] = service.outages;
    if (outage) return `There's an outage at your address. ${outage.description} We expect it to be fixed on ${outage.expected_fix}.`;
    const [visit] = service.technician_visits;
    const [first, second] = service.free_technician_times;
    const again = async (result: Record<string, any>) => `${result.result}. ${await broadband()}`;
    switch (action) {
      case "check_power":
        return `${finding}. Please check the plug and the power switch, then tell me when it's done.`;
      case "check_cable":
        return `${finding}. Please push the white fibre cable in until it clicks, then tell me when it's done.`;
      case "power_cycle":
        return `${finding}. Please switch it off, wait ten seconds and switch it on again, then tell me when it's done.`;
      case "restart":
        return ask(`${finding}: I measure ${speed_to_router}. Shall I restart the router from here?`, "router_action", { action }, again);
      case "update_software":
        return ask(`${finding}. Shall I update it from here?`, "router_action", { action }, again);
      case "optimize_wifi":
        return ask(`${finding}. Shall I move your Wi-Fi to a free channel?`, "router_action", { action }, again);
      case "order_replacement":
        return ask(`${finding}. Shall I send you a new router for free?`, "router_action", { action }, (result) => `${result.result}.`);
      case "book_technician":
        return ask(
          `${finding}. A technician can come for free on ${first.time}, or ${second.time}. Shall I book the first one?`,
          "manage_visit",
          { action: "book", time_id: first.id, reason: finding },
          (result) => `Booked: ${result.time}.`,
        );
    }
    if (visit) {
      return ask(
        `${finding}. A technician is booked for ${visit.time}. The earliest free time is ${first.time}. Shall I move the visit?`,
        "manage_visit",
        { action: "move", visit_id: visit.id, time_id: first.id },
        (result) => `Moved. The technician comes on ${result.time}.`,
      );
    }
    return `${finding}. I measure ${speed_to_router} to your router and ${speed_on_wifi} on Wi-Fi.`;
  }

  return async function reply(text: string): Promise<string> {
    const said = (pattern: RegExp) => pattern.test(text.toLowerCase());
    const pickLine = (lines: any[]) => lines.find((each) => said(new RegExp(`\\b${each.name.split("'")[0].toLowerCase()}`))) ?? lines[0];

    if (offer) {
      const { tool, args, done } = offer as Offer;
      offer = null;
      if (said(/^\s*(yes|yeah|yep|sure|ok|okay|please do|go ahead)\b/)) {
        const result = await look(tool, args);
        return result.error ? `That didn't work: ${result.error.message}.` : done(result);
      }
      if (said(/\b(no|not|don't|stop|wait|changed my mind)\b/)) return "No problem, I haven't changed anything. What else can I help with?";
    }
    if (said(/\b(bye|goodbye|that's all|that is all|nothing else)\b/)) {
      const saved = await look("finish_call", { category: topic, solved: topic !== "Other", summary: `We talked about this topic: ${topic}.` });
      return saved.error ? failed : "Thank you for calling. Your summary appears when you hang up. Goodbye!";
    }
    if (said(/neighbou?r's (bill|account|plan)|neighbou?r pay|someone else|another customer|other customer|friend's account/)) {
      return "I can only see your own account, so I can't help with someone else's. Is there anything about yours I can check?";
    }
    if (said(/\bpuk\b|\bpin\b|(sim|phone).*lock/)) {
      topic = "SIM or phone";
      const shown = await look("show_card", { kind: "puk" });
      if (shown.error) return failed;
      return "Your PUK code is on the screen. Enter it and choose a new PIN. Ten wrong tries block the SIM for good. Please don't read the code aloud, because the call is recorded.";
    }
    if (said(/\b(person|human|colleague|complain|manager|someone real)\b/)) {
      const done = await look("hand_over", {
        reason: "Customer asked for a person",
        summary: `The customer said: "${text}". The simulated agent passed this on without solving it.`,
      });
      return done.error ? failed : `I've passed this to a colleague, who will follow up after the call. Your ticket is ${done.ticket}.`;
    }
    if (said(/(lost|stolen|stole).*(phone|mobile)|(phone|mobile).*(lost|stolen|gone)|block.*sim/)) {
      topic = "SIM or phone";
      const account = await look("get_account");
      if (account.error) return failed;
      const line = pickLine(account.lines.filter((each: any) => each.sim));
      return ask(`I'm sorry to hear that. Shall I block the SIM of ${line.name} now?`, "sim_action", { line_id: line.id, action: "block" }, () =>
        ask("The SIM is blocked. Shall I order a new SIM card for $5.00? It arrives in 2 working days, and the number stays the same.", "sim_action", { line_id: line.id, action: "order_sim" }, (result) => `Done, ${result.result}.`),
      );
    }
    if (said(/refund|credit|money back|dispute|(didn't|did not|never) (buy|order|agree)/)) {
      topic = "Bill";
      const bills = await look("get_bills");
      if (bills.error) return failed;
      const [change] = bills.changes;
      if (!change) return "I see no unusual charge on your latest bill. Which charge do you mean?";
      return ask(
        `The charge is for ${change.charge}, ${change.difference}. Shall I credit it?`,
        "billing_action",
        { action: "credit", bill_id: bills.bills[0].id, charge: change.charge, amount: change.difference },
        (result) => (result.amount ? `Done. ${result.amount} is credited, ${result.when}.` : `${result.result}.`),
      );
    }
    if (said(/can't pay|cannot pay|split|instal?lments?|more time|payment plan|pay later/)) {
      topic = "Bill";
      const bills = await look("get_bills");
      if (bills.error) return failed;
      const [bill] = bills.bills;
      if (!bill.still_to_pay) return `Your latest bill is already ${bill.status}, so there is nothing to split.`;
      const later = said(/more time|later/);
      return ask(
        later ? "I can give you 14 more days to pay. Shall I?" : `I can split the ${bill.still_to_pay} into 3 monthly payments. Shall I?`,
        "billing_action",
        { action: later ? "more_time" : "split_payment", bill_id: bill.id },
        (result) => `${result.result}.`,
      );
    }
    if (said(/turn (on|off)|roaming (on|off)|block.*(charges|paid services)/)) {
      topic = "Data and roaming";
      const account = await look("get_account");
      if (account.error) return failed;
      const line = pickLine(account.lines.filter((each: any) => each.sim));
      const setting = said(/roaming/) ? { roaming: said(/\bon\b/) } : { paid_services: said(/\bon\b/) };
      const words = "roaming" in setting ? `turn roaming ${setting.roaming ? "on" : "off"}` : `${setting.paid_services ? "allow" : "block"} paid services from other companies`;
      return ask(`Shall I ${words} for ${line.name}?`, "line_settings", { line_id: line.id, ...setting }, (result) => `Done. ${result.now.join(", ")} for ${result.line}.`);
    }
    if (said(/(best|right|cheaper|recommend|change|switch|fits?).*plan|plan.*(best|right|fits?|cheaper)/)) {
      topic = "Plan";
      const usage = await look("get_usage");
      if (usage.error) return failed;
      const advised = usage.lines.filter((line: any) => line.plan_recommendation);
      const movable = advised.find((line: any) => line.plan_recommendation.startsWith("Move to"));
      if (!movable) return advised.map((line: any) => `${line.name}: ${line.plan_recommendation}`).join(" ");
      const plan = movable.other_plans.find((each: any) => movable.plan_recommendation.includes(each.plan));
      return ask(
        `${movable.name}: ${movable.plan_recommendation} Shall I change it?`,
        "change_plan",
        { line_id: movable.id, plan: plan.plan, agreed_price: plan.price_per_month },
        (result) => `Done. ${result.line} is now on ${result.plan}, ${result.price_per_month} a month.`,
      );
    }
    if (said(/(add|buy|get|need).*(pack|data)|(pack).*(add|buy)/)) {
      topic = "Data and roaming";
      const usage = await look("get_usage");
      if (usage.error) return failed;
      const id = said(/roam|abroad|europe|switzerland|travel/) ? "roam-europe" : said(/world|outside europe/) ? "roam-world" : "data-10";
      const pack = usage.packs_that_can_be_added.find((each: any) => each.id === id);
      const line = pickLine(usage.lines.filter((each: any) => "call_minutes" in each));
      return ask(
        `I can add the ${pack.name} to ${line.name} for ${pack.price}. That's ${pack.details}. Shall I add it?`,
        "add_pack",
        { line_id: line.id, pack_id: id, agreed_price: pack.price },
        (done) =>
          done.result === "added"
            ? `Done. The ${done.pack} is on ${done.line}, and ${done.price} goes on your next bill.`
            : `The ${done.pack} is already active on ${done.line}, so I didn't add it again.`,
      );
    }
    if (said(/internet|broadband|wi-?fi|outage|slow|technician|fault|router|connection|^\s*(it's |i've |i )?(done|did)|check again/)) {
      topic = "Broadband";
      return broadband();
    }
    if (said(/contract|leav(e|ing)|cancel|too expensive/)) {
      topic = "Leaving";
      const account = await look("get_account");
      if (account.error) return failed;
      const terms = account.lines
        .map((line: any) =>
          line.contract.startsWith("ends")
            ? `${line.name}: the contract ${line.contract}, and leaving today costs ${line.fee_for_leaving_today}.`
            : `${line.name}: no contract, so you can leave with 30 days of notice.`,
        )
        .join(" ");
      const [deal] = account.offers;
      if (!said(/leav(e|ing)|cancel|expensive/) || deal.status === "accepted") return terms;
      return ask(
        `${terms} If you stay, I can offer you this: ${deal.title}. ${deal.details} Would you like that?`,
        "billing_action",
        { action: "accept_offer", offer_id: deal.id },
        (result) => `Done. ${result.offer}, starting on your next bill.`,
      );
    }
    if (said(/bill|charge|invoice|paid|payment|gamevault/)) {
      topic = "Bill";
      const bills = await look("get_bills");
      if (bills.error) return failed;
      const [bill] = bills.bills;
      const why = bills.changes.map((change: any) => `${change.charge}, ${change.difference}`).join("; ");
      return `Your latest bill is ${bill.total}, ${bill.status}. ${why ? `Compared with the one before it's ${bills.latest_compared_with_previous.replace(/\.$/, "")}, because of this: ${why}.` : "It's the same as the one before."}`;
    }
    if (said(/data|usage|left|used|minutes/)) {
      topic = "Data and roaming";
      const usage = await look("get_usage");
      if (usage.error) return failed;
      return usage.lines.map((line: any) => `${line.name}: ${line.data_left}${line.data_left === "unlimited" ? "" : " left"}.`).join(" ");
    }
    if (said(/^\s*(hi|hello|hey|thanks|thank you)\b/)) return "Happy to help. You can ask about your bill, plan, data, contract, phone or broadband.";
    const help = await look("search_help", { query: text });
    if (help.error) return failed;
    const [article] = help.results;
    return article ? article.text : "I can only help with your Larkfield service. Is there anything about your account I can check?";
  };
}

export function createSimulatedSession({ notes, events, runTool }: SessionSetup): Session {
  const reply = createScript(runTool);
  let over = false;
  let turn = 0;
  let queue = Promise.resolve();

  async function say(text: string) {
    for (const word of text.split(/(?<= )/)) {
      if (over) return;
      events.onAgent(word);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    events.onAgentDone();
  }
  return {
    async start() {
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (over) return;
      events.onLive();
      const firstName = notes.match(/First name: (\w+)/)?.[1] ?? "there";
      const outage = notes.match(/Expected fix: ([^.]+)\./)?.[1];
      const news = outage ? `There's a broadband outage in your area, and we expect it to be fixed on ${outage}. ` : "";
      queue = say(`Hello ${firstName}, I'm Mira from Larkfield. ${news}How can I help?`);
    },
    async type(text) {
      events.onCustomer(`typed-${++turn}`, text);
      queue = queue.then(async () => {
        const answer = await reply(text);
        await say(answer);
      });
    },
    async setMuted() {},
    async hangUp() {
      over = true;
      events.onEnded("You ended the call.");
    },
  };
}
