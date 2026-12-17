import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/icons";
import { WEEKDAY_LABELS } from "@/lib/dates";
import type { Race } from "@/lib/db";

export type Flash = { error?: string; ok?: string };

export function FlashMessage({ flash }: { flash: Flash }) {
  if (flash.error) {
    return (
      <div className="alert error" role="alert">
        <Icon name="x" /> <span>{flash.error}</span>
      </div>
    );
  }
  if (flash.ok) {
    return (
      <div className="alert ok" role="status">
        <Icon name="check" /> <span>{flash.ok}</span>
      </div>
    );
  }
  return null;
}

export function PageHead({
  title,
  subtitle,
  crumb,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  crumb?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        {crumb && <div className="crumb">{crumb}</div>}
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

export function Empty({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <div className="empty">
      <div className="big" aria-hidden="true"><Icon name={icon} size={24} /></div>
      {children}
    </div>
  );
}

/** 聯賽資訊（各隊共用）：名稱、比賽日、開賽時間、說明。 */
export function LeagueFields({ league, locked }: { league?: Pick<Race, "name" | "weekdays" | "start_time" | "note">; /** 開賽後不能改比賽日與開賽時間。 */ locked?: boolean }) {
  return (
    <>
      <label className="field">
        <span>聯賽名稱</span>
        <input type="text" name="name" required maxLength={40} defaultValue={league?.name} placeholder="例如：週五 GT 聯賽" />
      </label>
      <fieldset inert={locked}>
        <legend>每週比賽日</legend>
        <div className="chips">
          {WEEKDAY_LABELS.map((label, day) => (
            <label className="chip" key={day}>
              <input type="checkbox" name="weekdays" value={day} defaultChecked={league?.weekdays.includes(day)} />
              週{label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="fields">
        <label className="field" inert={locked}>
          <span>開賽時間</span>
          <input type="time" name="start_time" required defaultValue={league?.start_time ?? "20:00"} />
        </label>
        <label className="field">
          <span>說明</span>
          <input type="text" name="note" maxLength={100} defaultValue={league?.note} placeholder="例如：比賽地點，會顯示在 LINE 通知" />
        </label>
      </div>
    </>
  );
}

/** 本隊的登記設定：登記開始時間、登記截止時間。 */
export function SignupFields({ race }: { race: Pick<Race, "notify_time" | "signup_deadline" | "start_time"> }) {
  return (
    <div className="fields">
      <label className="field">
        <span>登記開始時間</span>
        <input type="time" name="notify_time" required defaultValue={race.notify_time} />
        <small>比賽當天這個時間透過本隊 LINE 通知成員回覆</small>
      </label>
      <label className="field">
        <span>登記截止時間</span>
        <input type="time" name="signup_deadline" defaultValue={race.signup_deadline ?? ""} max={race.start_time} />
        <small>比賽當天；留空為開賽（{race.start_time}）前 30 分鐘</small>
      </label>
    </div>
  );
}
