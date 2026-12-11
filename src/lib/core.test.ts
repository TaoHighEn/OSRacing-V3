import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  addDays,
  dailySendInstant,
  deadlineAllowsDailySend,
  eventDeadline,
  formatDate,
  formatInstant,
  isValidDate,
  nextOccurrence,
  nextRaceSendDate,
  nextSendDate,
  nextNotifyInstant,
  validateSignupTimes,
  taipeiNow,
  weekdayOf,
} from "./dates";
import { verifyLineSignature } from "./line";
import { createSessionValue, isValidSession, parseSessionTeam } from "./auth";
import { decryptSecret, encryptSecret, hashPassword, maskSecret, verifyPassword } from "./secrets";
import { defaultWebhookUrl, webhookUrlFor } from "./urls";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

describe("台灣時區日期", () => {
  it("UTC 16:00 在台灣已是隔天", () => {
    expect(taipeiNow(new Date("2026-11-05T16:00:00Z"))).toEqual({ date: "2026-11-06", time: "00:00" });
  });

  it("排程時間 UTC 12:00 的「明天」是台灣的隔天", () => {
    const today = taipeiNow(new Date("2026-11-05T12:00:00Z")).date;
    expect(addDays(today, 1)).toBe("2026-11-06");
  });

  it("跨月、跨年", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("星期與格式", () => {
    expect(weekdayOf("2026-11-06")).toBe(5);
    expect(formatDate("2026-11-06")).toBe("2026/11/06（五）");
  });
});

describe("登記截止", () => {
  const event = "2026-11-06";
  it("預設為開賽前 30 分鐘", () => {
    expect(eventDeadline(event, "20:00", null).toISOString()).toBe("2026-11-06T11:30:00.000Z");
  });
  it("可指定截止時間", () => {
    expect(eventDeadline(event, "20:00", "18:15").toISOString()).toBe("2026-11-06T10:15:00.000Z");
  });
  it("午夜後開賽的預設截止落在前一天", () => {
    expect(formatInstant(eventDeadline(event, "00:10", null))).toBe("11/05 23:40");
  });
  it("顯示為台灣時間", () => {
    expect(formatInstant(new Date("2026-11-06T11:30:00Z"))).toBe("11/06 19:30");
  });
});

describe("當天 10:00 發送", () => {
  it("發送時間為台灣 10:00", () => {
    expect(dailySendInstant("2026-11-06").toISOString()).toBe("2026-11-06T02:00:00.000Z");
  });
  it("截止時間必須晚於 10:00", () => {
    expect(deadlineAllowsDailySend("20:00", null)).toBe(true);
    expect(deadlineAllowsDailySend("20:00", "10:01")).toBe(true);
    expect(deadlineAllowsDailySend("20:00", "10:00")).toBe(false);
    expect(deadlineAllowsDailySend("10:30", null)).toBe(false);
    expect(deadlineAllowsDailySend("00:10", null)).toBe(false);
  });
});

describe("下一場日期", () => {
  // 2026-11-06 是週五
  it("今天比賽且未截止就是今天", () => {
    expect(nextOccurrence([5], "20:00", null, [], new Date("2026-11-06T11:29:00Z"))).toBe("2026-11-06");
  });
  it("已過截止時間（即使還沒開賽）就跳到下週", () => {
    expect(nextOccurrence([5], "20:00", null, [], new Date("2026-11-06T11:30:00Z"))).toBe("2026-11-13");
  });
  it("依指定的截止時間判斷", () => {
    expect(nextOccurrence([5], "20:00", "19:55", [], new Date("2026-11-06T11:30:00Z"))).toBe("2026-11-06");
  });
  it("多個比賽日取最近的", () => {
    expect(nextOccurrence([1, 6], "20:00", null, [], new Date("2026-11-06T13:00:00Z"))).toBe("2026-11-07");
  });
  it("明天凌晨開賽且今晚已截止就跳過", () => {
    expect(nextOccurrence([6], "00:10", null, [], new Date("2026-11-06T15:45:00Z"))).toBe("2026-11-14");
  });
  it("跳過輪空日，連續輪空也可以", () => {
    const now = new Date("2026-11-06T01:00:00Z");
    expect(nextOccurrence([5], "20:00", null, ["2026-11-06"], now)).toBe("2026-11-13");
    expect(nextOccurrence([5], "20:00", null, ["2026-11-06", "2026-11-13"], now)).toBe("2026-11-20");
  });
});

describe("下次自動發送的日期", () => {
  // 2026-11-05 週四、11-06 週五、11-08 週日
  it("只有週日比賽時，週四晚上的下次發送是週日", () => {
    expect(nextRaceSendDate([0], [], "2026-11-06")).toBe("2026-11-08");
  });
  it("當天就是比賽日", () => {
    expect(nextRaceSendDate([5], [], "2026-11-06")).toBe("2026-11-06");
  });
  it("跳過輪空日", () => {
    expect(nextRaceSendDate([5, 0], ["2026-11-06"], "2026-11-06")).toBe("2026-11-08");
    expect(nextRaceSendDate([0], ["2026-11-08"], "2026-11-06")).toBe("2026-11-15");
  });
  it("沒有比賽日回傳 null", () => {
    expect(nextRaceSendDate([], [], "2026-11-06")).toBeNull();
  });
});

describe("時鐘與日期驗證", () => {
  it("10:00 前的下次喚醒是今天，10:00 起是明天", () => {
    expect(nextSendDate(new Date("2026-11-06T01:59:59Z"))).toBe("2026-11-06");
    expect(nextSendDate(new Date("2026-11-06T02:00:00Z"))).toBe("2026-11-07");
  });
  it("檢查日期是否真實存在", () => {
    expect(isValidDate("2026-11-06")).toBe(true);
    expect(isValidDate("2026-02-30")).toBe(false);
    expect(isValidDate("2026/11/06")).toBe(false);
    expect(isValidDate("")).toBe(false);
  });
});

describe("LINE 簽章", () => {
  const body = '{"events":[]}';
  const good = createHmac("sha256", "secret").update(body).digest("base64");
  it("接受正確簽章", () => expect(verifyLineSignature(body, good, "secret")).toBe(true));
  it("拒絕錯誤密鑰", () => expect(verifyLineSignature(body, good, "other")).toBe(false));
  it("拒絕竄改內容", () => expect(verifyLineSignature(`${body} `, good, "secret")).toBe(false));
  it("拒絕缺少簽章", () => expect(verifyLineSignature(body, null, "secret")).toBe(false));
});

describe("Webhook 網址", () => {
  it("每個隊伍有自己的網址", () => {
    vi.stubEnv("APP_URL", "https://a.vercel.app");
    expect(defaultWebhookUrl("7")).toBe("https://a.vercel.app/api/line/webhook/7");
    expect(webhookUrlFor({ teamId: "7", webhookUrl: null })).toBe("https://a.vercel.app/api/line/webhook/7");
    vi.unstubAllEnvs();
  });
  it("隊伍可以自訂", () => expect(webhookUrlFor({ teamId: "7", webhookUrl: "https://x/y" })).toBe("https://x/y"));
});

describe("隊伍登入", () => {
  it("密碼雜湊", async () => {
    const hash = await hashPassword("correct horse");
    expect(hash).not.toContain("correct");
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("wrong", hash)).toBe(false);
  });
  it("登入憑證綁定隊伍與密碼", () => {
    const value = createSessionValue("3", "hash-a", 0);
    expect(parseSessionTeam(value)).toBe("3");
    expect(isValidSession(value, "hash-a", 1000)).toBe(true);
    expect(isValidSession(value, "hash-b", 1000)).toBe(false);
    // 竄改隊伍 ID 會讓簽章失效
    expect(isValidSession(value.replace(/^3\./, "4."), "hash-a", 1000)).toBe(false);
    // 過期
    expect(isValidSession(value, "hash-a", 1000 * 60 * 60 * 24 * 31)).toBe(false);
  });
  it("LINE 金鑰加密", () => {
    vi.stubEnv("SECRETS_KEY", "k1");
    const enc = encryptSecret("my-token-1234");
    expect(enc).not.toContain("my-token");
    expect(decryptSecret(enc)).toBe("my-token-1234");
    vi.stubEnv("SECRETS_KEY", "k2");
    expect(decryptSecret(enc)).toBeNull();
    vi.unstubAllEnvs();
    expect(maskSecret("abcdef1234")).toBe("••••••1234");
  });
});

