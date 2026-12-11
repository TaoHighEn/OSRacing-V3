import { FlashMessage, PageHead, type Flash } from "@/app/admin/shared";
import { ConfirmButton } from "@/app/admin/ui";
import { formatInstant } from "@/lib/dates";
import { fetchBotInfo, getWebhook, isDryRun, type LineChannel } from "@/lib/line";
import { maskSecret } from "@/lib/secrets";
import {
  addFriendUrl,
  getAdminBindCode,
  getBasicId,
  getSystemChannel,
  listSystemAdmins,
  requireSystemAdmin,
  type SystemChannelKind,
} from "@/lib/system";
import { MENUS, systemRichMenuStatus } from "@/lib/richmenu";
import { webhookUrlFor } from "@/lib/urls";
import {
  applySystemRichMenuAction,
  clearSystemChannelAction,
  removeSystemAdmin,
  rotateAdminCodeAction,
  saveSystemChannelAction,
  syncSystemWebhook,
  testSystemWebhook,
} from "../../actions";

export const dynamic = "force-dynamic";

const INFO: Record<SystemChannelKind, { title: string; desc: string }> = {
  register: {
    title: "系統官方帳號",
    desc: "玩家加這個官方帳號註冊、從隊伍清單選擇主隊（只用回覆，不花訊息額度）；系統管理員也加這個帳號收新入隊申請的通知（推播，計入這個帳號的額度）。入隊後的聯賽與比賽通知都由各隊自己的官方帳號發送，各隊在自己主控台的「設定」頁填入自己的 Channel Secret 與 Access Token。設定後，各隊官方帳號不再接受新玩家直接註冊。",
  },
};

async function ChannelCard({ kind }: { kind: SystemChannelKind }) {
  const channel: LineChannel = await getSystemChannel(kind);
  const expected = webhookUrlFor(channel);
  const [webhook, bot, basicId] = await Promise.all([
    channel.token && !isDryRun() ? getWebhook(channel).catch((e: Error) => ({ error: e.message })) : null,
    channel.token && !isDryRun() ? fetchBotInfo(channel).catch(() => null) : null,
    getBasicId(kind),
  ]);
  const endpoint = webhook && "endpoint" in webhook ? webhook.endpoint : null;
  const active = webhook && "active" in webhook ? webhook.active : null;
  const id = bot?.basicId ?? basicId;

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>{INFO[kind].title}</h2>
          <p>{INFO[kind].desc}</p>
        </div>
        {channel.secret && channel.token ? <span className="badge yes">已設定</span> : <span className="badge pending">尚未設定</span>}
      </div>
      <form action={saveSystemChannelAction.bind(null, kind)}>
        <div className="card-body stack">
          {id && (
            <div className="muted">
              {bot?.displayName ?? "官方帳號"}（{id}）加好友連結：<a className="break" href={addFriendUrl(id)} target="_blank" rel="noreferrer">{addFriendUrl(id)}</a>
            </div>
          )}
          <label className="field">
            <span>Channel Secret 目前：<span className="mono">{maskSecret(channel.secret)}</span></span>
            <input type="password" name="secret" autoComplete="off" placeholder="輸入新的 Channel Secret" />
          </label>
          <label className="field">
            <span>Channel Access Token（long-lived）目前：<span className="mono">{maskSecret(channel.token)}</span></span>
            <input type="password" name="token" autoComplete="off" placeholder="輸入新的 Channel Access Token" />
          </label>
          <label className="field">
            <span>Webhook 網址（留空使用預設）</span>
            <input type="url" name="webhook_url" defaultValue={channel.webhookUrl ?? ""} placeholder={expected} />
          </label>
          <div>
            <span className="muted">應為：</span><span className="mono break">{expected}</span>
            {endpoint !== null && (
              <span className={`badge ${endpoint === expected ? "yes" : "error"}`} style={{ marginLeft: 8 }}>
                {endpoint === expected ? "LINE 端一致" : `LINE 端目前：${endpoint || "未設定"}`}
              </span>
            )}
            {active === false && <span className="badge error" style={{ marginLeft: 8 }}>LINE 端未啟用 Webhook</span>}
          </div>
          {active === false && (
            <div className="alert error">
              LINE 目前不會把訊息送到本站，所以只會收到 LINE 的自動回應。請到 LINE Official Account Manager →「設定」→「回應設定」：
              開啟「Webhook」，關閉「自動回應訊息」（加入好友的歡迎訊息也建議關閉，由本系統回覆）。
            </div>
          )}
        </div>
        <div className="card-foot row">
          <button type="submit" className="primary">儲存</button>
          {channel.token && <button type="submit" formAction={syncSystemWebhook.bind(null, kind)}>立即更新 Webhook</button>}
          {channel.token && <button type="submit" formAction={testSystemWebhook.bind(null, kind)}>測試 Webhook</button>}
          {(channel.secret || channel.token) && (
            <ConfirmButton formAction={clearSystemChannelAction.bind(null, kind)} message={`確定要清除${INFO[kind].title}的金鑰嗎？`}>清除金鑰</ConfirmButton>
          )}
        </div>
      </form>
    </section>
  );
}

