# 飛鏢聯賽排賽系統（多隊伍）

> **版本：V3（多隊伍＋主隊）**。Vercel 專案 `osracing_v3`（https://osracingv3.vercel.app），資料庫 Neon `neondb`。
> 單隊伍版 V2 在 `D:\ProjectFolder\OSRacing_V2`，Vercel 專案 `osracing_v2`（https://osracingv2.vercel.app），資料庫 Neon `osracing_v2`。
> OSRacing 的 LINE 官方帳號目前接在 V2；V3 的 OSRacing 隊尚未設定 LINE 金鑰。

## 多隊伍

- 每個隊伍有自己的登入帳號、密碼與 LINE 官方帳號（Messaging API Channel）。登入頁可以「註冊新隊伍」。
- 主控台標題、LINE Bot 訊息、參加名單頁都顯示隊伍名稱。
- 隊伍之間的聯賽、場次、出賽名單、加入申請完全隔離；所有後台頁面與操作都以登入的隊伍限定。
- LINE Bot 的「成員介紹」可以切到其他隊伍，只顯示成員資料（姓名、綽號、備註、所屬聯賽、出賽次數），不顯示任何場次清單。
- 各隊的 Channel Secret、Access Token、Webhook 網址存在資料庫（AES-256-GCM 加密），在主控台「設定」頁維護。Webhook 預設為 `https://<網域>/api/line/webhook/<隊伍 ID>`。
- 環境變數只有一份（見 `.env.example`）。LINE 金鑰的加密金鑰取自 `SECRETS_KEY`，未設定時用 `CRON_SECRET`；兩者都不要更換，否則各隊要重新輸入 LINE 金鑰。
- 升級：既有資料歸到第一個隊伍（帳號 `osracing`），首次登入沿用 `ADMIN_PASSWORD`；原本的 LINE 金鑰第一次被讀取時自動搬進資料庫；舊網址 `/api/line/webhook` 仍導向第一個隊伍。

## 主隊（入隊申請）

- 系統共用**一個** LINE 官方帳號「飛鏢聯賽管理員」（Webhook `/api/line/webhook/register`），在系統管理頁 `/system` →「官方帳號設定」維護：
  - 玩家在這裡註冊姓名與綽號，從隊伍清單選一隊送出入隊申請（只用回覆，不花訊息額度）。
  - 系統管理員用自己的 LINE 傳「綁定 <管理員綁定碼>」登記後，每筆新的入隊申請都會收到推播；可輸入「待確認申請」「隊伍狀況」查詢。
- 各隊的 LINE 官方帳號由各隊在自己主控台的「設定」頁填入 Channel Secret 與 Access Token，入隊後的聯賽與比賽通知都由各隊自己的官方帳號發送。
- **註冊只在飛鏢聯賽管理員進行**，各隊官方帳號不能註冊，也沒有綁定碼。
- 流程：在飛鏢聯賽管理員註冊 → 選主隊（只能選一隊，等待確認期間可撤回）→ 主隊在主控台「入隊申請」核准或婉拒 → 核准時飛鏢聯賽管理員推播主隊官方帳號的加好友按鈕（一則推播，計入系統官方帳號的額度）→ 玩家加入主隊官方帳號好友，系統自動綁定。之後聯賽申請與比賽通知都由主隊官方帳號發送，訊息用量由各隊負擔。
- **自動綁定**：不同 Provider 的官方帳號拿到的 LINE userId 不同，所以依序比對：(1) 同一個 userId（主隊與系統官方帳號在同一個 Provider 下）；(2) 主隊官方帳號取得的 LINE 名稱與註冊時的 LINE 名稱相同，且在「已核准、尚未綁定」的人與「尚未綁定的好友」中都唯一。核准前就已是好友的人，核准當下就綁定。
- **後台綁定**：比對不到（改過 LINE 名稱、同名）時，隊伍管理員在「入隊申請」或成員頁，從本隊官方帳號「尚未綁定的好友」中選擇；綁錯可以在成員頁解除綁定再重綁。後台建立、沒有 LINE 的成員也可以用同樣方式綁定。好友名單記在 `team_line_friends`。
- 每個人同時只能有一筆待確認或已核准的申請（資料庫唯一索引）。加入後要被主隊「移出隊伍」（成員頁）或刪除，才能申請其他隊伍。移出會退出所有聯賽、與 LINE 脫鉤，出賽紀錄保留。
- 還不是本隊已綁定成員的人加隊伍官方帳號或傳訊息時，Bot 會引導到飛鏢聯賽管理員。姓名、綽號也在飛鏢聯賽管理員修改，隊上的資料一起更新。
- 系統管理頁可以看到所有隊伍、各隊成員、所有玩家與入隊申請。登入頁是 `/admin_login`（不在任何頁面上連結），帳號密碼來自環境變數 `SYSTEM_ADMIN_LOGIN`（預設 `admin`）與 `SYSTEM_ADMIN_PASSWORD`。

