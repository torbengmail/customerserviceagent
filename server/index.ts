import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";
import { createDb } from "./data.ts";
import { createNuance } from "./nuance.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
const apiKey = process.env.NUANCE_API_KEY?.trim();
const port = Number(process.env.PORT) || 3000;

const server = createApp({
  db: createDb(),
  nuance: apiKey ? createNuance(apiKey) : undefined,
  staticDir: fileURLToPath(new URL("../dist", import.meta.url)),
});
// This computer only: the demo has no real sign-in, and calls cost credits.
server.listen(port, "127.0.0.1", () => {
  console.log(`Open http://localhost:${port}`);
  console.log(`Tickets for colleagues: http://localhost:${port}/handover`);
  console.log(apiKey ? "Live: calls use your Nuance credits." : "Simulated agent: set NUANCE_API_KEY in .env for real calls.");
});
