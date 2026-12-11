-- 可重複執行：每次部署都會跑一次。
CREATE TABLE IF NOT EXISTS races (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL,
  weekdays    SMALLINT[] NOT NULL,            -- 0=週日 ... 6=週六
  start_time  TEXT NOT NULL CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  note        TEXT NOT NULL DEFAULT '',
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS players (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  note        TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 選手與賽事為多對多：一位選手可綁定零到多場賽事。
CREATE TABLE IF NOT EXISTS race_players (
  race_id    BIGINT NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  player_id  BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (race_id, player_id)
);
CREATE INDEX IF NOT EXISTS race_players_player_idx ON race_players (player_id);

-- 賽事的單次舉辦（某日期），報名連結以此為單位。
CREATE TABLE IF NOT EXISTS race_events (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  race_id       BIGINT NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  event_date    DATE NOT NULL,
  signup_token  TEXT NOT NULL UNIQUE,
  notified_at   TIMESTAMPTZ,
  notify_error  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (race_id, event_date)
);

CREATE TABLE IF NOT EXISTS entries (
  event_id    BIGINT NOT NULL REFERENCES race_events(id) ON DELETE CASCADE,
  player_id   BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  status      TEXT NOT NULL CHECK (status IN ('yes', 'no')),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, player_id)
);
CREATE INDEX IF NOT EXISTS entries_player_idx ON entries (player_id);

-- Bot 所在的 LINE 群組（由 Webhook 收集，後台選定發送對象）。
CREATE TABLE IF NOT EXISTS line_groups (
  group_id      TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- 每次重新發送都會換新連結，舊連結留在這裡，導向目前的連結。
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS previous_signup_tokens TEXT[] NOT NULL DEFAULT '{}';

-- 輪空日：賽事在這些日期不舉辦，也不發送登記訊息。
CREATE TABLE IF NOT EXISTS race_bye_dates (
  race_id   BIGINT NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  bye_date  DATE NOT NULL,
  PRIMARY KEY (race_id, bye_date)
);

-- 登記截止與封存 ------------------------------------------------------------

-- 比賽當天的截止時間 HH:MM；NULL 表示開賽前 30 分鐘。
ALTER TABLE races ADD COLUMN IF NOT EXISTS signup_deadline TEXT
  CHECK (signup_deadline ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- 時間記在場次上：改賽事設定只影響未截止的場次，已封存的不會變。
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS start_time TEXT;
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ;
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS roster_token TEXT;
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS roster JSONB;  -- 截止當下的名單快照
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS roster_notified_at TIMESTAMPTZ;
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS roster_notify_error TEXT;

UPDATE race_events e SET start_time = r.start_time
FROM races r WHERE e.race_id = r.id AND e.start_time IS NULL;

UPDATE race_events
SET deadline_at = ((event_date::text || ' ' || start_time)::timestamp AT TIME ZONE 'Asia/Taipei') - interval '30 minutes'
WHERE deadline_at IS NULL;

UPDATE race_events SET roster_token = replace(gen_random_uuid()::text, '-', '')
WHERE roster_token IS NULL;

ALTER TABLE race_events ALTER COLUMN start_time SET NOT NULL;
ALTER TABLE race_events ALTER COLUMN deadline_at SET NOT NULL;
ALTER TABLE race_events ALTER COLUMN roster_token SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS race_events_roster_token_idx ON race_events (roster_token);
CREATE INDEX IF NOT EXISTS race_events_open_idx ON race_events (deadline_at) WHERE closed_at IS NULL;

-- 刪除賽事時保留已封存的場次，所以 race_id 改為可為 NULL。
ALTER TABLE race_events ALTER COLUMN race_id DROP NOT NULL;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'race_events_race_id_fkey' AND confdeltype <> 'n'
  ) THEN
    ALTER TABLE race_events DROP CONSTRAINT race_events_race_id_fkey;
    ALTER TABLE race_events ADD CONSTRAINT race_events_race_id_fkey
      FOREIGN KEY (race_id) REFERENCES races(id) ON DELETE SET NULL;
  END IF;
END $$;

-- v2：LINE Bot 個人介面 ------------------------------------------------------

-- 成員透過 LINE Bot 自行註冊姓名與綽號。後台手動新增、尚未綁定 LINE 的舊資料 line_user_id 為 NULL。
ALTER TABLE players ADD COLUMN IF NOT EXISTS nickname TEXT NOT NULL DEFAULT '';
ALTER TABLE players ADD COLUMN IF NOT EXISTS line_user_id TEXT;
ALTER TABLE players ADD COLUMN IF NOT EXISTS line_display_name TEXT NOT NULL DEFAULT '';
ALTER TABLE players ADD COLUMN IF NOT EXISTS line_followed BOOLEAN NOT NULL DEFAULT TRUE;  -- 封鎖 Bot 後為 FALSE，不再推播
ALTER TABLE players ADD COLUMN IF NOT EXISTS registered_at TIMESTAMPTZ;
-- 唯一索引在 v3 改為（隊伍, LINE 使用者）。
-- 同名的人可以並存，以綽號區分。
ALTER TABLE players DROP CONSTRAINT IF EXISTS players_name_key;

-- 名單上顯示的名稱：姓名（綽號）。
CREATE OR REPLACE FUNCTION player_label(name TEXT, nickname TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN coalesce(nickname, '') <> '' THEN name || '（' || nickname || '）' ELSE name END
$$;

-- 成員申請加入聯賽，由後台審核。核准後寫入 race_players。
CREATE TABLE IF NOT EXISTS race_join_requests (
  race_id       BIGINT NOT NULL REFERENCES races(id) ON DELETE CASCADE,
  player_id     BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ,
  PRIMARY KEY (race_id, player_id)
);
CREATE INDEX IF NOT EXISTS race_join_requests_pending_idx ON race_join_requests (requested_at) WHERE status = 'pending';


-- 回覆來源：line（Bot 按鈕）、api（直接呼叫 API）、admin（後台代填）、web（舊版報名頁）。
ALTER TABLE entries ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'web';

-- 最後一次通知送給幾位成員。
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS recipients INT;

-- v3：多隊伍 -----------------------------------------------------------------

-- 每個隊伍有自己的後台帳號與 LINE Channel。LINE 金鑰以 AES-GCM 加密後存放（見 src/lib/secrets.ts）。
CREATE TABLE IF NOT EXISTS teams (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name              TEXT NOT NULL,
  login             TEXT NOT NULL UNIQUE,          -- 登入帳號（小寫）
  password_hash     TEXT,                          -- scrypt；NULL 表示升級前的隊伍，首次登入沿用 ADMIN_PASSWORD
  line_secret_enc   TEXT,
  line_token_enc    TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 升級前的資料全部歸到第一個隊伍。
INSERT INTO teams (name, login)
SELECT 'OSRacing', 'osracing'
WHERE NOT EXISTS (SELECT 1 FROM teams);

ALTER TABLE races ADD COLUMN IF NOT EXISTS team_id BIGINT REFERENCES teams(id) ON DELETE CASCADE;
ALTER TABLE players ADD COLUMN IF NOT EXISTS team_id BIGINT REFERENCES teams(id) ON DELETE CASCADE;
-- 聯賽刪除後封存的場次仍要知道屬於哪一隊。
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS team_id BIGINT REFERENCES teams(id) ON DELETE CASCADE;

UPDATE races SET team_id = (SELECT min(id) FROM teams) WHERE team_id IS NULL;
UPDATE players SET team_id = (SELECT min(id) FROM teams) WHERE team_id IS NULL;
UPDATE race_events e SET team_id = COALESCE((SELECT r.team_id FROM races r WHERE r.id = e.race_id), (SELECT min(id) FROM teams))
WHERE team_id IS NULL;

ALTER TABLE races ALTER COLUMN team_id SET NOT NULL;
ALTER TABLE players ALTER COLUMN team_id SET NOT NULL;
ALTER TABLE race_events ALTER COLUMN team_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS races_team_idx ON races (team_id);
CREATE INDEX IF NOT EXISTS players_team_idx ON players (team_id);
CREATE INDEX IF NOT EXISTS race_events_team_idx ON race_events (team_id);

-- LINE 使用者 ID 只在同一個 Channel（隊伍）內唯一。
DROP INDEX IF EXISTS players_line_user_idx;
CREATE UNIQUE INDEX IF NOT EXISTS players_team_line_user_idx ON players (team_id, line_user_id);

-- 隊伍專屬設定（例如圖文選單 ID）。
CREATE TABLE IF NOT EXISTS team_settings (
  team_id  BIGINT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  key      TEXT NOT NULL,
  value    TEXT NOT NULL,
  PRIMARY KEY (team_id, key)
);
INSERT INTO team_settings (team_id, key, value)
SELECT (SELECT min(id) FROM teams), 'line_rich_menu_id', value FROM settings WHERE key = 'line_rich_menu_id'
ON CONFLICT DO NOTHING;
DELETE FROM settings WHERE key = 'line_rich_menu_id';
-- Webhook 網址：NULL 表示用預設的 <網站>/api/line/webhook/<隊伍 ID>。
ALTER TABLE teams ADD COLUMN IF NOT EXISTS line_webhook_url TEXT;

-- v4：主隊（入隊申請）與系統官方帳號 -----------------------------------------

-- 玩家在「註冊官方帳號」註冊的身分。LINE userId 以註冊官方帳號的 Channel 為準，與各隊官方帳號的 userId 不同。
CREATE TABLE IF NOT EXISTS accounts (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  line_user_id       TEXT NOT NULL UNIQUE,
  name               TEXT NOT NULL,
  nickname           TEXT NOT NULL DEFAULT '',
  line_display_name  TEXT NOT NULL DEFAULT '',
  line_followed      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 入隊申請。核准後建立該隊的成員資料（player_id），玩家加入主隊官方帳號好友後由系統（或隊伍管理員在後台）綁定 LINE。
-- bind_code 是舊版綁定碼，已不使用。
-- pending：待主隊確認；approved：已是隊員；rejected：被婉拒；cancelled：玩家撤回；removed：被移出隊伍。
CREATE TABLE IF NOT EXISTS team_applications (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  team_id       BIGINT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'removed')),
  player_id     BIGINT REFERENCES players(id) ON DELETE SET NULL,
  bind_code     TEXT,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ,
  ended_at      TIMESTAMPTZ
);
-- 一個人同時只能有一個主隊：待確認或已核准的申請最多一筆。
CREATE UNIQUE INDEX IF NOT EXISTS team_applications_active_idx ON team_applications (account_id) WHERE status IN ('pending', 'approved');
CREATE UNIQUE INDEX IF NOT EXISTS team_applications_bind_code_idx ON team_applications (team_id, bind_code) WHERE bind_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS team_applications_team_idx ON team_applications (team_id, status);

ALTER TABLE players ADD COLUMN IF NOT EXISTS account_id BIGINT REFERENCES accounts(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS players_account_idx ON players (account_id) WHERE account_id IS NOT NULL;

-- 收到入隊申請通知的系統管理員（管理員官方帳號的好友，以綁定碼登記）。
CREATE TABLE IF NOT EXISTS system_admins (
  line_user_id       TEXT PRIMARY KEY,
  line_display_name  TEXT NOT NULL DEFAULT '',
  line_followed      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 註冊官方帳號、管理員官方帳號的對話暫存（team_id 為隊伍專用，這裡以 channel 區分）。
CREATE TABLE IF NOT EXISTS system_sessions (
  channel       TEXT NOT NULL,
  line_user_id  TEXT NOT NULL,
  state         TEXT NOT NULL,
  data          JSONB NOT NULL DEFAULT '{}',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, line_user_id)
);

-- v5：共用聯賽、比賽項目、出賽安排 ---------------------------------------------
-- 聯賽（leagues）由各隊共用，只提供聯賽資訊：名稱、比賽日、開賽時間、說明、比賽項目。
-- races 改為「某隊參加某聯賽」：登記開始（通知）時間、登記截止時間、輪空日（race_bye_dates）、啟用與否由各隊自己設定；
-- name / weekdays / start_time / note 由觸發器從聯賽同步，既有查詢照舊讀 races。

CREATE TABLE IF NOT EXISTS leagues (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name             TEXT NOT NULL,
  weekdays         SMALLINT[] NOT NULL,
  start_time       TEXT NOT NULL CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  note             TEXT NOT NULL DEFAULT '',
  created_by_team  BIGINT REFERENCES teams(id) ON DELETE SET NULL,  -- 只有建立的隊伍（與系統管理員）可以刪除
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 比賽項目，例如「01 單打」1 人、「Cricket 雙打」2 人。
CREATE TABLE IF NOT EXISTS league_items (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  league_id   BIGINT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  slots       SMALLINT NOT NULL DEFAULT 1 CHECK (slots BETWEEN 1 AND 8),
  position    INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS league_items_league_idx ON league_items (league_id, position, id);

ALTER TABLE races ADD COLUMN IF NOT EXISTS league_id BIGINT REFERENCES leagues(id) ON DELETE CASCADE;
-- 比賽當天幾點發送登記通知（登記開始時間），各隊自訂。
ALTER TABLE races ADD COLUMN IF NOT EXISTS notify_time TEXT NOT NULL DEFAULT '10:00'
  CHECK (notify_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- 升級：還沒有聯賽的 races 各自建立一個聯賽（建立者為該隊）。
DO $$
DECLARE r RECORD; lid BIGINT;
BEGIN
  FOR r IN SELECT id, team_id, name, weekdays, start_time, note FROM races WHERE league_id IS NULL LOOP
    INSERT INTO leagues (name, weekdays, start_time, note, created_by_team)
    VALUES (r.name, r.weekdays, r.start_time, r.note, r.team_id) RETURNING id INTO lid;
    UPDATE races SET league_id = lid WHERE id = r.id;
  END LOOP;
END $$;
ALTER TABLE races ALTER COLUMN league_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS races_league_team_idx ON races (league_id, team_id);

-- 聯賽資訊同步到各隊的 races。
CREATE OR REPLACE FUNCTION races_from_league() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT l.name, l.weekdays, l.start_time, l.note INTO NEW.name, NEW.weekdays, NEW.start_time, NEW.note
  FROM leagues l WHERE l.id = NEW.league_id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS races_from_league ON races;
CREATE TRIGGER races_from_league BEFORE INSERT OR UPDATE ON races
  FOR EACH ROW EXECUTE FUNCTION races_from_league();

CREATE OR REPLACE FUNCTION leagues_to_races() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE races SET league_id = NEW.id WHERE league_id = NEW.id;  -- 觸發 races_from_league 重新複製
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS leagues_to_races ON leagues;
CREATE TRIGGER leagues_to_races AFTER UPDATE ON leagues
  FOR EACH ROW EXECUTE FUNCTION leagues_to_races();

-- 出賽安排：每個比賽日（各隊各自的場次）每個項目排哪些人。
CREATE TABLE IF NOT EXISTS event_lineups (
  event_id   BIGINT NOT NULL REFERENCES race_events(id) ON DELETE CASCADE,
  item_id    BIGINT NOT NULL REFERENCES league_items(id) ON DELETE CASCADE,
  slot       SMALLINT NOT NULL CHECK (slot BETWEEN 1 AND 8),
  player_id  BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, item_id, slot)
);
CREATE INDEX IF NOT EXISTS event_lineups_player_idx ON event_lineups (player_id);
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS lineup_sent_at TIMESTAMPTZ;
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS lineup_recipients INT;

-- v6：註冊只在系統官方帳號（飛鏢聯賽管理員）進行，隊伍官方帳號不再註冊、不用綁定碼。
-- 隊伍官方帳號的好友（含尚未綁定成員的人），讓系統自動比對或隊伍管理員在後台綁定。
CREATE TABLE IF NOT EXISTS team_line_friends (
  team_id       BIGINT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  line_user_id  TEXT NOT NULL,
  display_name  TEXT NOT NULL DEFAULT '',
  followed      BOOLEAN NOT NULL DEFAULT TRUE,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, line_user_id)
);
-- 已綁定的成員也記成好友（升級前綁定的人）。
INSERT INTO team_line_friends (team_id, line_user_id, display_name, followed)
SELECT team_id, line_user_id, line_display_name, line_followed FROM players WHERE line_user_id IS NOT NULL
ON CONFLICT DO NOTHING;
-- 隊伍官方帳號的註冊對話暫存已不使用（只刪除本系統的那張表：有 team_id 欄位）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'line_sessions' AND column_name = 'team_id') THEN
    DROP TABLE line_sessions;
  END IF;
END $$;
