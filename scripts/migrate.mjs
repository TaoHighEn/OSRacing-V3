import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { convertRosterSnapshots } from "./roster-snapshots.mjs";

const url = process.env.DATABASE_URL;

if (!url) {
  if (process.env.VERCEL) {
    console.error("[migrate] 缺少 DATABASE_URL，無法部署。");
    process.exit(1);
  }
  console.warn("[migrate] 未設定 DATABASE_URL，略過。");
  process.exit(0);
}

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
try {
  const schema = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");
  await sql.unsafe(schema);
  const converted = await sql.begin((tx) => convertRosterSnapshots(tx));
  console.log(`[migrate] 資料表已就緒。${converted ? `轉換 ${converted} 筆舊名單快照。` : ""}`);
} finally {
  await sql.end();
}
