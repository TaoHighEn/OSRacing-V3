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
-- 聯賽申請也由本隊官方帳號推播給隊長、副隊長、機器人擁有人，收到通知的人都可以在 LINE 審核。
ALTER TABLE race_join_requests ADD COLUMN IF NOT EXISTS notified_line_user_ids TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE race_join_requests ADD COLUMN IF NOT EXISTS decided_by TEXT NOT NULL DEFAULT '';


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
-- 收到這筆入隊申請通知的 LINE 使用者（本隊官方帳號的 User ID）：收到的人都可以核准或婉拒。
ALTER TABLE team_applications ADD COLUMN IF NOT EXISTS notified_line_user_ids TEXT[] NOT NULL DEFAULT '{}';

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


-- V4 版：隊長／主店、聯賽開賽與賽程、排賽交換、當日賽事、歷史賽事 -------------------

-- 隊長、副隊長（都可為 NULL）。沒有設定隊長時，由機器人擁有人（LINE Developers 的「Your user ID」）擔任隊長。
ALTER TABLE teams ADD COLUMN IF NOT EXISTS captain_player_id BIGINT REFERENCES players(id) ON DELETE SET NULL;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS vice_captain_player_id BIGINT REFERENCES players(id) ON DELETE SET NULL;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS owner_line_user_id TEXT;
-- 主店。賽程只記主隊是誰，地址一律由這裡關聯查詢。
ALTER TABLE teams ADD COLUMN IF NOT EXISTS venue_name TEXT NOT NULL DEFAULT '';
ALTER TABLE teams ADD COLUMN IF NOT EXISTS venue_address TEXT NOT NULL DEFAULT '';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teams_officers_differ') THEN
    ALTER TABLE teams ADD CONSTRAINT teams_officers_differ CHECK (captain_player_id <> vice_captain_player_id);
  END IF;
END $$;

-- 停用的時間；NULL 表示正常。系統管理員「刪除」隊伍就是停用，資料全部保留，可以恢復。
ALTER TABLE teams ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;

-- 隊員等級。由背景工作自動查詢（phoenix / pdarts，見 player_ratings），查不到時由各隊手動輸入（manual）。
ALTER TABLE players ADD COLUMN IF NOT EXISTS level TEXT NOT NULL DEFAULT '';
ALTER TABLE players ADD COLUMN IF NOT EXISTS level_source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE players ADD COLUMN IF NOT EXISTS level_updated_at TIMESTAMPTZ;

-- 入隊申請由誰決定（隊長、副隊長或主控台），回報給系統管理員。
ALTER TABLE team_applications ADD COLUMN IF NOT EXISTS decided_by TEXT NOT NULL DEFAULT '';

-- 聯賽狀態：pending 待開賽、active 開賽、finished 完賽。賽制：single 單循環、double 雙循環。
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'finished'));
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS format TEXT CHECK (format IN ('single', 'double'));
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ;

-- 賽程的輪次（每輪一個比賽日）。
CREATE TABLE IF NOT EXISTS league_rounds (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  league_id   BIGINT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  round_no    INT NOT NULL,
  match_date  DATE NOT NULL,
  UNIQUE (league_id, round_no),
  UNIQUE (league_id, match_date)
);

-- 對戰。sid 是兩隊共用的當日賽事代碼。
-- scheduled：等待兩隊排賽；ready：兩隊排賽已交換、比賽進行中；review：戰績已送出，等雙方確認；confirmed：已列入歷史賽事。
CREATE TABLE IF NOT EXISTS league_matches (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  round_id             BIGINT NOT NULL REFERENCES league_rounds(id) ON DELETE CASCADE,
  home_team_id         BIGINT NOT NULL REFERENCES teams(id),
  away_team_id         BIGINT NOT NULL REFERENCES teams(id),
  sid                  TEXT NOT NULL UNIQUE,
  status               TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'ready', 'review', 'confirmed')),
  scorer_team_id       BIGINT NOT NULL REFERENCES teams(id),      -- 由哪一隊的隊長登記勝敗，預設主隊
  revision             INT NOT NULL DEFAULT 0,                    -- 戰績每次變更加一，確認時比對是否看的是最新內容
  lineups_exchanged_at TIMESTAMPTZ,
  submitted_at         TIMESTAMPTZ,
  confirmed_at         TIMESTAMPTZ,
  CHECK (home_team_id <> away_team_id),
  CHECK (scorer_team_id IN (home_team_id, away_team_id)),
  UNIQUE (round_id, home_team_id),
  UNIQUE (round_id, away_team_id)
);
CREATE INDEX IF NOT EXISTS league_matches_home_idx ON league_matches (home_team_id);
CREATE INDEX IF NOT EXISTS league_matches_away_idx ON league_matches (away_team_id);

