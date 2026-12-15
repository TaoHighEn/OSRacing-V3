"use client";

import { useState } from "react";
import { Icon } from "@/components/icons";
import type { AwardType } from "@/lib/matches";

/** 為一位隊員新增 Award：MARK 要填 5～9 的數值；OFF 以外的項目都要填次數。 */
export function AwardForm({
  action,
  playerId,
  playerName,
  types,
}: {
  action: (formData: FormData) => Promise<void>;
  playerId: string;
  playerName: string;
  types: AwardType[];
}) {
  const [code, setCode] = useState("");
  const type = types.find((t) => t.code === code);
  return (
    <form action={action} className="award-form">
      <input type="hidden" name="player_id" value={playerId} />
      <select name="award" required value={code} onChange={(e) => setCode(e.target.value)} aria-label={`${playerName} 的 Award`}>
        <option value="" disabled>選擇 Award</option>
        {types.map((t) => <option key={t.code} value={t.code}>{t.code}</option>)}
      </select>
      {type?.needs_value && (
        <label>
          <span>數值</span>
          <input type="number" name="mark" required min={5} max={9} step={1} inputMode="numeric" placeholder="5～9" aria-label={`${code} 數值（5～9）`} />
        </label>
      )}
      {type?.has_count && (
        <label>
          <span>次數</span>
          <input key={code} type="number" name="times" required min={1} max={10} step={1} defaultValue={1} inputMode="numeric" aria-label={`${code} 次數（1～10）`} />
        </label>
      )}
      <button type="submit" className="sm"><Icon name="plus" size={14} /> 新增</button>
    </form>
  );
}
