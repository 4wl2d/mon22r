import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { serveStatic } from "@hono/node-server/serve-static";
import { hasAccess, type Mon22rDb } from "@mon22r/db";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";

import { registerAccounts } from "./api/accounts.js";
import { registerBudget } from "./api/budget.js";
import type { ApiDeps, AppEnv, AppHooks } from "./api/context.js";
import { registerEntries } from "./api/entries.js";
import { answerError, noAccess } from "./api/errors.js";
import { registerPeople } from "./api/people.js";
import { readLaunchUser } from "./auth.js";
import { text } from "./copy.js";
import { createRuntime, type Runtime, readHealth } from "./health.js";
import { type Logger, silentLogger } from "./log.js";

const BODY_LIMIT_BYTES = 256 * 1024;

/** The Mini App's HTTP side: access, the API by area (`api/`), health, and the page itself. */
export function createApp(
  input: AppHooks & {
    readonly db: Mon22rDb;
    readonly botToken: string;
    readonly allowed: ReadonlySet<number>;
    readonly miniAppDist?: string;
    readonly now?: () => Date;
    readonly log?: Logger;
    readonly runtime?: Runtime;
  },
): Hono<AppEnv> {
  const { db, allowed } = input;
  const now = input.now ?? (() => new Date());
  const log = input.log ?? silentLogger;
  const runtime = input.runtime ?? Object.assign(createRuntime("dev"), { pollingExpected: false });
  const dist = input.miniAppDist ?? resolve(process.cwd(), "apps/miniapp/dist");
  const app = new Hono<AppEnv>();
  let files: MiddlewareHandler<AppEnv> | null = null;
  let indexHtml: string | null = null;

  app.onError((error, c) => answerError(error, c, log));

  // The Mini App runs inside Telegram's web clients in a frame, and in native clients in a web view.
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
        frameAncestors: ["'self'", "https://web.telegram.org", "https://*.telegram.org"],
      },
      xFrameOptions: false,
      referrerPolicy: "no-referrer",
      strictTransportSecurity: "max-age=31536000",
      crossOriginResourcePolicy: "same-origin",
      crossOriginOpenerPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.get("/healthz", (c) => {
    const report = readHealth(db, runtime, now().getTime());
    c.header("Cache-Control", "no-store");
    return c.json(report, report.ok ? 200 : 503);
  });

  app.use("/api/*", async (c, next) => {
    const started = performance.now();
    c.header("Cache-Control", "no-store");
    try {
      await next();
    } finally {
      log.info("request", {
        method: c.req.method,
        path: c.req.routePath,
        status: c.res.status,
        ms: Math.round(performance.now() - started),
      });
    }
  });

  app.use("/api/*", bodyLimit({ maxSize: BODY_LIMIT_BYTES }));

  app.use("/api/*", async (c, next) => {
    const person = readLaunchUser(c.req.header("authorization"), input.botToken);
    // Asked on every request, so taking somebody's access away works at once.
    if (!hasAccess(db, allowed, person.id)) throw noAccess(text.denied);
    c.set("person", person);
    await next();
  });

  const deps: ApiDeps = { db, allowed, now, log, version: runtime.version, hooks: input };
  registerPeople(app, deps);
  registerEntries(app, deps);
  registerAccounts(app, deps);
  registerBudget(app, deps);

  app.use("/*", async (c, next) => {
    await next();
    if (c.req.path.startsWith("/api") || c.req.path === "/healthz" || c.res.status !== 200) return;
    // Vite puts a content hash in every file name under assets/, so those never change. The page itself must
    // be revalidated, or a new release would not be picked up.
    const immutable = c.req.path.startsWith("/assets/");
    c.res.headers.set("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "no-cache");
  });

  app.use("/*", async (c, next) => {
    if (c.req.path.startsWith("/api") || !existsSync(dist)) return next();
    files ??= serveStatic({ root: dist }) as MiddlewareHandler<AppEnv>;
    return files(c, next);
  });

  app.notFound((c) => {
    if (c.req.path.startsWith("/api")) return c.json({ error: "Not found", code: "not_found" }, 404);
    // A missing hashed asset must be a 404, not the page: otherwise a stale client caches HTML as script.
    if (c.req.method !== "GET" || c.req.path.startsWith("/assets/")) return c.text("Not found", 404);
    const index = resolve(dist, "index.html");
    if (indexHtml === null && existsSync(index)) indexHtml = readFileSync(index, "utf8");
    if (indexHtml === null) return c.text("Not found", 404);
    return c.html(indexHtml);
  });

  return app;
}
