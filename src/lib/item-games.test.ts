import { describe, expect, it } from "vitest";
import { gameLabel, gameNoLabel, gameStates, isZeroOne, itemAutoName, itemWinner, winsNeeded } from "./item-games";

describe("一局的場次", () => {
  it("局名：一般場次用「＋」連起來，加賽不列入；雪分標在名稱旁", () => {
    expect(itemAutoName([{ name: "501", xuefen: false }])).toBe("501");
    expect(itemAutoName([{ name: "701", xuefen: true }, { name: "Cricket", xuefen: false }, { name: "Cricket", xuefen: false }])).toBe("701（雪分）＋Cricket");
    expect(gameLabel({ name: "701", xuefen: true })).toBe("701（雪分）");
    expect([1, 2, 3].map((n) => gameNoLabel(3, n))).toEqual(["第 1 場", "第 2 場", "加賽"]);
  });

  it("雪分只適用 01 遊戲", () => {
    expect(isZeroOne({ scoring: "countdown", base_score: 701 })).toBe(true);
    expect(isZeroOne({ scoring: "marks", base_score: 0 })).toBe(false);
    expect(isZeroOne({ scoring: "countup", base_score: 0 })).toBe(false);
    expect(isZeroOne({ scoring: "countdown", base_score: 0 })).toBe(false); // Fun Game
  });

  it("贏得一局需要的場數：1 場贏 1、三戰兩勝贏 2", () => {
    expect([winsNeeded(1), winsNeeded(3)]).toEqual([1, 2]);
  });

  it("一場：登記後就分出勝負", () => {
    expect(gameStates(1, [null])).toEqual(["open"]);
    expect(itemWinner(1, ["A"])).toBe("A");
    expect(itemWinner(1, [null])).toBeNull();
  });

  it("三戰兩勝：前兩場同一隊贏就不用加賽", () => {
    expect(gameStates(3, [null, null, null])).toEqual(["open", "open", "waiting"]);
    expect(gameStates(3, ["A", null, null])).toEqual(["done", "open", "waiting"]);
    expect(gameStates(3, ["A", "A", null])).toEqual(["done", "done", "skipped"]);
    expect(itemWinner(3, ["A", "A", null])).toBe("A");
    expect(itemWinner(3, ["A", null, null])).toBeNull();
  });

  it("三戰兩勝：1:1 時加賽決定勝負；不需要的加賽結果不列入", () => {
    expect(gameStates(3, ["A", "B", null])).toEqual(["done", "done", "open"]);
    expect(itemWinner(3, ["A", "B", null])).toBeNull();
    expect(itemWinner(3, ["A", "B", "B"])).toBe("B");
    expect(gameStates(3, ["A", "A", "B"])).toEqual(["done", "done", "skipped"]);
    expect(itemWinner(3, ["A", "A", "B"])).toBe("A");
  });
});