-- 各隊的場次（登記、排賽草稿）對應到哪一場對戰。
ALTER TABLE race_events ADD COLUMN IF NOT EXISTS match_id BIGINT REFERENCES league_matches(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS race_events_match_team_idx ON race_events (match_id, team_id);

-- 各隊送到系統的排賽。event_lineups 是隊內草稿，這裡是送出後的正式紀錄。
CREATE TABLE IF NOT EXISTS match_lineups (
  match_id      BIGINT NOT NULL REFERENCES league_matches(id) ON DELETE CASCADE,
  team_id       BIGINT NOT NULL REFERENCES teams(id),
  submitted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, team_id)
);
-- player_label 只在成員已被刪除時使用，平常一律讀成員目前的名稱。
CREATE TABLE IF NOT EXISTS match_lineup_players (
  match_id      BIGINT NOT NULL,
  team_id       BIGINT NOT NULL,
  item_id       BIGINT NOT NULL REFERENCES league_items(id) ON DELETE CASCADE,
  slot          SMALLINT NOT NULL CHECK (slot BETWEEN 1 AND 8),
  player_id     BIGINT REFERENCES players(id) ON DELETE SET NULL,
  player_label  TEXT NOT NULL,
  PRIMARY KEY (match_id, team_id, item_id, slot),
  FOREIGN KEY (match_id, team_id) REFERENCES match_lineups(match_id, team_id) ON DELETE CASCADE
);

-- 單局勝敗：一個比賽項目一局。
CREATE TABLE IF NOT EXISTS match_games (
  match_id        BIGINT NOT NULL REFERENCES league_matches(id) ON DELETE CASCADE,
  item_id         BIGINT NOT NULL REFERENCES league_items(id) ON DELETE CASCADE,
  winner_team_id  BIGINT NOT NULL REFERENCES teams(id),
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, item_id)
);

-- Award 項目。
CREATE TABLE IF NOT EXISTS award_types (
  code         TEXT PRIMARY KEY,
  needs_value  BOOLEAN NOT NULL DEFAULT FALSE,
  position     INT NOT NULL
);
INSERT INTO award_types (code, needs_value, position) VALUES
  ('LT', FALSE, 1), ('HAT', FALSE, 2), ('HT', FALSE, 3), ('LT OFF', FALSE, 4), ('HT OFF', FALSE, 5),
  ('MARK', TRUE, 6), ('BED', FALSE, 7), ('WH', FALSE, 8), ('3 IN BLACK', FALSE, 9), ('TON80 OFF', FALSE, 10)
ON CONFLICT (code) DO NOTHING;
-- 是否要填次數。OFF 是結束一局的那一鏢，一局只會有一次，不填次數。
ALTER TABLE award_types ADD COLUMN IF NOT EXISTS has_count BOOLEAN NOT NULL DEFAULT TRUE;
UPDATE award_types SET has_count = FALSE WHERE code IN ('LT OFF', 'HT OFF', 'TON80 OFF') AND has_count;

