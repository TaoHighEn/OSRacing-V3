"use client";

import { useState } from "react";
import { Icon } from "@/components/icons";
import type { AwardType } from "@/lib/matches";

/** 為一位隊員新增 Award：選到需要數值的項目（MARK）才出現 5～9 的輸入框。 */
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
  const needsValue = types.find((t) => t.code === code)?.needs_value ?? false;
  return (
    <form action={action} className="award-form">
      <input type="hidden" name="player_id" value={playerId} />
      <select name="award" required value={code} onChange={(e) => setCode(e.target.value)} aria-label={`${playerName} 的 Award`}>
        <option value="" disabled>選擇 Award</option>
        {types.map((t) => <option key={t.code} value={t.code}>{t.code}</option>)}
      </select>
      {needsValue && (
        <input type="number" name="mark" required min={5} max={9} step={1} inputMode="numeric" placeholder="5～9" aria-label={`${code} 數值（5～9）`} />
      )}
      <button type="submit" className="sm"><Icon name="plus" size={14} /> 新增</button>
    </form>
  );
}
