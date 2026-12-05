import express, { type Request, type Response, type NextFunction } from "express";
import { randomBytes } from "node:crypto";
import client from "prom-client";
import { pool } from "./db.js";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"\;

// ---- metrics ----
client.collectDefaultMetrics();
const httpRequests = new client.Counter({
  name: "http_requests_total",
  help: "HTTP requests",
  labelNames: ["method", "route", "status"] as const,
});
const httpDuration = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request duration",
  labelNames: ["method", "route"] as const,
  buckets: [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2],
});
const redirects = new client.Counter({ name: "redirects_total", help: "Successful redirects" });

export const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "10kb" }));

app.use((req: Request, res: Response, next: NextFunction) => {
  const end = httpDuration.startTimer();
  res.on("finish", () => {
    const route = req.route?.path ?? "unmatched";
    httpRequests.inc({ method: req.method, route, status: res.statusCode });
    end({ method: req.method, route });
  });
  next();
});

function isValidUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:"\;
  } catch {
    return false;
  }
}

// ---- routes (fixed paths before /:code) ----
app.get("/healthz", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", db: "up" });
  } catch {
    res.status(503).json({ status: "degraded", db: "down" });
  }
});

app.get("/metrics", async (_req, res) => {
  res.set("Content-Type", client.register.contentType);
  res.send(await client.register.metrics());
});

app.post("/links", async (req, res) => {
  const { url } = req.body ?? {};
  if (!isValidUrl(url)) {
    res.status(400).json({ error: "body must be {\"url\": \"http(s)://...\"}" });
    return;
  }
  const code = randomBytes(5).toString("base64url");
  await pool.query("INSERT INTO links (code, url) VALUES ($1, $2)", [code, url]);
  res.status(201).json({ code, url, short: `${BASE_URL}/${code}` });
});

app.get("/links/:code/stats", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT code, url, clicks, created_at FROM links WHERE code = $1",
    [req.params.code],
  );
  if (rows.length === 0) {
    res.status(404).json({ error: "not found" });
    return;
  }
  res.json(rows[0]);
});

app.get("/:code", async (req, res) => {
  const { rows } = await pool.query(
    "UPDATE links SET clicks = clicks + 1 WHERE code = $1 RETURNING url",
    [req.params.code],
  );
  if (rows.length === 0) {
    res.status(404).json({ error: "not found" });
    return;
  }
  redirects.inc();
  res.redirect(302, rows[0].url);
});

// ---- errors ----
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "internal error" });
});