-- 單局中個人的 Award，同一人同一局可以有多筆。
CREATE TABLE IF NOT EXISTS match_awards (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id      BIGINT NOT NULL REFERENCES league_matches(id) ON DELETE CASCADE,
  team_id       BIGINT NOT NULL REFERENCES teams(id),
  item_id       BIGINT NOT NULL REFERENCES league_items(id) ON DELETE CASCADE,
  player_id     BIGINT REFERENCES players(id) ON DELETE SET NULL,
  player_label  TEXT NOT NULL,
  award_code    TEXT NOT NULL REFERENCES award_types(code),
  mark_value    SMALLINT CHECK (mark_value BETWEEN 5 AND 9),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((award_code = 'MARK') = (mark_value IS NOT NULL))
);
-- 這筆 Award 的次數。
ALTER TABLE match_awards ADD COLUMN IF NOT EXISTS times SMALLINT NOT NULL DEFAULT 1 CHECK (times BETWEEN 1 AND 10);
CREATE INDEX IF NOT EXISTS match_awards_match_idx ON match_awards (match_id, item_id);
CREATE INDEX IF NOT EXISTS match_awards_player_idx ON match_awards (player_id);

-- 雙方隊長對戰績的確認。戰績有變更時會清掉，要重新確認。
CREATE TABLE IF NOT EXISTS match_confirmations (
  match_id      BIGINT NOT NULL REFERENCES league_matches(id) ON DELETE CASCADE,
  team_id       BIGINT NOT NULL REFERENCES teams(id),
  confirmed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, team_id)
);

-- 開賽後賽程固定：輪次日期、主客隊、sid 不能修改；已列入歷史的對戰不能再改。
CREATE OR REPLACE FUNCTION league_schedule_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'league_rounds' THEN
    RAISE EXCEPTION '賽程已固定，不能修改';
  ELSIF OLD.status = 'confirmed' THEN
    RAISE EXCEPTION '這場對戰已列入歷史賽事，不能修改';
  ELSIF (NEW.round_id, NEW.home_team_id, NEW.away_team_id, NEW.sid) IS DISTINCT FROM (OLD.round_id, OLD.home_team_id, OLD.away_team_id, OLD.sid) THEN
    RAISE EXCEPTION '賽程已固定，不能修改';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS league_rounds_locked ON league_rounds;
CREATE TRIGGER league_rounds_locked BEFORE UPDATE ON league_rounds FOR EACH ROW EXECUTE FUNCTION league_schedule_locked();
DROP TRIGGER IF EXISTS league_matches_locked ON league_matches;
CREATE TRIGGER league_matches_locked BEFORE UPDATE ON league_matches FOR EACH ROW EXECUTE FUNCTION league_schedule_locked();

