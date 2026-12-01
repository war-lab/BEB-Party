// ゲーム画面の読み込みの失敗からの回復（基本設計/02の「ゲーム画面の読み込み」）。
//
// 開始の瞬間にサーバが再起動していると、ゲーム画面のチャンクの読み込みが失敗する。
// 失敗を捨てていたため、画面が「しばらくお待ちください」のまま戻らなかった（全件実行の E2E で
// wrangler dev の再起動と重なったテストが落ちた。本番でもデプロイ直後に起こりうる）。
// 動的importは失敗を覚えて再試行が効かないため（実測）、失敗したら自動でページを読み直す。
// 一時的な失敗は自動の再読み込みで回復し、続けて失敗したら再読み込みのボタンを出して、押せば戻れることを確かめる。
import { expect, test, type Page } from "@playwright/test";
import { openTable } from "./support/room";

/**
 * ゲーム画面のチャンクの読み込みを止める仕掛け。
 *
 * arm() より前に読み込んだJS（アプリ本体とロビーのチャンク）は止めない。止めると再読み込みの後に
 * アプリ本体まで読めず、画面そのものが出なくなる。実際のデプロイでも、新しい本体は読めて古い画面の
 * チャンクだけが失敗する。arm() 以降に初めて要求されたJSだけを、指定の回数だけ失敗させる
 */
async function installJsFailure(page: Page): Promise<{ arm: (times: number) => void }> {
  // 仕掛けはページを開いた後に入れるため、それまでに読み込んだJSは読み込みの記録から拾う
  const loaded = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => /\/assets\/[^/]+\.js$/.test(new URL(name).pathname)),
  );
  const seen = new Set<string>(loaded);
  let armed = false;
  let remaining = 0;
  await page.route("**/assets/*.js", (route) => {
    const url = route.request().url();
    if (!armed) {
      seen.add(url);
      return route.continue();
    }
    if (!seen.has(url) && remaining > 0) {
      remaining -= 1;
      return route.abort("internetdisconnected");
    }
    return route.continue();
  });
  return {
    arm: (times) => {
      armed = true;
      remaining = times;
    },
  };
}

async function startDontSayIt(host: Page): Promise<void> {
  await host.click(".title-card:has-text(\"DON'T SAY IT\")");
  await host.click(".content-chip:has-text('Famous Figures')");
  await host.click(".beb-btn:has-text('ゲームスタート')");
}

test("ゲーム画面の読み込みに一度失敗しても、自動で読み直して同じ席に戻る", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const table = await openTable(browser, baseURL!, [3, 3, 3], { testTitle: test.info().title });
  try {
    const host = table.pages[0]!;
    const failure = await installJsFailure(host);
    failure.arm(1);
    await startDontSayIt(host);
    await expect(host.locator(".roles")).toBeVisible({ timeout: 15_000 });
    await expect(host.locator("[data-testid='screen-load-failed']")).toHaveCount(0);
  } finally {
    await table.close();
  }
});

test("読み込みが失敗し続けたら再読み込みを促し、押せばゲームに戻れる", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const table = await openTable(browser, baseURL!, [3, 3, 3], { testTitle: test.info().title });
  try {
    const host = table.pages[0]!;
    const failure = await installJsFailure(host);
    // 自動の再読み込みの後も失敗させる。30秒以内の2回目の失敗では自動で読み直さず、ボタンを出す
    failure.arm(1000);
    await startDontSayIt(host);
    await expect(host.locator("[data-testid='screen-load-failed']")).toBeVisible({ timeout: 20_000 });

    failure.arm(0);
    await host.click(".beb-btn:has-text('再読み込み')");
    // 再読み込み後は sessionStorage の再接続の秘密値で同じ席に戻る
    await expect(host.locator(".roles")).toBeVisible({ timeout: 15_000 });
  } finally {
    await table.close();
  }
});
