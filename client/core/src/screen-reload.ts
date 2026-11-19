// ゲーム画面の読み込みに失敗したときの自動の再読み込み（基本設計/02の「ゲーム画面の読み込み」）。
//
// 動的importは一度失敗すると、ページを読み直すまで同じURLを取りに行かずに失敗を返す
// （HTMLのモジュールマップが失敗を覚える。実測で再試行は効かなかった）。サーバの再起動中や
// デプロイ直後の失敗から戻るには、ページを再読み込みするしかない。再接続の秘密値は
// sessionStorage に残るため、再読み込みしても同じ席に戻れる。
//
// 再読み込みを繰り返し続けないよう、直前の自動の再読み込みから一定時間内の失敗では
// 自動で読み直さず、画面のボタンに委ねる。

const STORAGE_KEY = "beb-party:screen-reload-at";

/** この時間内に2回目の失敗が起きたら、自動では再読み込みしない */
export const AUTO_RELOAD_COOLDOWN_MS = 30_000;

/** 再読み込みまでの待ち時間。サーバの再起動が終わるのを少し待つ */
export const AUTO_RELOAD_DELAY_MS = 1_500;

/** 自動で再読み込みしてよいか。直前の自動の再読み込みの時刻（epoch ms）から判断する */
export function canAutoReload(now: number, lastReloadAt: number | null): boolean {
  return lastReloadAt === null || now - lastReloadAt >= AUTO_RELOAD_COOLDOWN_MS;
}

function readLastReloadAt(): number | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const value = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * 自動の再読み込みを予約する。予約したら true、繰り返しを避けて見送ったら false を返す。
 * false のとき、呼び出し側は再読み込みのボタンを出す
 */
export function scheduleScreenReload(now: number = Date.now()): boolean {
  if (!canAutoReload(now, readLastReloadAt())) {
    return false;
  }
  try {
    sessionStorage.setItem(STORAGE_KEY, String(now));
  } catch {
    // 保存できない環境では繰り返しを止められないため、自動では読み直さない
    return false;
  }
  setTimeout(() => location.reload(), AUTO_RELOAD_DELAY_MS);
  return true;
}
