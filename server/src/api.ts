// The API program answers the website. It listens on 127.0.0.1 by default,
// where Cloudflare Tunnel reaches it. See api/ARCHITECTURE.md for what's still
// missing before it goes public.
import "reflect-metadata";

import { once } from "node:events";

import { createApi } from "./api/api.module.js";
import { openDatabase } from "./core/database.js";
import { log, setupLog } from "./core/log.js";
import { runProgram, stopSignal } from "./core/program.js";
import { loadSettings, requireSettings } from "./core/settings.js";

runProgram(async () => {
  const settings = loadSettings(".env");
  requireSettings(settings, "DATABASE_URL");
  setupLog(settings.logLevel);
  const colon = settings.apiAddr.lastIndexOf(":");
  const host = settings.apiAddr.slice(0, colon).replace(/^\[|\]$/g, "");
  const port = Number(settings.apiAddr.slice(colon + 1));
  if (colon < 0 || !Number.isInteger(port)) throw new Error("API_ADDR must be an address and a port, such as 127.0.0.1:8080");

  const stop = stopSignal();
  const db = await openDatabase(settings.databaseUrl);
  try {
    const app = await createApi(settings, db);
    await (host === "" ? app.listen(port) : app.listen(port, host));
    log.info("api started", {
      addr: settings.apiAddr,
      web_origin: settings.webOrigin,
      total_daily_cap: settings.totalDailyCap,
      sample_video_id: settings.sampleVideoId,
    });

    if (!stop.aborted) await once(stop, "abort");
    log.info("api stopping");
    // Requests still running get 10 seconds to finish.
    setTimeout(() => app.getHttpServer().closeAllConnections(), 10_000).unref();
    await app.close();
    log.info("api stopped");
  } finally {
    await db.end();
  }
});
