// 自動の再読み込みの判断。失敗のたびに読み直し続けること（再読み込みの無限ループ）と、
// 一度も自動で読み直さないこと（画面が止まったまま）の両方を検出する
import { describe, expect, it } from "vitest";
import { AUTO_RELOAD_COOLDOWN_MS, canAutoReload } from "./screen-reload";

describe("canAutoReload", () => {
  it("まだ自動で読み直していなければ読み直す", () => {
    expect(canAutoReload(1_000_000, null)).toBe(true);
  });

  it("直前の自動の再読み込みから一定時間内なら読み直さない", () => {
    expect(canAutoReload(1_000_000, 1_000_000 - AUTO_RELOAD_COOLDOWN_MS + 1)).toBe(false);
  });

  it("一定時間が過ぎていれば再び読み直す", () => {
    expect(canAutoReload(1_000_000, 1_000_000 - AUTO_RELOAD_COOLDOWN_MS)).toBe(true);
  });
});
