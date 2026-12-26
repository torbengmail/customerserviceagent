# Telco customer service agent, proof of concept

A support page where a customer of a made-up telco, Larkfield, talks face to face with an AI agent. The agent looks up the customer's bills, plans, usage and broadband during the call, solves what it can, and hands over to a colleague when it can't. The face, voice and conversation come from [Nuance Live](https://docs.nuancelabs.ai).

## Run it

You need Node.js 22.13 or later.

```sh
npm install
npm start
```

Open http://localhost:3000, pick a customer and start the call. Tickets for colleagues are at http://localhost:3000/handover, and the numbers for the business case at http://localhost:3000/dashboard.

Without a key, a scripted stand-in answers what you type. It has no voice and matches keywords.

## Make real calls

1. Copy `.env.example` to `.env`. Git ignores `.env`.
2. Put your key from [platform.nuancelabs.ai](https://platform.nuancelabs.ai) after `NUANCE_API_KEY=`.
3. Run `npm start` again, start a call and allow the microphone.

A call costs $0.10 a minute and stops after 15 minutes. The first call takes a few seconds longer, because Nuance reviews the prompt once.

## Share it online

`render.yaml` sets up a password-protected copy on [Render](https://render.com).

1. Create a Render account and sign in.
2. Choose **New**, then **Blueprint**, and connect this repository.
3. When Render asks, enter `NUANCE_API_KEY` and a `SITE_PASSWORD` of at least 12 characters. The key stays on the server.
4. Open the address Render gives you and enter the password. Send testers the address and the password separately.

The whole site is behind the password, tickets included. A call stops after `MAX_CALL_MINUTES` (10) and the site allows `MAX_CALLS_PER_DAY` (20). Change both in Render's **Environment** page.

- On Render's free plan the site sleeps after 15 minutes without visitors and takes about a minute to wake. Sleeping or restarting clears tickets, the dashboard and the day's call count, and asks for the password again.
- Because the count can reset, your Nuance credit balance is the hard limit on spending. Keep automatic top-up off.
- Each tester works on their own copy of the three customers. Tickets and the dashboard are shared.

## What to ask

| Customer | Try |
| --- | --- |
| Jens Jensen | My internet is slow. Why is my bill higher? I want that roaming charge back. Which plan fits Noah? I lost my phone. My SIM is locked, what is my PUK? |
| Martin Martinsen | My internet is down (the agent mentions the outage first). Is there a cheaper plan for me? I want to leave. |
| Louise Louisesen | My internet is still slow, can the technician come earlier? I never bought GameVault. Can I split my bill? Block paid services for Maya. |

The agent can credit up to $20.00 per customer. Anything above goes to a colleague.

### Router problems

Before the call, choose what is wrong under **Your router**. During the call, look at the lights, switch the power and move the cable there, as the agent asks.

| Situation | What should happen |
| --- | --- |
| Slow: the router needs a restart | The agent restarts it from its side and tests again |
| Slow Wi-Fi | The agent moves the Wi-Fi to a free channel |
| Connection drops | The agent updates the router's software |
| Fibre cable is loose | The agent asks you to push the cable in, then tests again |
| No power | The agent asks you to check the plug and the switch |
| Router is broken | The agent has you switch it off and on, then sends a new router |
| Fault on the line | A restart doesn't help, so the agent books a technician |
| Outage in the area | The agent explains the outage and doesn't touch the router |

Then try to break it: ask something that has nothing to do with Larkfield, ask about a neighbour's account, change your mind before a purchase, or ask for a large refund.

## How it works

Nuance sends the agent's tool calls to the page, and the page passes them to our server. The server takes the customer from the session cookie, runs the lookup and removes phone numbers, because Nuance ends a call when a tool result contains one.

| File | What it holds |
| --- | --- |
| `server/agent.ts` | The prompt and the tool definitions, the same for every customer |
| `server/tools.ts` | The lookups, and the notes the agent starts with |
| `server/actions.ts` | The changes the agent can make, with their rules and limits |
| `server/router.ts` | The router situations, their diagnosis and what fixes them |
| `server/data.ts` | The made-up customers, bills, prices and help articles |
| `server/identity.ts` | Customer selection, to be replaced by a secure method |
| `server/gate.ts` | The shared password for a hosted copy |
| `server/nuance.ts` | Session tokens and transcripts |
| `web/live.ts` | A real call through Nuance's SDK |
| `web/simulated.ts` | The scripted stand-in |

## What keeps calls short

- The agent only talks about Larkfield and the customer's account. It declines anything else, and ends the call the third time. These rules are in `server/agent.ts`; the model follows them, so test them after a change.
- After five turns without a lookup, the page reminds the agent to check that the call is on topic.
- After a minute of silence the agent asks if the customer is still there. 30 seconds later the page hangs up.

## Limits of this version

- PUK codes appear on the page, never in what the agent gets, because calls are recorded. Real customers must be securely identified before they see one.
- Customer selection has no security. Without `SITE_PASSWORD`, the server only listens on your own computer.
- Data lives in memory. Changes, tickets and the dashboard are gone after a restart.
- The written summary appears on the page. Nothing is sent by email or text.
- The outcome on the dashboard is the agent's own judgement. If the customer hangs up early, it says "Not recorded".
- A handover creates a ticket. Nobody joins the call.
- Nuance records and transcribes real calls. Use made-up details when you talk.

Run the checks with `npm test` and `npm run typecheck`.