## 共用聯賽與出賽安排

- **聯賽由各隊共用，只提供聯賽資訊**：名稱、每週比賽日、開賽時間、說明、比賽項目（名稱＋上場人數）。任何隊伍管理員都可以建立、修改；刪除聯賽或比賽項目只限建立的隊伍與系統管理員（/system/leagues）。
- **各隊自己的設定**：參加哪些聯賽、登記開始時間（比賽當天幾點透過本隊 LINE 通知成員回覆）、登記截止時間、輪空日、啟用與否、聯賽成員。
- **出賽安排**：每個比賽日，各隊從回覆「參加」的成員中為每個項目排定上場人員（別隊看不到），再按「傳送出賽安排」透過本隊 LINE Bot 傳給有排到的隊友，每人一則，計入本隊的訊息額度。可以改完重傳。
- 資料表：`leagues`、`league_items`、`event_lineups`；`races` 是「某隊參加某聯賽」，聯賽資訊由觸發器同步；輪空日仍存在各隊的 `race_bye_dates`。

## 名單以成員 ID 關聯

參加回覆、聯賽成員、截止快照都以 player id 記錄，畫面一律讀成員目前的姓名與綽號；改名不會影響任何回覆或名單。升級時會把舊版的文字快照轉成 player id。

成員在「飛鏢聯賽管理員」註冊、選主隊，加入主隊官方帳號後申請加入聯賽，比賽當天收到通知並一鍵回覆是否參加。管理員在主控台審核申請、查看名單。

技術：Next.js、Postgres（Neon）、Vercel Queues、LINE Messaging API。

## 成員的使用流程（LINE Bot）

1. 在飛鏢聯賽管理員註冊**姓名**與**綽號**並選擇主隊 → 主隊核准後，加入主隊官方帳號好友（自動綁定）。
2. 輸入「聯賽」或點選單 → 看到所有啟用中的聯賽，按「申請加入」。
3. 管理員在主控台核准 → 成員收到「已核准加入」通知。
4. 比賽當天 10:00 收到比賽通知：**參加／不參加** 按鈕，以及「查看目前參加名單」（唯讀網頁）。截止前可以隨時更改。
5. 截止後再按按鈕，Bot 會回覆「⏰ 已過期・當天賽事加入失敗」。直接呼叫 API 也是一樣的結果（HTTP 410）。

Bot 指令：`場次`（待回覆的比賽）、`聯賽`、`成員`、`我的資料`、`說明`（`註冊`／`修改資料` 會引導到飛鏢聯賽管理員）。只處理一對一聊天，群組訊息一律忽略。

**圖文選單**：聊天室下方常駐四個按鈕（本週場次、聯賽、成員介紹、我的資料），由系統管理員在系統管理頁的隊伍頁面按「套用圖文選單」（各隊主控台不提供）。會套用到該隊官方帳號的所有好友。

**成員介紹**：已綁定的成員可以看到所有成員的姓名、綽號、備註、所屬聯賽與出賽紀錄（已截止且回覆參加的場次）。LINE ID 與 LINE 名稱不會出現在 Bot 訊息中。後台「成員」的備註欄會公開給成員看。

**Bot 頭像**：LINE API 不能更換頭像。主控台「LINE 設定」可下載 640×640 的飛鏢靶頭像，再到 LINE Official Account Manager 上傳。

> LINE 已送出的訊息無法修改，所以「按鈕已過期」是在按下時回覆過期訊息，而不是讓舊訊息的按鈕消失。

## 主控台

網站首頁 `/` 就是隊伍登入頁（舊網址 `/login` 會轉回首頁）。

| 頁面 | 用途 |
| --- | --- |
| 總覽 | 登記中場次（可代成員登記、提醒未回覆者）、待審核申請、下次自動通知 |
| 聯賽 | 建立／編輯聯賽、輪空日、直接設定成員、立即通知 |
| 成員 | LINE 綁定狀態、所屬聯賽；手動綁定／解除綁定本隊官方帳號的好友 |
| 加入申請 | 核准／婉拒，結果會用 LINE 通知申請人 |
| 場次紀錄 | 截止後封存的名單 |
| LINE 設定 | 官方帳號加好友連結、本月訊息用量、Webhook、測試訊息 |

## 訊息額度

主動推播會計入 LINE 官方帳號的每月額度，**每位收件者計一則**：比賽通知、提醒未回覆、審核結果、測試訊息。回覆按鈕與指令使用 reply，不計額度。截止時不再推播名單（名單連結已附在通知中）。用量可在「LINE 設定」查看。

