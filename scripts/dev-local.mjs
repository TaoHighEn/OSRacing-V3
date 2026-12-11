// 本機預覽：啟動記憶體中的 PGlite 資料庫 → 建表 → 範例資料 → next dev。
// LINE 一律走模擬模式，不會碰到正式資料庫或真的發 LINE 訊息。
import { spawn } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const DB_PORT = 55432;
const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: "127.0.0.1", maxConnections: 20 });
await server.start();
console.log(`[local] PGlite 資料庫：127.0.0.1:${DB_PORT}`);

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres`,
  LINE_DRY_RUN: "1",
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || "osracing",
  SYSTEM_ADMIN_PASSWORD: process.env.SYSTEM_ADMIN_PASSWORD || "system123",
  BOT_API_SECRET: process.env.BOT_API_SECRET || "local-bot-secret",
  CRON_SECRET: "local-cron-secret",
  VERCEL_ENV: "",
};

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: "inherit", shell: process.platform === "win32" });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(" ")} 結束碼 ${code}`))));
  });
}

await run("node", ["scripts/migrate.mjs"]);
await run("node", ["scripts/dev-seed.mjs"]);
console.log(`[local] 系統管理：/admin_login（admin / ${env.SYSTEM_ADMIN_PASSWORD}）`);
console.log(`[local] 隊伍登入：osracing / ${env.ADMIN_PASSWORD}、taichung / taichung123　API 金鑰：${env.BOT_API_SECRET}`);
await run("npx", ["next", "dev", "-p", process.env.PORT || "3000"]);
