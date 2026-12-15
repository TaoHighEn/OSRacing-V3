import { describe, expect, it } from "vitest";
import { formatRating, normalizeName, resolveRating, type Candidate } from "./resolve";

const phx = (id: string, rating: number | null, ppd: number | null = 30, mpr: number | null = 3): Candidate => ({
  source: "phoenix", id, name: "王小明", rating, ppd, mpr,
});
const pd = (id: string, rating: number | null, ppd: number | null = 30, mpr: number | null = 3): Candidate => ({
  source: "pdarts", id, name: "王小明", rating, ppd, mpr,
});

describe("resolveRating", () => {
  it("鳳凰唯一 → 用鳳凰 General Rating，即使 pdarts 比較高", () => {
    const r = resolveRating([phx("1", 16.64)], [pd("PD-1", 18)]);
    expect(r).toMatchObject({ status: "found", source: "phoenix", rating: 16.64, id: "1" });
  });

  it("鳳凰查無 → pdarts 唯一補上", () => {
    expect(resolveRating([], [pd("PD-1", 12.3)])).toMatchObject({ status: "found", source: "pdarts", rating: 12.3 });
  });

  it("鳳凰唯一但沒有 General Rating → pdarts 補", () => {
    expect(resolveRating([phx("1", null)], [pd("PD-1", 9)])).toMatchObject({ status: "found", source: "pdarts", rating: 9 });
  });

  it("都查不到 → not_found", () => {
    expect(resolveRating([], []).status).toBe("not_found");
    expect(resolveRating([phx("1", null)], []).status).toBe("not_found");
  });

  it("鳳凰重名、pdarts 唯一 → 以成績對出鳳凰的同一人（容許匯入落差）", () => {
    const r = resolveRating(
      [phx("1", 25.02, 41.56, 5.15), phx("2", 14.5, 24.89, 2.87)],
      [pd("PD-1", 26.1, 41.77, 5.0)],
    );
    expect(r).toMatchObject({ status: "found", source: "phoenix", id: "1", rating: 25.02 });
  });

  it("鳳凰重名、pdarts 唯一但對不到 → 用 pdarts 唯一的資料", () => {
    const r = resolveRating([phx("1", 20, 35, 4), phx("2", 10, 20, 2)], [pd("PD-1", 15, 28, 3)]);
    expect(r).toMatchObject({ status: "found", source: "pdarts", rating: 15 });
  });

  it("鳳凰重名、成績同時對到兩位 → 不猜，改用 pdarts 唯一的資料", () => {
    const r = resolveRating([phx("1", 20, 30, 3), phx("2", 19, 30.5, 3.1)], [pd("PD-1", 18, 30.2, 3)]);
    expect(r).toMatchObject({ status: "found", source: "pdarts" });
  });

  it("兩邊都重名 → ambiguous", () => {
    const r = resolveRating([phx("1", 20), phx("2", 10)], [pd("PD-1", 20), pd("PD-2", 10)]);
    expect(r.status).toBe("ambiguous");
  });

  it("鳳凰重名、pdarts 查無 → ambiguous", () => {
    expect(resolveRating([phx("1", 20), phx("2", 10)], []).status).toBe("ambiguous");
  });

  it("鳳凰唯一（無 General Rating）、pdarts 重名 → 以成績對出 pdarts 的同一人", () => {
    const r = resolveRating([phx("1", null, 33, 3.5)], [pd("PD-1", 21, 33.2, 3.4), pd("PD-2", 11, 22, 2)]);
    expect(r).toMatchObject({ status: "found", source: "pdarts", id: "PD-1", rating: 21 });
  });

  it("鳳凰查無、pdarts 重名 → ambiguous", () => {
    expect(resolveRating([], [pd("PD-1", 21), pd("PD-2", 11)]).status).toBe("ambiguous");
  });

  it("PPD 為 0（沒有聯賽成績）不拿來比對", () => {
    const r = resolveRating([phx("1", 7.61, 0, 0), phx("2", 18, 35, 4)], [pd("PD-1", 0.5, 0, 0)]);
    expect(r).toMatchObject({ status: "found", source: "pdarts" });
  });
});

describe("helpers", () => {
  it("姓名比對忽略空白與全半形", () => {
    expect(normalizeName(" 謝 嘉恩 ")).toBe("謝嘉恩");
    expect(normalizeName("ＡＢＣ")).toBe("ABC");
  });
  it("等級存兩位小數", () => {
    expect(formatRating(16.6)).toBe("16.60");
  });
});

describe("pdarts 連線設定", async () => {
  const { extractConfig, validConfig } = await import("./pdarts");
  const jwt = (payload: object) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
  const REF = "pztnuadvuspyjvvhxpbo";

  it("只接受同一個專案的 anon 金鑰", () => {
    expect(validConfig(`https://${REF}.supabase.co`, jwt({ role: "anon", ref: REF }))).toBe(true);
    expect(validConfig(`https://${REF}.supabase.co`, jwt({ role: "service_role", ref: REF }))).toBe(false);
    expect(validConfig(`https://${REF}.supabase.co`, jwt({ role: "anon", ref: "other" }))).toBe(false);
    expect(validConfig("https://example.com", jwt({ role: "anon", ref: REF }))).toBe(false);
    expect(validConfig(`https://${REF}.supabase.co`, "not-a-jwt")).toBe(false);
  });

  it("從網頁程式找出位址與金鑰", () => {
    const key = jwt({ role: "anon", ref: REF });
    expect(extractConfig(`x="https://${REF}.supabase.co";y="${jwt({ role: "anon", ref: "zzzzzzzzzzzzzzzzzzzz" })}";z="${key}"`)).toEqual({
      url: `https://${REF}.supabase.co`,
      key,
    });
    expect(extractConfig("no config here")).toBeNull();
  });
});
