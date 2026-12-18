# 🎯 飛鏢聯賽排賽系統

多隊伍共用的飛鏢聯賽管理系統：隊伍管理成員、參加聯賽、安排出賽；系統管理員建立聯賽並開賽，自動產生固定賽程；比賽當天兩隊隊長在同一個網頁登記勝敗與 Award、互相確認戰績。玩家的註冊、回覆參加與各種通知都透過 LINE 官方帳號進行。

- 正式網站：https://alndarts.vercel.app
- **操作手冊**：[docs/操作手冊.md](docs/操作手冊.md)（附實際畫面截圖，給隊伍管理員、隊長與系統管理員使用）

## 功能

| 角色 | 在哪裡操作 | 做什麼 |
| --- | --- | --- |
| 玩家（隊員） | LINE：先「飛鏢聯賽管理員」，入隊後「主隊官方帳號」 | 註冊、選主隊、申請加入聯賽、回覆比賽參加與否 |
| 隊伍管理員 | 網頁主控台（各隊自己的帳號） | 管理成員、設定隊長與主店、參加聯賽、設定登記時間、排出賽 |
| 隊長／副隊長 | 本隊官方帳號、當日賽事網頁 | 審核入隊申請、收雙方排賽、登記勝敗與 Award、確認戰績 |
| 系統管理員 | 系統管理頁 `/system` | 管理隊伍、建立聯賽與開賽、比賽項目、讓分設定、賽事紀錄 |

主要流程：

1. **入隊**：玩家在共用的「飛鏢聯賽管理員」官方帳號註冊並選主隊 → 主隊隊長在 LINE 或主控台核准 → 玩家加入主隊官方帳號好友後自動綁定。
2. **聯賽**：系統管理員建立聯賽（比賽日、開賽時間、比賽項目）→ 各隊加入 → 按「開賽」時依單循環或雙循環一次產生全部賽程，並通知各隊隊長。
3. **比賽日**：在各隊設定的登記時間，透過本隊 LINE 通知成員回覆參加；隊伍排定每一局的上場人員並送出，兩隊都送出後才互相公開。
4. **讓分**：依選手等級換算標準 PPD／MPR，自動計算每一局的起始分數或起始 Mark。比賽項目可設為「團體賽」（以隊伍合計計算）。
5. **戰績**：當日賽事頁由一位隊長登記勝敗，雙方各自登記 Award，送出後雙方確認，列入歷史賽事。

## 技術

- [Next.js](https://nextjs.org/) 16（App Router、Server Actions）、React 19、TypeScript
- PostgreSQL（正式環境使用 Neon），用 [`postgres`](https://github.com/porsager/postgres) 直接寫 SQL
- Vercel 部署、Vercel Queues 排程（每日通知、截止封存、等級查詢）
- LINE Messaging API（每隊一個官方帳號，另有一個系統共用帳號）
- 測試：Vitest，整合測試以 PGlite（記憶體 Postgres）執行

## 專案結構

```
db/schema.sql           資料庫結構（可重複執行，建置時自動套用）
scripts/                migrate、本機開發用的記憶體資料庫與範例資料
src/app/admin/          隊伍主控台
src/app/system/         系統管理頁
src/app/match/[sid]/    當日賽事頁（兩隊共用）
src/app/api/            LINE Webhook、排程、Bot API
src/lib/                商業邏輯
  schedule.ts             賽程產生（單循環、雙循環）
  league-lifecycle.ts     開賽、完賽
  match-day.ts            排賽、戰績、確認
  handicap/               讓分計算
  ratings/                隊員等級自動查詢
  bot/                    LINE 訊息與 Webhook 處理
  secrets.ts              LINE 金鑰加解密
docs/操作手冊.md         操作手冊（docs/manual/ 為截圖）
```

## 本機開發

需要 Node.js 24。

```bash
npm install
npm run dev:local   # 記憶體資料庫 + 範例資料 + LINE 模擬模式，不需要任何金鑰
npm test            # 單元測試與整合測試
npm run typecheck
```

`dev:local` 啟動後：

| 網址 | 說明 |
| --- | --- |
| http://localhost:3000 | 隊伍主控台（範例帳號 `osracing` / `osracing`、`taichung` / `taichung123`） |
| http://localhost:3000/admin_login | 系統管理頁（範例帳號 `admin` / `system123`） |
| http://localhost:3000/dev/bot | LINE 模擬器：切換測試帳號、加好友、執行每日通知、讓場次立即截止 |

以上帳號只存在本機的記憶體資料庫，與正式環境無關。

## 部署

1. 建立 Postgres 資料庫，在 Vercel 專案設定環境變數（見下表與 [`.env.example`](.env.example)）。
2. 部署。`npm run build` 會先執行 `scripts/migrate.mjs` 套用 `db/schema.sql`。
3. 以系統管理員登入 `/admin_login`，在「官方帳號設定」填入系統共用 LINE 官方帳號的金鑰。
4. 各隊在主控台「設定」填入自己官方帳號的 Channel Secret 與 Access Token，按「立即更新 Webhook」。

### 環境變數

| 名稱 | 必填 | 說明 |
| --- | --- | --- |
| `DATABASE_URL` | 是 | Postgres 連線字串 |
| `CRON_SECRET` | 是 | 排程端點 `/api/clock/run` 的驗證字串 |
| `SECRETS_KEY` | 建議 | 加密資料庫中 LINE 金鑰用的金鑰材料，未設定時改用 `CRON_SECRET`。**設定後不可更換**，否則已儲存的 LINE 金鑰無法解密 |
| `SYSTEM_ADMIN_LOGIN` | 否 | 系統管理頁帳號，預設 `admin` |
| `SYSTEM_ADMIN_PASSWORD` | 否 | 系統管理頁密碼；未設定時系統管理頁關閉 |
| `BOT_API_SECRET` | 否 | `/api/bot/*` 的 API 金鑰；未設定時這組 API 關閉 |
| `APP_URL` | 否 | 覆寫網站網域，預設為 Vercel 正式網域 |
| `PDARTS_SUPABASE_URL`、`PDARTS_SUPABASE_KEY` | 否 | 隊員等級查詢的補充來源 |
| `PLAYER_RATINGS` | 否 | `off` 時關閉隊員等級自動查詢 |
| `LINE_DRY_RUN` | 僅本機 | `1` 時不呼叫 LINE、改用模擬器。**正式環境不可設定** |

## LINE 金鑰與資安

- **LINE 的 Channel Secret 與 Access Token 不放在程式碼或環境變數**，由各隊在網頁上輸入，以 AES-256-GCM 加密後存在資料庫，畫面只顯示遮蔽後的內容。
- `.env*`（`.env.example` 除外）都在 `.gitignore` 中，請不要把真正的金鑰、資料庫連線字串或密碼提交到版本庫。
- 當日賽事連結帶有該隊專屬的簽章，等同隊長權限，不要轉傳。
- 發現資安問題請私下聯絡維護者，不要開公開 issue。

## 授權

目前未附開源授權條款，著作權歸作者所有；如需使用或修改請先聯絡作者。
