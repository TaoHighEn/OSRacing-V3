// 建置時的資料轉換（純 Node，給 migrate.mjs 與測試使用）。

/**
 * 舊版的截止快照只存「姓名（綽號）」文字，改名後就對不上。轉成以 player id 記錄：
 * - 參加／不參加：以回覆紀錄（entries，截止後不會再變）為準。
 * - 已刪除成員的回覆不在 entries 裡，從舊快照補回文字（id 為 null）。
 * - 未回覆：依目前的名稱對回同隊成員，對不到或有同名時只保留文字。
 */
/** @param {import("postgres").Sql} sql */
export async function convertRosterSnapshots(sql) {
  const events = await sql`
    SELECT id, team_id, roster FROM race_events
    WHERE closed_at IS NOT NULL AND roster IS NOT NULL AND NOT (roster ? 'members')`;
  for (const event of events) {
    const old = event.roster;
    const replied = await sql`
      SELECT p.id::text AS id, p.name, p.nickname, player_label(p.name, p.nickname) AS label, en.status
      FROM entries en JOIN players p ON p.id = en.player_id
      WHERE en.event_id = ${event.id}
      ORDER BY en.updated_at, p.id`;
    const members = replied.map((r) => ({ id: r.id, label: r.label, status: r.status }));

    for (const status of ["yes", "no"]) {
      const labels = old[status] ?? [];
      const unmatched = replied.filter((r) => r.status === status);
      const take = (predicate) => {
        const i = unmatched.findIndex(predicate);
        if (i === -1) return false;
        unmatched.splice(i, 1);
        return true;
      };
      // 1. 名稱沒變  2. 只改了姓名或只改了綽號
      const leftover = labels.filter((label) => !take((r) => r.label === label));
      const deleted = leftover.filter((label) => {
        const [, name = label, nickname = ""] = label.match(/^(.*?)(?:（(.*)）)?$/) ?? [];
        return !take((r) => r.name === name || (nickname !== "" && r.nickname === nickname));
      });
      // 3. 對不上的：成員已被刪除，回覆不在 entries 裡，保留文字。數量以兩邊人數差為上限。
      const missing = Math.max(labels.length - replied.filter((r) => r.status === status).length, 0);
      for (const label of deleted.slice(0, missing)) members.push({ id: null, label, status });
    }

    const used = new Set(members.map((m) => m.id).filter(Boolean));
    for (const label of old.pending ?? []) {
      const matches = await sql`
        SELECT id::text AS id FROM players
        WHERE team_id = ${event.team_id} AND player_label(name, nickname) = ${label}`;
      const candidates = matches.map((m) => m.id).filter((id) => !used.has(id));
      const id = candidates.length === 1 ? candidates[0] : null;
      if (id) used.add(id);
      members.push({ id, label, status: null });
    }

    const roster = { race_name: old.race_name ?? "", note: old.note ?? "", members };
    await sql`UPDATE race_events SET roster = ${sql.json(roster)} WHERE id = ${event.id}`;
  }
  return events.length;
}

