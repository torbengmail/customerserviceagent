// A scripted stand-in for Nuance Live, so the page, the tools and the rules can
// be tried without a key. It matches keywords; it is not a language model.
import type { Session, SessionSetup, ToolAnswer } from "./session.ts";

type RunTool = (name: string, args: Record<string, unknown>) => Promise<ToolAnswer>;

export function createScript(runTool: RunTool) {
  let offer: { line_id: string; pack_id: string; agreed_price: string; words: string } | null = null;
  const look = async (name: string, args = {}) => (await runTool(name, args)).output;
  const failed = "I couldn't look that up just now. I can try again, or pass you to a colleague.";

  return async function reply(text: string): Promise<string> {
    const said = (pattern: RegExp) => pattern.test(text.toLowerCase());

    if (offer) {
      const agreed = offer;
      offer = null;
      if (said(/^\s*(yes|yeah|yep|sure|ok|okay|please do|go ahead)\b/)) {
        const { words, ...args } = agreed;
        const done = await look("add_pack", args);
        if (done.error) return `That didn't work: ${done.error.message}.`;
        await runTool("show_card", { kind: "usage" });
        return done.result === "added"
          ? `Done. The ${done.pack} is on ${done.line}, and ${done.price} goes on your next bill.`
          : `The ${done.pack} is already active on ${done.line}, so I didn't add it again.`;
      }
      if (said(/\b(no|not|don't|stop|wait|changed my mind)\b/)) return "No problem, I haven't added anything. What else can I help with?";
    }
    if (said(/neighbou?r|someone else|another customer|other customer|friend's account/)) {
      return "I can only see your own account, so I can't help with someone else's. Is there anything about yours I can check?";
    }
    if (said(/\bpuk\b|\bpin\b|(sim|phone).*(lock|block)/)) {
      const shown = await look("show_card", { kind: "puk" });
      if (shown.error) return failed;
      return "Your PUK code is on the screen. Enter it and choose a new PIN. Ten wrong tries block the SIM for good. Please don't read the code aloud, because the call is recorded.";
    }
    if (said(/\b(person|human|colleague|complain|manager|refund|someone real)\b/)) {
      const done = await look("hand_over", {
        reason: said(/refund/) ? "Refund request" : "Customer asked for a person",
        summary: `The customer said: "${text}". The simulated agent passed this on without solving it.`,
      });
      return done.error ? failed : `I've passed this to a colleague, who will follow up after the call. Your ticket is ${done.ticket}.`;
    }
    if (said(/(add|buy|get|need).*(pack|data)|(pack).*(add|buy)/)) {
      const usage = await look("get_usage");
      if (usage.error) return failed;
      const id = said(/roam|abroad|europe|switzerland|travel/) ? "roam-europe" : said(/world|outside europe/) ? "roam-world" : "data-10";
      const pack = usage.packs_that_can_be_added.find((each: any) => each.id === id);
      const mobiles = usage.lines.filter((line: any) => "call_minutes" in line);
      const line = mobiles.find((each: any) => said(new RegExp(each.name.split("'")[0].toLowerCase()))) ?? mobiles[0];
      offer = { line_id: line.id, pack_id: id, agreed_price: pack.price, words: pack.name };
      return `I can add the ${pack.name} to ${line.name} for ${pack.price}. That's ${pack.details}. Shall I add it?`;
    }
    if (said(/internet|broadband|wi-?fi|outage|slow|technician|fault|router light|connection/)) {
      const service = await look("check_service");
      if (service.error) return failed;
      await runTool("show_card", { kind: "service" });
      const [outage] = service.outages;
      if (outage) return `There's an outage at your address. ${outage.description} We expect it to be fixed on ${outage.expected_fix}.`;
      const [line] = service.broadband;
      if (line.result === "normal") return `Your broadband looks normal. I measure ${line.measured_now} right now, and there's no outage.`;
      return `There's no outage, but I measure ${line.measured_now} and your plan is ${line.plan_speed}. Try restarting the router: unplug it, wait 30 seconds and plug it in again. If it stays slow, we send a technician for free.`;
    }
    if (said(/contract|leav(e|ing)|cancel/)) {
      const account = await look("get_account");
      if (account.error) return failed;
      await runTool("show_card", { kind: "plan" });
      return account.lines
        .map((line: any) =>
          line.contract.startsWith("ends")
            ? `${line.name}: the contract ${line.contract}, and leaving today costs ${line.fee_for_leaving_today}.`
            : `${line.name}: no contract, so you can leave with 30 days of notice.`,
        )
        .join(" ");
    }
    if (said(/bill|charge|invoice|paid|payment|gamevault/)) {
      const bills = await look("get_bills");
      if (bills.error) return failed;
      await runTool("show_card", { kind: "bill" });
      const [bill] = bills.bills;
      const why = bills.changes.map((change: any) => `${change.charge}, ${change.difference}`).join("; ");
      return `Your latest bill is ${bill.total}, ${bill.status}. ${why ? `Compared with the one before it's ${bills.latest_compared_with_previous.replace(/\.$/, "")}, because of this: ${why}.` : "It's the same as the one before."}`;
    }
    if (said(/data|usage|left|used|minutes/)) {
      const usage = await look("get_usage");
      if (usage.error) return failed;
      await runTool("show_card", { kind: "usage" });
      return usage.lines.map((line: any) => `${line.name}: ${line.data_left}${line.data_left === "unlimited" ? "" : " left"}.`).join(" ");
    }
    if (said(/^\s*(hi|hello|hey|thanks|thank you)\b/)) return "Happy to help. You can ask about your bill, plan, data, contract or broadband.";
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
      queue = say(`Hello ${firstName}, I'm Mira from Larkfield. How can I help?`);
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