-- 歷史賽事的排賽、勝敗、Award、確認都不能再變動（唯一例外：成員被刪除時 player_id 改為 NULL，名稱留在 player_label）。
CREATE OR REPLACE FUNCTION match_history_locked() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE mid BIGINT;
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - 'player_id' = to_jsonb(OLD) - 'player_id' AND to_jsonb(NEW)->>'player_id' IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN mid := OLD.match_id; ELSE mid := NEW.match_id; END IF;
  IF EXISTS (SELECT 1 FROM league_matches WHERE id = mid AND status = 'confirmed') THEN
    RAISE EXCEPTION '這場對戰已列入歷史賽事，不能修改';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['match_lineups', 'match_lineup_players', 'match_games', 'match_awards', 'match_confirmations'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS match_history_locked ON %I', tbl);
    EXECUTE format('CREATE TRIGGER match_history_locked BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION match_history_locked()', tbl);
  END LOOP;
END $$;

-- 隊員等級的自動查詢結果（鳳凰國際站 General Rating 為準，pdarts 補）。
-- 查到時同時寫回 players.level（level_source = phoenix / pdarts）；查不到時保留原本手動填的等級。
CREATE TABLE IF NOT EXISTS player_ratings (
  player_id            BIGINT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  status               TEXT NOT NULL CHECK (status IN ('found', 'not_found', 'ambiguous')),
  source               TEXT CHECK (source IN ('phoenix', 'pdarts')),
  rating               NUMERIC(6, 2),
  external_id          TEXT NOT NULL DEFAULT '',   -- 鳳凰 plyrId 或 pdarts member_no
  note                 TEXT NOT NULL DEFAULT '',   -- 判斷說明，例如「鳳凰國際站同名 3 位」
  looked_up_name       TEXT NOT NULL,              -- 查詢時用的真實姓名
  checked_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  captain_notified_at  TIMESTAMPTZ                 -- 已通知隊長自行填寫（同一個姓名只通知一次）
);

-- 鳳凰等級表：各 Rating 等級對應的 PPD（01）與 MPR（Cricket）區間。
-- 來源：鳳凰香港官網公告附表「ADA Rating Chart」（https://web02.phoenixdarts.com/hk/community/news_view?num=1822）。
-- Lv.30 沒有上限（max 為 NULL）。
CREATE TABLE IF NOT EXISTS rating_levels (
  level    SMALLINT PRIMARY KEY CHECK (level BETWEEN 1 AND 30),
  ppd_min  NUMERIC(5, 2) NOT NULL,
  ppd_max  NUMERIC(5, 2),
  mpr_min  NUMERIC(4, 2) NOT NULL,
  mpr_max  NUMERIC(4, 2),
  source   TEXT NOT NULL DEFAULT 'ADA Rating Chart（鳳凰香港官網）'
);
INSERT INTO rating_levels (level, ppd_min, ppd_max, mpr_min, mpr_max) VALUES
  (30, 48.00, NULL, 6.00, NULL), (29, 46.60, 47.99, 5.74, 5.99), (28, 45.20, 46.59, 5.48, 5.73),
  (27, 43.80, 45.19, 5.22, 5.47), (26, 42.40, 43.79, 4.96, 5.21), (25, 41.00, 42.39, 4.70, 4.95),
  (24, 39.60, 40.99, 4.49, 4.69), (23, 38.20, 39.59, 4.28, 4.48), (22, 36.80, 38.19, 4.07, 4.27),
  (21, 35.40, 36.79, 3.86, 4.06), (20, 34.05, 35.39, 3.71, 3.85), (19, 32.70, 34.04, 3.56, 3.70),
  (18, 31.35, 32.69, 3.41, 3.55), (17, 30.00, 31.34, 3.26, 3.40), (16, 28.65, 29.99, 3.11, 3.25),
  (15, 27.30, 28.64, 2.96, 3.10), (14, 25.95, 27.29, 2.81, 2.95), (13, 24.65, 25.94, 2.66, 2.80),
  (12, 23.35, 24.64, 2.51, 2.65), (11, 22.05, 23.34, 2.36, 2.50), (10, 20.75, 22.04, 2.21, 2.35),
  (9, 19.45, 20.74, 2.06, 2.20), (8, 18.15, 19.44, 1.91, 2.05), (7, 16.90, 18.14, 1.76, 1.90),
  (6, 15.65, 16.89, 1.61, 1.75), (5, 14.40, 15.64, 1.46, 1.60), (4, 13.15, 14.39, 1.31, 1.45),
  (3, 11.90, 13.14, 1.20, 1.30), (2, 10.65, 11.89, 1.10, 1.19), (1, 0.00, 10.64, 0.00, 1.09)
ON CONFLICT (level) DO NOTHING;

-- 比賽項目清單（系統管理員維護）。聯賽的比賽項目從這裡選。
-- handicap_type：讓分依 PPD 或 MPR 計算，none 不讓分。
-- scoring：countdown 扣分賽（01，讓分從起始分數扣）、countup 加分賽（讓分加到起始分數）、marks 以 Mark 讓分（Cricket 類）。
-- min_score：扣分賽讓分後的最低起始分數（501 → 251、701 → 451、1101 → 801），空白表示不限。
-- max_points：加分賽的讓分上限（Count Up、Cricket Count Up → 251 分），空白表示不限。
CREATE TABLE IF NOT EXISTS game_types (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 30),
  handicap_type  TEXT NOT NULL DEFAULT 'none' CHECK (handicap_type IN ('ppd', 'mpr', 'none')),
  scoring        TEXT NOT NULL DEFAULT 'countdown' CHECK (scoring IN ('countdown', 'countup', 'marks')),
  base_score     INT NOT NULL DEFAULT 0 CHECK (base_score BETWEEN 0 AND 100000),
  position       INT NOT NULL DEFAULT 0,
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO game_types (name, handicap_type, scoring, base_score, position) VALUES
  ('501', 'ppd', 'countdown', 501, 1), ('701', 'ppd', 'countdown', 701, 2), ('1101', 'ppd', 'countdown', 1101, 3),
  ('Cricket', 'mpr', 'marks', 0, 4), ('Count Up', 'ppd', 'countup', 0, 5), ('Cricket Count Up', 'mpr', 'marks', 0, 6),
  ('Half It', 'mpr', 'marks', 0, 7), ('Fun Game', 'none', 'countdown', 0, 8)
ON CONFLICT (name) DO NOTHING;
ALTER TABLE game_types ADD COLUMN IF NOT EXISTS min_score INT CHECK (min_score BETWEEN 0 AND 100000);
UPDATE game_types SET min_score = v.min_score
FROM (VALUES ('501', 251), ('701', 451), ('1101', 801)) AS v(name, min_score)
WHERE game_types.name = v.name AND game_types.min_score IS NULL;
ALTER TABLE game_types ADD COLUMN IF NOT EXISTS max_points INT CHECK (max_points BETWEEN 0 AND 100000);
UPDATE game_types SET max_points = 251 WHERE name = 'Count Up' AND max_points IS NULL;
-- Cricket Count Up 是加分賽：依 MPR 算差距，每個 Mark 換成 15 分直接讓分數（不讓 Mark），最多 251 分。
UPDATE game_types SET scoring = 'countup', max_points = 251 WHERE name = 'Cricket Count Up' AND scoring = 'marks' AND max_points IS NULL;

-- 聯賽的比賽項目對應到哪個比賽項目清單。舊資料名稱完全相同的自動對應，其他留空，由系統管理員重新選。
ALTER TABLE league_items ADD COLUMN IF NOT EXISTS game_type_id BIGINT REFERENCES game_types(id);
UPDATE league_items i SET game_type_id = g.id FROM game_types g
WHERE i.game_type_id IS NULL AND lower(i.name) = lower(g.name);

-- 一局包含的場次：1～3 場，依 game_no 順序比賽，先拿下過半場數的一方贏得這一局（三戰兩勝：
-- 第 1、2 場是一般場次，1:1 時加賽第 3 場）。舊資料以 league_items.game_type_id 當第 1 場；
-- league_items.game_type_id 一律與第 1 場相同。
CREATE TABLE IF NOT EXISTS league_item_games (
  item_id       BIGINT NOT NULL REFERENCES league_items(id) ON DELETE CASCADE,
  game_no       SMALLINT NOT NULL CHECK (game_no BETWEEN 1 AND 3),
  game_type_id  BIGINT NOT NULL REFERENCES game_types(id),
  PRIMARY KEY (item_id, game_no)
);
-- 團體賽：這一局同隊選手合打一個分數，讓分依兩隊上場選手標準值的合計差距計算（不勾選時每位選手各打一個分數）。
-- 屬於讓分設定，開賽後仍可修改。
ALTER TABLE league_items ADD COLUMN IF NOT EXISTS team_game BOOLEAN NOT NULL DEFAULT FALSE;
-- 雪分：這一場加上雪分限制（只標示在項目名稱旁，不影響讓分計算）。
ALTER TABLE league_item_games ADD COLUMN IF NOT EXISTS xuefen BOOLEAN NOT NULL DEFAULT FALSE;
INSERT INTO league_item_games (item_id, game_no, game_type_id)
SELECT i.id, 1, i.game_type_id FROM league_items i
WHERE i.game_type_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM league_item_games g WHERE g.item_id = i.id);

