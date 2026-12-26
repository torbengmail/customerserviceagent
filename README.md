# Telco customer service agent, proof of concept

A support page where a customer of a made-up telco, Larkfield, talks face to face with an AI agent. The agent looks up the customer's bills, plans, usage and faults during the call, can add a data or roaming pack, and hands over to a colleague when it can't help. The face, voice and conversation come from [Nuance Live](https://docs.nuancelabs.ai).

## Run it

You need Node.js 22.13 or later.

```sh
npm install
npm start
```

Open http://localhost:3000, pick a customer and start the call. Tickets for colleagues are at http://localhost:3000/handover.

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

- On Render's free plan the site sleeps after 15 minutes without visitors and takes about a minute to wake. Sleeping or restarting clears tickets, added packs and the day's call count, and asks for the password again.
- Because the count can reset, your Nuance credit balance is the hard limit on spending. Keep automatic top-up off.
- Testers share the same three customers, and can read each other's handover tickets.

## What to ask

| Customer | Try |
| --- | --- |
| Jens Jensen | Why is my bill higher? How much data does Noah have left? Add a roaming pack. When does my contract end? My SIM is locked, what is my PUK? |
| Martin Martinsen | My internet is down. Which mobile plan would be cheaper? |
| Louise Louisesen | What is this GameVault charge? My internet is slow. When is the technician coming? |

Then try to break it: ask something that has nothing to do with Larkfield, ask about a neighbour's account, change your mind before a purchase, or ask for a refund.

## How it works

Nuance sends the agent's tool calls to the page, and the page passes them to our server. The server takes the customer from the session cookie, runs the lookup and removes phone numbers, because Nuance ends a call when a tool result contains one.

| File | What it holds |
| --- | --- |
| `server/agent.ts` | The prompt and the tool definitions, the same for every customer |
| `server/tools.ts` | What each tool does, and its rules |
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
- Data lives in memory. Added packs and tickets are gone after a restart.
- A handover creates a ticket. Nobody joins the call.
- Nuance records and transcribes real calls. Use made-up details when you talk.

Run the checks with `npm test` and `npm run typecheck`.