export default async function SystemSettingsPage({ searchParams }: { searchParams: Promise<Flash> }) {
  await requireSystemAdmin();
  const flash = await searchParams;
  const [code, admins] = await Promise.all([getAdminBindCode(), listSystemAdmins()]);

  return (
    <>
      <PageHead title="官方帳號設定" subtitle="整個系統共用一個 LINE 官方帳號，負責玩家註冊與系統管理員通知。各隊的官方帳號由各隊在自己的主控台設定，訊息用量由各隊負擔。" />
      <FlashMessage flash={flash} />
      {isDryRun() && <div className="alert warn">本機模擬模式：不會呼叫 LINE。Secret 隨便填 32 個英數字即可啟用。</div>}
      <ChannelCard kind="register" />
      <SystemMenuCard />

      <section className="card">
        <div className="card-head">
          <div>
            <h2>系統管理員（LINE 通知）</h2>
            <p>用你的 LINE 在上面的系統官方帳號傳送下面這句話，就會登記為系統管理員、收到新入隊申請的通知；之後可輸入「待確認申請」「隊伍狀況」查詢。</p>
          </div>
        </div>
        <div className="card-body stack">
          <div className="mono" style={{ fontSize: "1.3rem", fontWeight: 800 }}>綁定 {code}</div>
          {admins.length === 0 ? (
            <div className="muted">還沒有人登記。</div>
          ) : (
            <ul className="list compact">
              {admins.map((a) => (
                <li key={a.line_user_id} className="row between">
                  <span>
                    <b>{a.line_display_name || "（未取得 LINE 名稱）"}</b>{" "}
                    {!a.line_followed && <span className="badge error">已封鎖</span>}
                    <span className="faint"> 登記於 {formatInstant(a.created_at)}</span>
                  </span>
                  <form action={removeSystemAdmin.bind(null, a.line_user_id)}>
                    <ConfirmButton className="sm ghost" message="確定移除這位管理員？">移除</ConfirmButton>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="card-foot">
          <form action={rotateAdminCodeAction}>
            <ConfirmButton message="確定要換一個新的綁定碼嗎？舊的會失效。">換新綁定碼</ConfirmButton>
          </form>
        </div>
      </section>
    </>
  );
}

async function SystemMenuCard() {
  const [menu, channel] = await Promise.all([systemRichMenuStatus(), getSystemChannel("register")]);
  const preview = { width: "100%", borderRadius: 12, display: "block", background: "#0d1410", aspectRatio: "2500 / 843" } as const;
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>圖文選單（常駐按鈕）</h2>
          <p>
            玩家看到：{MENUS.player.map((i) => i.label).join("、")}。已綁定的系統管理員看到：{MENUS.admin.map((i) => i.label).join("、")}。
            儲存 Token、或收到這個官方帳號的訊息時會自動套用（換了官方帳號或選單改版也會自動換新）。
          </p>
        </div>
        {menu.current ? <span className="badge yes">已套用最新版</span> : menu.error ? <span className="badge error">套用失敗</span> : <span className="badge pending">等待自動套用</span>}
      </div>
      <div className="card-body stack">
        {menu.error && <div className="alert error">上次套用失敗：{menu.error}</div>}
        <div className="faint">玩家選單</div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/richmenu?kind=player" alt="玩家選單預覽" style={preview} />
        <div className="faint">系統管理員選單</div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/richmenu?kind=admin" alt="系統管理員選單預覽" style={preview} />
      </div>
      <div className="card-foot">
        {channel.token ? (
          <form action={applySystemRichMenuAction}>
            <ConfirmButton className="primary" message="確定要重新套用系統官方帳號的圖文選單嗎？">
              {menu.current ? "重新套用圖文選單" : "立即套用圖文選單"}
            </ConfirmButton>
          </form>
        ) : (
          <span className="muted">請先設定系統官方帳號的 Channel Access Token。</span>
        )}
      </div>
    </section>
  );
}
