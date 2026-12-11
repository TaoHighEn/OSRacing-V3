// 所有日期都以台灣時間的 YYYY-MM-DD 字串處理，避免伺服器時區（UTC）造成差一天。
const TIME_ZONE = "Asia/Taipei";
const DEFAULT_DEADLINE_MINUTES = 30;

/** 預設的登記開始時間（比賽當天發送通知）。各隊參加聯賽時可自訂。 */
export const DAILY_SEND_TIME = "10:00";

export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

export function taipeiNow(now: Date = new Date()): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

function toUtc(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addDays(date: string, days: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(date: string): number {
  return toUtc(date).getUTCDay();
}

/** 範例：2026/11/06（五） */
export function formatDate(date: string): string {
  return `${date.replaceAll("-", "/")}（${WEEKDAY_LABELS[weekdayOf(date)]}）`;
}

export function formatWeekdays(weekdays: number[]): string {
  return [...weekdays]
    .sort((a, b) => a - b)
    .map((d) => `週${WEEKDAY_LABELS[d]}`)
    .join("、");
}

/** 範例：11/06 19:30 */
export function formatInstant(instant: Date): string {
  const { date, time } = taipeiNow(instant);
  return `${date.slice(5).replace("-", "/")} ${time}`;
}

function toInstant(date: string, time: string): Date {
  return new Date(`${date}T${time}:00+08:00`);
}

/** 登記截止的時間點。未指定時為開賽前 30 分鐘，可能落在前一天（例如 00:10 開賽）。 */
export function eventDeadline(date: string, startTime: string, signupDeadline: string | null): Date {
  if (signupDeadline) return toInstant(date, signupDeadline);
  return new Date(toInstant(date, startTime).getTime() - DEFAULT_DEADLINE_MINUTES * 60_000);
}

/** 比賽當天自動發送登記通知的時間點。 */
export function dailySendInstant(date: string, notifyTime: string = DAILY_SEND_TIME): Date {
  return toInstant(date, notifyTime);
}

/** 下一個 10:00 例行喚醒在哪一天。 */
export function nextSendDate(now: Date = new Date()): string {
  const today = taipeiNow(now).date;
  return now < dailySendInstant(today) ? today : addDays(today, 1);
}

/** 從 from 起，賽事下一個要發送的比賽日（跳過輪空日）。一年內都沒有則回傳 null。 */
export function nextRaceSendDate(weekdays: number[], byeDates: string[], from: string): string | null {
  for (let i = 0; i <= 366; i++) {
    const date = addDays(from, i);
    if (weekdays.includes(weekdayOf(date)) && !byeDates.includes(date)) return date;
  }
  return null;
}

/** 截止時間若不晚於當天的發送時間，選手來不及收到通知。 */
export function deadlineAllowsDailySend(startTime: string, signupDeadline: string | null, notifyTime: string = DAILY_SEND_TIME): boolean {
  const anyDate = "2026-01-01";
  return eventDeadline(anyDate, startTime, signupDeadline) > dailySendInstant(anyDate, notifyTime);
}

/** 各隊的登記時間設定檢查：登記開始 < 登記截止 ≤ 開賽。回傳錯誤訊息，正確則回傳 null。 */
export function validateSignupTimes(startTime: string, notifyTime: string, signupDeadline: string | null): string | null {
  if (!TIME_PATTERN.test(notifyTime)) return "登記開始時間格式不正確";
  if (signupDeadline && !TIME_PATTERN.test(signupDeadline)) return "登記截止時間格式不正確";
  if (signupDeadline && signupDeadline > startTime) return `登記截止時間不可晚於開賽時間 ${startTime}`;
  if (!deadlineAllowsDailySend(startTime, signupDeadline, notifyTime)) {
    return `登記截止時間（${signupDeadline ?? "開賽前 30 分鐘"}）必須晚於登記開始時間 ${notifyTime}`;
  }
  return null;
}

/**
 * 這個聯賽（某隊）下一次發送登記通知的時間點，必須晚於 now。跳過輪空日。一年內沒有則回傳 null。
 * 時鐘用它決定下一次醒來的時間。
 */
export function nextNotifyInstant(weekdays: number[], byeDates: string[], notifyTime: string, now: Date = new Date()): Date | null {
  const today = taipeiNow(now).date;
  for (let i = 0; i <= 366; i++) {
    const date = addDays(today, i);
    if (!weekdays.includes(weekdayOf(date)) || byeDates.includes(date)) continue;
    const at = dailySendInstant(date, notifyTime);
    if (at > now) return at;
  }
  return null;
}

/** 尚未截止、且不是輪空日的最近一個比賽日。 */
export function nextOccurrence(
  weekdays: number[],
  startTime: string,
  signupDeadline: string | null,
  byeDates: string[] = [],
  now: Date = new Date(),
): string {
  const today = taipeiNow(now).date;
  for (let i = 0; i <= 366; i++) {
    const date = addDays(today, i);
    if (
      weekdays.includes(weekdayOf(date)) &&
      !byeDates.includes(date) &&
      eventDeadline(date, startTime, signupDeadline) > now
    ) {
      return date;
    }
  }
  throw new Error("一年內沒有可舉辦的比賽日");
}

/** YYYY-MM-DD 且是真實存在的日期（例如 02-30 不算）。 */
export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