describe("LINE postback 格式", async () => {
  const { decodePostback, encodePostback } = await import("./bot/postback");
  it("編碼後可以解回來", () => {
    const data = { a: "rsvp", e: "12", s: "yes" } as const;
    expect(decodePostback(encodePostback(data))).toEqual(data);
    expect(encodePostback(data).length).toBeLessThan(300);
  });
  it("拒絕竄改的資料", () => {
    expect(decodePostback("a=rsvp&e=1;DROP&s=yes")).toBeNull();
    expect(decodePostback("a=rsvp&e=1&s=maybe")).toBeNull();
    expect(decodePostback("a=join&r=")).toBeNull();
    expect(decodePostback("a=unknown")).toBeNull();
    expect(decodePostback("a=team&t=5")).toEqual({ a: "team", t: "5" });
    expect(decodePostback("a=team&t=x")).toBeNull();
  });
});

describe("各隊登記時間", () => {
  it("檢查登記開始 < 截止 ≤ 開賽", () => {
    expect(validateSignupTimes("20:00", "10:00", "19:00")).toBeNull();
    expect(validateSignupTimes("20:00", "18:00", null)).toBeNull(); // 截止 19:30
    expect(validateSignupTimes("20:00", "19:40", null)).toContain("必須晚於登記開始時間");
    expect(validateSignupTimes("20:00", "10:00", "20:30")).toContain("不可晚於開賽時間");
    expect(validateSignupTimes("20:00", "9:00", null)).toContain("格式");
  });

  it("下一次發送時間：依各隊的登記開始時間、跳過輪空日", () => {
    // 2026-11-06 是週五
    const at = (iso: string) => nextNotifyInstant([5], [], "12:30", new Date(iso))?.toISOString();
    expect(at("2026-11-06T04:00:00+08:00")).toBe("2026-11-06T04:30:00.000Z");
    expect(at("2026-11-06T13:00:00+08:00")).toBe("2026-11-13T04:30:00.000Z");
    expect(nextNotifyInstant([5], ["2026-11-06"], "12:30", new Date("2026-11-06T04:00:00+08:00"))?.toISOString()).toBe("2026-11-13T04:30:00.000Z");
    expect(nextNotifyInstant([], [], "12:30")).toBeNull();
  });
});