-- 勝敗改為每一場記一筆（game_no），一局的勝隊由 match_item_winners 計算。
ALTER TABLE match_games ADD COLUMN IF NOT EXISTS game_no SMALLINT NOT NULL DEFAULT 1 CHECK (game_no BETWEEN 1 AND 3);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'match_games_pkey' AND pg_get_constraintdef(oid) LIKE '%game_no%') THEN
    ALTER TABLE match_games DROP CONSTRAINT IF EXISTS match_games_pkey;
    ALTER TABLE match_games ADD CONSTRAINT match_games_pkey PRIMARY KEY (match_id, item_id, game_no);
  END IF;
END $$;
CREATE OR REPLACE VIEW match_item_winners AS
SELECT g.match_id, g.item_id, g.winner_team_id, count(*)::int AS wins
FROM match_games g
GROUP BY g.match_id, g.item_id, g.winner_team_id
HAVING count(*) > GREATEST((SELECT count(*) FROM league_item_games x WHERE x.item_id = g.item_id), 1) / 2;

-- 聯賽的讓分設定（系統管理員調整）。
--   PPD：與對戰組合中最高者的標準 PPD 每差 hc_ppd_step，讓 hc_ppd_points 分（可有小數，合計後不足 1 分無條件捨去；
--        扣分賽從起始分數扣、最低到項目的 min_score，加分賽加到起始分數）。
--   MPR：每差 hc_mpr_step，讓 hc_mpr_marks 個 Mark；最多讓 hc_mark_max 個 Mark，超過的部分（第 hc_mark_max + 1 個起）每 Mark 改為加 hc_mark_points 分。
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS hc_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS hc_ppd_step NUMERIC(6, 3) NOT NULL DEFAULT 0.01 CHECK (hc_ppd_step > 0);
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS hc_ppd_points NUMERIC(7, 2) NOT NULL DEFAULT 1.7 CHECK (hc_ppd_points >= 0);
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS hc_mpr_step NUMERIC(6, 3) NOT NULL DEFAULT 0.04 CHECK (hc_mpr_step > 0);
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS hc_mpr_marks INT NOT NULL DEFAULT 1 CHECK (hc_mpr_marks >= 0);
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS hc_mark_max INT NOT NULL DEFAULT 8 CHECK (hc_mark_max >= 0);
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS hc_mark_points INT NOT NULL DEFAULT 15 CHECK (hc_mark_points >= 0);