## 環境變數

| 名稱 | 必填 | 說明 |
| --- | --- | --- |
| `DATABASE_URL` | 是 | Postgres 連線字串 |
| `ADMIN_PASSWORD` | 是 | 主控台密碼 |
| `SYSTEM_ADMIN_LOGIN` | 否 | 系統管理頁 `/system` 的帳號，預設 `admin` |
| `SYSTEM_ADMIN_PASSWORD` | 否 | 系統管理頁的密碼；未設定時系統管理頁關閉 |
| `CRON_SECRET` | 是 | `/api/clock/run` 驗證用的隨機字串 |
| `LINE_CHANNEL_ACCESS_TOKEN` | 是 | Channel access token |
| `LINE_CHANNEL_SECRET` | 是 | Channel secret（驗證 Webhook 簽章） |
| `BOT_API_SECRET` | 否 | `/api/bot/*` 的 API 金鑰；未設定時這組 API 關閉 |
| `LINE_WEBHOOK_AUTO_SYNC` | 否 | `1` 時每次正式部署自動把 LINE Webhook 指向本站。與其他站共用同一個 LINE Channel 時不要開 |
| `LINE_WEBHOOK_URL` | 否 | 覆寫 Webhook 網址，預設 `https://<正式網域>/api/line/webhook` |
| `APP_URL` | 否 | 覆寫名單連結的網域，預設為 Vercel 正式網域 |
| `LINE_DRY_RUN` | 僅本機 | `1` 時不呼叫 LINE，改用 `/dev/bot` 模擬器。**正式環境不可設定** |

## LINE 設定

1. 在 [LINE Developers Console](https://developers.line.biz/console/) 建立 Messaging API Channel。
2. 在 LINE Official Account Manager 關閉「自動回應訊息」、開啟「Webhook」，讓 Bot 自己回覆。
3. 設定上面的環境變數並部署，再到主控台「LINE 設定」按「立即更新 Webhook」（或設定 `LINE_WEBHOOK_AUTO_SYNC=1` 讓每次部署自動更新）。
4. 到主控台「LINE 設定」複製加好友連結，分享給隊友。

## Bot API

全部需要 `Authorization: Bearer <BOT_API_SECRET>`。

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| GET | `/api/bot/races?lineUserId=U…` | 啟用中的聯賽；帶 lineUserId 時附上 `membership`（member／pending／rejected／none） |
| POST | `/api/bot/races/{id}/join` | `{ "lineUserId" }` 申請加入 |
| GET | `/api/bot/me?lineUserId=U…` | 成員資料與待回覆的場次 |
| POST | `/api/bot/events/{id}/rsvp` | `{ "lineUserId", "status": "yes" \| "no" }`。截止後回 **410** `{ "error": "expired", "message": "已過期：…當天賽事加入失敗。" }` |

## 排程

比賽通知在比賽當天、各隊自訂的登記開始時間（預設 10:00）發送，透過 Vercel Queues 喚醒（`/api/queues/daily-notify` → 正式網域的 `/api/clock/run`）。時鐘在下一個有隊伍要發通知的時間醒來，另外每天 10:00 至少醒一次。同一場只會自動通知一次；沒有已註冊 LINE 成員的聯賽、輪空日都會略過。各隊的登記截止時間必須晚於自己的登記開始時間。

截止時（`/api/queues/close-event`）把名單封存成快照，之後不再變動。佇列沒觸發時，開啟主控台、名單頁或成員按下按鈕都會補封存。

## 從 v1 升級

- 資料表變更都是新增欄位／資料表（`db/schema.sql` 的 v2 區段），可重複執行，舊資料保留。
- 舊的報名連結 `/signup/…` 會顯示「報名已改用 LINE Bot」。
- 後台建立的舊成員沒有 LINE 帳號，收不到通知。請本人加入本隊官方帳號好友後，在成員頁從「尚未綁定的好友」選擇並綁定，保留聯賽與出賽紀錄。
- 不再使用 LINE 群組；`line_groups` 資料表保留但不再寫入。

## 本機開發

```bash
npm install
npm run dev:local   # 記憶體資料庫 + 範例資料 + LINE 模擬模式，不會碰正式資料庫
npm test
```

`dev:local` 啟動後：主控台 http://localhost:3000/admin（密碼 `osracing`），系統管理 http://localhost:3000/admin_login（`admin` / `system123`），LINE 模擬器 http://localhost:3000/dev/bot（可切換隊伍官方帳號與系統官方帳號）。模擬器可以切換測試帳號、加好友、執行每日通知、讓場次立即截止。
