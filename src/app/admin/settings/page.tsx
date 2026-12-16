import { requireAdmin } from "@/lib/auth";
import { fetchBotInfo, fetchQuota, getWebhook, isDryRun } from "@/lib/line";
import { playerLabel, sql } from "@/lib/db";
import { maskSecret } from "@/lib/secrets";
import { getTeamProfile, listOfficers, ROLE_LABEL, VENUE_ADDRESS_MAX, VENUE_NAME_MAX } from "@/lib/officers";
import { getLineChannel, LOGIN_PATTERN, PASSWORD_MIN, TEAM_NAME_MAX } from "@/lib/teams";
import { defaultWebhookUrl, webhookUrlFor } from "@/lib/urls";
import {
  changePasswordAction,
  clearLineSettingsAction,
  renameTeamAction,
  saveLineSettingsAction,
  saveOfficersAction,
  saveVenueAction,
  sendTestMessage,
  syncWebhook,
} from "../actions";
import { FlashMessage, PageHead, type Flash } from "../shared";
import { ConfirmButton } from "../ui";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Flash> }) {
  const team = await requireAdmin();
  const flash = await searchParams;
  const channel = await getLineChannel(team.id);

  async function attempt<T>(fn: () => Promise<T>): Promise<{ value?: T; error?: string }> {
    if (!channel.token) return { error: "尚未設定 Channel Access Token" };
    try {
      return { value: await fn() };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  const expected = webhookUrlFor(channel);
  const [webhook, bot, quota, players, profile, officers, members, friends] = await Promise.all([
    attempt(() => getWebhook(channel)),
    attempt(() => fetchBotInfo(channel)),
    attempt(() => fetchQuota(channel)),
    sql<{ id: string; name: string; nickname: string }[]>`
      SELECT id, name, nickname FROM players
      WHERE team_id = ${team.id} AND line_user_id IS NOT NULL AND line_followed ORDER BY name, id`,
    getTeamProfile(team.id),
    listOfficers(team.id),
    sql<{ id: string; name: string; nickname: string; reachable: boolean }[]>`
      SELECT id, name, nickname, (line_user_id IS NOT NULL AND line_followed) AS reachable
      FROM players WHERE team_id = ${team.id} ORDER BY name, id`,
    sql<{ line_user_id: string; display_name: string }[]>`
      SELECT line_user_id, display_name FROM team_line_friends WHERE team_id = ${team.id} AND followed ORDER BY display_name`,
  ]);
  const memberOptions = members.map((m) => (
    <option key={m.id} value={m.id}>{playerLabel(m)}{m.reachable ? "" : "（未綁定 LINE，收不到通知）"}</option>
  ));
  const inSync = webhook.value?.endpoint === expected;
  const addFriend = bot.value ? `https://line.me/R/ti/p/${encodeURIComponent(bot.value.basicId)}` : null;
  const pct = quota.value?.limit ? Math.min(100, (quota.value.used / quota.value.limit) * 100) : 0;
  void LOGIN_PATTERN;

  return (
    <>
      <PageHead title="設定" subtitle="隊伍資料與 LINE Bot。每個隊伍使用自己的 LINE 官方帳號（Messaging API Channel）。" />
      <FlashMessage flash={flash} />
      {isDryRun() && <div className="alert warn">本機模擬模式（LINE_DRY_RUN=1）：不會呼叫 LINE，訊息會出現在「LINE 模擬器」。</div>}

      <div className="grid grid-2">
        <section className="card">
          <div className="card-head">
            <div>
              <h2>隊長與副隊長</h2>
              <p>新隊員申請、雙方排賽與戰績確認都會透過本隊 LINE 傳給隊長、副隊長。</p>
            </div>
          </div>
          <form action={saveOfficersAction}>
            <div className="card-body">
              <div className={`alert ${officers.some((o) => o.reachable) ? "info" : "warn"}`}>
                <span>
                  {officers.length === 0
                    ? "目前沒有隊長。請指定隊長，或填寫機器人擁有人，否則沒有人會收到通知。"
                    : `目前通知對象：${officers.map((o) => `${ROLE_LABEL[o.role]} ${o.label}${o.reachable ? "" : "（收不到通知）"}`).join("、")}`}
                </span>
              </div>
              <div className="fields">
                <label className="field">
                  <span>隊長</span>
                  <select name="captain_id" defaultValue={profile.captain_player_id ?? ""}>
                    <option value="">未指定（由機器人擁有人擔任）</option>
                    {memberOptions}
                  </select>
                </label>
                <label className="field">
                  <span>副隊長</span>
                  <select name="vice_id" defaultValue={profile.vice_captain_player_id ?? ""}>
                    <option value="">不指定</option>
                    {memberOptions}
                  </select>
                </label>
              </div>
              <label className="field">
                <span>機器人擁有人的 LINE User ID</span>
                <input type="text" name="owner_line_user_id" list="line-friends" defaultValue={profile.owner_line_user_id ?? ""} maxLength={33} placeholder="U 開頭，共 33 碼" autoComplete="off" />
                <small>沒有指定隊長時代理隊長；入隊申請也一律通知機器人擁有人，可以直接核准。LINE 不提供查詢，請到 LINE Developers → 本隊 Channel → Basic settings → Your user ID 複製，也可以從本隊好友選擇。本人需加入本隊官方帳號好友。</small>
              </label>
              <datalist id="line-friends">
                {friends.map((f) => <option key={f.line_user_id} value={f.line_user_id}>{f.display_name}</option>)}
              </datalist>
            </div>
            <div className="card-foot"><button type="submit" className="primary">儲存隊長設定</button></div>
          </form>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>主店</h2>
              <p>本隊擔任主隊時的比賽地點，會顯示在賽程、LINE 通知與當日賽事。</p>
            </div>
          </div>
          <form action={saveVenueAction}>
            <div className="card-body">
              <label className="field">
                <span>店名</span>
                <input type="text" name="venue_name" defaultValue={profile.venue_name} maxLength={VENUE_NAME_MAX} />
              </label>
              <label className="field">
                <span>地址</span>
                <input type="text" name="venue_address" defaultValue={profile.venue_address} maxLength={VENUE_ADDRESS_MAX} placeholder="例如：台北市信義區松高路 1 號" />
              </label>
            </div>
            <div className="card-foot"><button type="submit" className="primary">儲存主店</button></div>
          </form>
        </section>
      </div>

      <div className="grid grid-2">
        <section className="card">
          <div className="card-head">
            <div>
              <h2>隊伍資料</h2>
              <p>隊伍名稱會顯示在主控台標題、LINE Bot 訊息與參加名單。</p>
            </div>
          </div>
          <form action={renameTeamAction}>
            <div className="card-body stack">
              <div className="muted">登入帳號：<span className="mono">{team.login}</span>　隊伍 ID：<span className="mono">{team.id}</span></div>
              <label className="field">
                <span>隊伍名稱</span>
                <input type="text" name="name" defaultValue={team.name} required maxLength={TEAM_NAME_MAX} />
              </label>
            </div>
            <div className="card-foot"><button type="submit">儲存名稱</button></div>
          </form>
        </section>

        <section className="card">
          <div className="card-head"><h2>變更密碼</h2></div>
          <form action={changePasswordAction}>
            <div className="card-body stack">
              <label className="field"><span>目前的密碼</span><input type="password" name="current" required autoComplete="current-password" /></label>
              <label className="field"><span>新密碼（至少 {PASSWORD_MIN} 個字元）</span><input type="password" name="password" required minLength={PASSWORD_MIN} autoComplete="new-password" /></label>
              <label className="field"><span>再輸入一次新密碼</span><input type="password" name="confirm" required minLength={PASSWORD_MIN} autoComplete="new-password" /></label>
            </div>
            <div className="card-foot"><button type="submit">變更密碼</button></div>
          </form>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>LINE Channel</h2>
            <p>到 LINE Developers →（你的 Provider）→ Messaging API Channel 取得。金鑰加密存放在資料庫，畫面只顯示末四碼；欄位留空表示不變更。</p>
          </div>
          {channel.secret && channel.token ? <span className="badge yes">已設定</span> : <span className="badge pending">尚未設定</span>}
        </div>
        <form action={saveLineSettingsAction}>
          <div className="card-body stack">
            <label className="field">
              <span>Channel Secret（Basic settings）目前：<span className="mono">{maskSecret(channel.secret)}</span></span>
              <input type="password" name="secret" autoComplete="off" placeholder="輸入新的 Channel Secret" />
            </label>
            <label className="field">
              <span>Channel Access Token（Messaging API，long-lived）目前：<span className="mono">{maskSecret(channel.token)}</span></span>
              <input type="password" name="token" autoComplete="off" placeholder="輸入新的 Channel Access Token" />
            </label>
            <label className="field">
              <span>Webhook 網址（留空使用預設：<span className="mono break">{defaultWebhookUrl(team.id)}</span>）</span>
              <input type="url" name="webhook_url" defaultValue={channel.webhookUrl ?? ""} placeholder={defaultWebhookUrl(team.id)} />
            </label>
          </div>
          <div className="card-foot row">
            <button type="submit" className="primary">儲存 LINE 設定</button>
            {(channel.secret || channel.token) && (
              <ConfirmButton formAction={clearLineSettingsAction} message="確定要清除 Channel Secret 與 Access Token 嗎？清除後 Bot 會停止運作。">
                清除金鑰
              </ConfirmButton>
            )}
          </div>
        </form>
      </section>

      <div className="grid grid-2">
        <section className="card">
          <div className="card-head"><h2>官方帳號</h2></div>
          <div className="card-body">
            {bot.value ? (
              <div className="stack">
                <div className="title" style={{ fontSize: "1.1rem" }}>{bot.value.displayName}</div>
                <div className="muted">ID：{bot.value.basicId}</div>
                <div className="muted">把加好友連結分享給隊友，加入後 Bot 會引導註冊：</div>
                <a className="break" href={addFriend!} target="_blank" rel="noreferrer">{addFriend}</a>
              </div>
            ) : (
              <div className="muted">{bot.error}</div>
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>本月訊息用量</h2>
              <p>主動推播（比賽通知、提醒、審核結果）會計入額度；回覆按鈕與指令不計。</p>
            </div>
          </div>
          <div className="card-body">
            {quota.value ? (
              <>
                <div className="stat" style={{ border: 0, boxShadow: "none", padding: 0 }}>
                  <span className="value">
                    {quota.value.used}
                    <span className="faint" style={{ fontSize: "1rem" }}> / {quota.value.limit ?? "無上限"}</span>
                  </span>
                </div>
                {quota.value.limit !== null && (
                  <div className="progress" style={{ marginTop: 8 }}>
                    <i className="p-yes" style={{ width: `${pct}%`, background: pct > 85 ? "var(--danger)" : undefined }} />
                  </div>
                )}
              </>
            ) : (
              <div className="muted">{quota.error}</div>
            )}
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Webhook</h2>
            <p>把這個隊伍的 LINE Channel 指向本站。按下方按鈕會用上面的 Token 直接設定到 LINE。</p>
          </div>
          {webhook.value && (
            <div className="row">
              <span className={`badge ${inSync ? "yes" : "error"}`}>{inSync ? "網址一致" : "網址不一致"}</span>
              {!webhook.value.active && <span className="badge error">LINE 端未啟用</span>}
            </div>
          )}
        </div>
        <div className="card-body stack">
          <div><span className="muted">應為：</span><span className="mono break">{expected}</span></div>
          <div><span className="muted">目前：</span><span className="mono break">{webhook.value?.endpoint || webhook.error || "（未設定）"}</span></div>
        </div>
        <div className="card-foot">
          <form action={syncWebhook}><button type="submit">立即更新 Webhook</button></form>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>Bot 頭像</h2>
            <p>LINE 不開放用 API 更換頭像。請下載圖片，到 LINE Official Account Manager →「帳號設定」→「基本資料」上傳。</p>
          </div>
        </div>
        <div className="card-body row">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/line-icon" alt="LINE Bot 頭像" width={120} height={120} style={{ borderRadius: "50%" }} />
          <a className="button" href="/brand/line-icon" download="osracing-line-icon.png">下載頭像（640×640 PNG）</a>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>測試訊息</h2>
            <p>推播一則測試訊息給指定成員，確認他能收到通知。</p>
          </div>
        </div>
        <div className="card-foot">
          {players.length === 0 ? (
            <span className="muted">還沒有已註冊 LINE 的成員。</span>
          ) : (
            <form action={sendTestMessage} className="row nowrap grow">
              <select name="player_id" required defaultValue="" style={{ maxWidth: 320 }}>
                <option value="" disabled>選擇成員</option>
                {players.map((p) => <option key={p.id} value={p.id}>{playerLabel(p)}</option>)}
              </select>
              <ConfirmButton className="line" message="確定要傳送測試訊息嗎？（計入訊息額度）">傳送測試訊息</ConfirmButton>
            </form>
          )}
        </div>
      </section>
    </>
  );
}