-- 每場、每局、每位上場選手的讓分結果，在兩隊排賽交換時依當時的等級與讓分設定寫入。
CREATE TABLE IF NOT EXISTS match_handicaps (
  match_id       BIGINT NOT NULL,
  team_id        BIGINT NOT NULL,
  item_id        BIGINT NOT NULL,
  slot           SMALLINT NOT NULL,
  player_id      BIGINT REFERENCES players(id) ON DELETE SET NULL,
  handicap_type  TEXT NOT NULL CHECK (handicap_type IN ('ppd', 'mpr')),
  scoring        TEXT NOT NULL CHECK (scoring IN ('countdown', 'countup', 'marks')),
  rating         NUMERIC(6, 2),          -- 計算時的等級（players.level 的數字）
  standard       NUMERIC(6, 2),          -- 依等級表換算的標準 PPD／MPR
  steps          INT,                    -- 與最高者相差幾個級距
  start_score    INT,
  marks          INT,
  points         INT,                    -- 讓的分數（PPD）或 Mark 換算的分數（MPR）
  note           TEXT NOT NULL DEFAULT '',
  computed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, team_id, item_id, slot),
  FOREIGN KEY (match_id, team_id, item_id, slot) REFERENCES match_lineup_players(match_id, team_id, item_id, slot) ON DELETE CASCADE
);
-- 團體賽的讓分（同隊共用起始分數），寫入時的設定。
ALTER TABLE match_handicaps ADD COLUMN IF NOT EXISTS team_game BOOLEAN NOT NULL DEFAULT FALSE;
-- 一局有多場時，每一場各自計算讓分（例如 01 依 PPD、Cricket 依 MPR）。
ALTER TABLE match_handicaps ADD COLUMN IF NOT EXISTS game_no SMALLINT NOT NULL DEFAULT 1 CHECK (game_no BETWEEN 1 AND 3);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'match_handicaps_pkey' AND pg_get_constraintdef(oid) LIKE '%game_no%') THEN
    ALTER TABLE match_handicaps DROP CONSTRAINT IF EXISTS match_handicaps_pkey;
    ALTER TABLE match_handicaps ADD CONSTRAINT match_handicaps_pkey PRIMARY KEY (match_id, team_id, item_id, slot, game_no);
  END IF;
END $$;
