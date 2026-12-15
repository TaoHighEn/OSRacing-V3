"use client";

// 比賽項目表單：所有局（含新增的）在同一個表單，選完按一次「儲存比賽項目」即可。
import { useState, type FormEvent } from "react";
import { Icon } from "@/components/icons";
import { ConfirmButton } from "@/app/admin/ui";
import { gameNoLabel, MAX_ITEM_GAMES } from "@/lib/item-games";

export type GameOption = { id: string; label: string; active: boolean; zeroOne: boolean };
export type ItemRow = {
  id: string;
  name: string;
  slots: number;
  /** 舊資料沒有對應比賽項目時，用 legacy 的 game_type_id 預選第 1 場。 */
  games: { game_no: number; game_type_id: string; xuefen: boolean }[];
  legacyGameTypeId: string | null;
};

const NUMS = Array.from({ length: MAX_ITEM_GAMES }, (_, i) => i + 1);

function GameSelect({ games, name, value, required, empty }: { games: GameOption[]; name: string; value?: string | null; required?: boolean; empty: string }) {
  const options = games.filter((g) => g.active || g.id === value);
  return (
    <select name={name} defaultValue={value ?? ""} aria-label={empty}>
      <option value="" disabled={required}>{empty}</option>
      {options.map((g) => <option key={g.id} value={g.id}>{g.label}{g.active ? "" : "・已停用"}</option>)}
    </select>
  );
}

/** 一局的欄位：上場人數、第 1 場、第 2 場（可不比）、加賽（有第 2 場時必填），各場可勾雪分。 */
function Fields({ games, prefix, item, isNew }: { games: GameOption[]; prefix: string; item?: ItemRow; isNew?: boolean }) {
  const game = (n: number) => item?.games.find((g) => g.game_no === n);
  return (
    <div className="item-fields">
      <label><span>上場人數</span>
        <select name={`${prefix}slots`} defaultValue={item?.slots ?? 1}>
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} 人</option>)}
        </select>
      </label>
      {NUMS.map((n) => (
        <div key={n} className="item-game">
          <span className="faint">{gameNoLabel(MAX_ITEM_GAMES, n)}</span>
          <GameSelect
            games={games}
            name={`${prefix}game_type_id_${n}`}
            value={game(n)?.game_type_id ?? (n === 1 ? item?.legacyGameTypeId : null)}
            required={n === 1 && !isNew}
            empty={n === 1 ? "請選擇比賽項目" : n === 2 ? "不比（一局只比 1 場）" : "1:1 時的加賽項目"}
          />
          <label className="check" title="雪分只適用 01 遊戲，限多人賽（2 人以上）"><input type="checkbox" name={`${prefix}xuefen_${n}`} defaultChecked={game(n)?.xuefen} /> 雪分</label>
        </div>
      ))}
    </div>
  );
}

/** 送出前先在畫面上檢查，避免整份表單因為一局填錯而重填。 */
function check(form: HTMLFormElement, games: GameOption[]): string | null {
  const data = new FormData(form);
  const prefixes = [
    ...data.getAll("item_id").map((id) => ({ prefix: `i${id}_`, isNew: false })),
    ...data.getAll("new_key").map((k) => ({ prefix: `n${k}_`, isNew: true })),
  ];
  const byId = new Map(games.map((g) => [g.id, g]));
  for (const [i, { prefix, isNew }] of prefixes.entries()) {
    const ids = NUMS.map((n) => String(data.get(`${prefix}game_type_id_${n}`) ?? ""));
    if (isNew && ids.every((id) => !id)) continue;
    const slots = Number(data.get(`${prefix}slots`));
    const where = `第 ${i + 1} 局：`;
    if (!ids[0]) return `${where}請選擇第 1 場的比賽項目`;
    if (ids[2] && !ids[1]) return `${where}有加賽時要先設定第 2 場`;
    if (ids[1] && !ids[2]) return `${where}有第 2 場時，請設定 1:1 時的加賽項目`;
    for (const [j, id] of ids.entries()) {
      if (!id || data.get(`${prefix}xuefen_${j + 1}`) !== "on") continue;
      const g = byId.get(id);
      if (g && !g.zeroOne) return `${where}雪分只適用 01 遊戲，「${g.label}」不能勾選雪分`;
      if (slots < 2) return `${where}雪分限多人賽，上場人數要 2 人以上`;
    }
  }
  return null;
}

export function ItemsForm({ action, items, games }: { action: (formData: FormData) => Promise<void>; items: ItemRow[]; games: GameOption[] }) {
  const [rows, setRows] = useState<number[]>(items.length === 0 ? [1] : []);
  const [next, setNext] = useState(2);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    // 刪除不用檢查被刪的那一局；其他動作都會一起儲存整份表單，所以都要檢查。
    const problem = check(e.currentTarget, games);
    if (problem && !submitter?.value.startsWith("delete:")) {
      e.preventDefault();
      setError(problem);
      return;
    }
    setError(null);
  };

  return (
    <form action={action} onSubmit={onSubmit}>
      <ul className="list compact">
        {items.map((item, i) => (
          <li key={item.id} className="item-row">
            <input type="hidden" name="item_id" value={item.id} />
            <div className="row between">
              <b>{i + 1}. {item.name}</b>
              {item.games.length === 0 && <span className="badge pending">未對應比賽項目，請選擇</span>}
            </div>
            <Fields games={games} prefix={`i${item.id}_`} item={item} />
            <div className="row nowrap" style={{ justifyContent: "flex-end" }}>
              <button type="submit" name="op" value={`up:${item.id}`} className="sm ghost" disabled={i === 0} aria-label="上移">↑</button>
              <button type="submit" name="op" value={`down:${item.id}`} className="sm ghost" disabled={i === items.length - 1} aria-label="下移">↓</button>
              <ConfirmButton className="sm ghost" name="op" value={`delete:${item.id}`} message={`確定要刪除「${item.name}」嗎？所有隊伍已排的人員會一併移除。（其他局的修改會一起儲存）`}>刪除</ConfirmButton>
            </div>
          </li>
        ))}
        {rows.map((key, i) => (
          <li key={`new-${key}`} className="item-row">
            <input type="hidden" name="new_key" value={key} />
            <div className="row between">
              <b>{items.length + i + 1}. 新增一局</b>
              <button type="button" className="sm ghost" onClick={() => setRows(rows.filter((k) => k !== key))}>移除</button>
            </div>
            <Fields games={games} prefix={`n${key}_`} isNew />
          </li>
        ))}
      </ul>
      <div className="card-foot">
        {error && <div className="alert error" role="alert">{error}</div>}
        <div className="row">
          <button type="button" onClick={() => { setRows([...rows, next]); setNext(next + 1); }}>
            <Icon name="plus" size={15} /> 再加一局
          </button>
          <button type="submit" name="op" value="save" className="primary">儲存比賽項目</button>
        </div>
        <p className="faint" style={{ margin: 0 }}>選完所有局再按一次「儲存比賽項目」即可；沒有選比賽項目的新增列不會儲存。</p>
      </div>
    </form>
  );
}
