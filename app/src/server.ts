import { app } from "./app.js";
import { initDb, pool } from "./db.js";

const PORT = Number(process.env.PORT ?? 3000);

await initDb();
const server = app.listen(PORT, () => console.log(`azureforge-api listening on :${PORT}`));

// Graceful shutdown: Docker and Kubernetes send SIGTERM before killing the container
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
