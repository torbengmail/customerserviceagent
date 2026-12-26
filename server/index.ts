import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";
import { createDb } from "./data.ts";
import { createNuance } from "./nuance.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
const apiKey = process.env.NUANCE_API_KEY?.trim();
const password = process.env.SITE_PASSWORD?.trim();
const port = Number(process.env.PORT) || 3000;
// Render sets RENDER. There, or with a password, the server accepts visitors
// from outside this computer. It never does so without a password.
const hosted = Boolean(process.env.RENDER || password);
if (hosted && (password?.length ?? 0) < 12) {
  console.error("Set SITE_PASSWORD to at least 12 characters before putting this online.");
  process.exit(1);
}

const server = createApp({
  db: createDb(),
  nuance: apiKey ? createNuance(apiKey) : undefined,
  staticDir: fileURLToPath(new URL("../dist", import.meta.url)),
  password,
  maxCallSeconds: (Number(process.env.MAX_CALL_MINUTES) || 15) * 60,
  maxCallsPerDay: Number(process.env.MAX_CALLS_PER_DAY) || 50,
});
server.listen(port, hosted ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(hosted ? `Listening on port ${port}, behind the password` : `Open http://localhost:${port}`);
  if (!hosted) console.log(`Tickets for colleagues: http://localhost:${port}/handover`);
  console.log(apiKey ? "Live: calls use your Nuance credits." : "Simulated agent: set NUANCE_API_KEY for real calls.");
});
