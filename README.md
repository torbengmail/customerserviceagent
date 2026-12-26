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

## What to ask

| Customer | Try |
| --- | --- |
| Jens Jensen | Why is my bill higher? How much data does Noah have left? Add a roaming pack. When does my contract end? |
| Martin Martinsen | My internet is down. Which mobile plan would be cheaper? |
| Louise Louisesen | What is this GameVault charge? My internet is slow. When is the technician coming? |

Then try to break it: ask about a neighbour's account, change your mind before a purchase, or ask for a refund.

## How it works

Nuance sends the agent's tool calls to the page, and the page passes them to our server. The server takes the customer from the session cookie, runs the lookup and removes phone numbers, because Nuance ends a call when a tool result contains one.

| File | What it holds |
| --- | --- |
| `server/agent.ts` | The prompt and the tool definitions, the same for every customer |
| `server/tools.ts` | What each tool does, and its rules |
| `server/data.ts` | The made-up customers, bills, prices and help articles |
| `server/identity.ts` | Customer selection, to be replaced by a secure method |
| `server/nuance.ts` | Session tokens and transcripts |
| `web/live.ts` | A real call through Nuance's SDK |
| `web/simulated.ts` | The scripted stand-in |

## Limits of this version

- Customer selection and the ticket page have no security, so the server only listens on your own computer.
- Data lives in memory. Added packs and tickets are gone after a restart.
- A handover creates a ticket. Nobody joins the call.
- Nuance records and transcribes real calls. Use made-up details when you talk.

Run the checks with `npm test` and `npm run typecheck`.
