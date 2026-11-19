<script lang="ts">
  import type { Component } from "svelte";
  import { serverState } from "./stores/server-state.svelte";
  import { ui } from "./stores/ui.svelte";
  import { connect, disconnect, enterBackstage, spectate, storedIdentity } from "./connection";
  import { scheduleScreenReload } from "./screen-reload";
  import BackstageView from "./components/BackstageView.svelte";
  import ConnectionBanner from "./components/ConnectionBanner.svelte";
  import Home from "./components/Home.svelte";
  import HostView from "./components/HostView.svelte";
  import HowToPlay from "./components/HowToPlay.svelte";
  import Lobby from "./components/Lobby.svelte";
  import LicenseNotice from "./components/LicenseNotice.svelte";
  import UnknownStage from "./components/UnknownStage.svelte";

  let showLicense = $state(false);
  let showHowToPlay = $state(false);
  // 開く遊び方のゲーム。nullなら利用者が選ぶ（ホーム・ゲーム未選択のロビー）
  let howToPlayGameId = $state<string | null>(null);

  function openHowToPlay(gameId: string | null): void {
    howToPlayGameId = gameId;
    showHowToPlay = true;
  }

  // client/appがgameId→画面ローダーのテーブルを組み立てて渡す。client/coreはここに何が
  // 登録されているかを知らない（基本設計/07、ADR-0009）
  interface Props {
    gameScreens: Record<string, () => Promise<{ default: Component }>>;
    gameGuides: Record<string, () => Promise<{ default: Component }>>;
    gameStageLabels: Record<string, () => Promise<{ default: Record<string, string> }>>;
  }
  let { gameScreens, gameGuides, gameStageLabels }: Props = $props();

  let code = $state<string | null>(null);
  // URLに部屋コードがあるが、その部屋で名乗った記録が無い場合にホームへ渡す（QR・共有リンクからの初回）
  let pendingCode = $state<string | null>(null);
  let gameScreen = $state<Component | null>(null);

  function enterRoom(newCode: string): void {
    code = newCode;
    history.pushState({}, "", `/room/${newCode}`);
  }

  function leaveRoom(): void {
    disconnect();
    code = null;
    history.pushState({}, "", "/");
  }

  // ホスト画面(?mode=host)は参加者ではなく観戦ソケットとして入る（基本設計/02の表示モード）。
  // 実際にspectate()で入ったときだけ真にする。部屋コードを含まないURL(/?mode=host)は
  // 通常のホーム→join導線になるため、ホスト画面を描くと参加者の席を占有したまま
  // 操作できない画面を出すことになる
  const wantsHostMode = new URLSearchParams(location.search).get("mode") === "host";
  let hostMode = $state(false);

  // 裏画面(?mode=backstage)は主催者がペアを指定する画面。どこからもリンクしない（ADR-0035）。
  // ホスト画面と同じく、部屋コードを含むURLで実際に入ったときだけ真にする
  const wantsBackstageMode = new URLSearchParams(location.search).get("mode") === "backstage";
  let backstageMode = $state(false);

  // マウント時にURL(/room/:code)を読み、リロード・タブ復帰でもロビーへ自動復帰する。
  // reconnectTokenがsessionStorageにあれば、サーバは名前・レベルの送信値を無視して既存プレイヤーとして扱う。
  // $effectは追跡対象の$stateを読まないため、Svelteのスケジューラが後続のflushで再実行することがあり
  // (enterRoom→history.pushState後に実際に再実行され、connect()が二重に呼ばれることを実測した)、
  // 「マウント時に1回だけ」という意図には$effectではなくスクリプトトップレベルの一度きりの実行を使う
  const initialMatch = /^\/room\/([A-Z0-9]{4})$/.exec(location.pathname);
  if (initialMatch?.[1]) {
    const restoredCode = initialMatch[1];
    code = restoredCode;
    if (wantsHostMode) {
      hostMode = true;
      spectate(restoredCode);
    } else if (wantsBackstageMode) {
      backstageMode = true;
      enterBackstage(restoredCode);
    } else {
      const identity = storedIdentity(restoredCode);
      // 外された部屋の記録では自動接続しない。ホームで本人に入り直すかを選ばせる（ADR-0028）
      if (identity && !identity.kicked) {
        connect(restoredCode, identity.name, identity.level, identity.icon);
      } else {
        // 名前とレベルを申告してから参加させる。空名・レベル1固定の席を作らない
        code = null;
        pendingCode = restoredCode;
      }
    }
  }

  // ホストに外されたら、部屋コードを入れたホームへ戻す。入り直すかは本人が決める（ADR-0028）
  $effect(() => {
    if (ui.lastErrorCode === "kicked" && code && !hostMode && !backstageMode) {
      pendingCode = code;
      code = null;
      // 履歴を置き換える。pushStateだと戻るボタンで /room/CODE に戻り、リロードで自動接続が走る
      history.replaceState({}, "", "/");
    }
  });

  // ゲーム画面の読み込みに失敗したか。失敗したら再読み込みを促す（UnknownStage）
  let gameScreenFailed = $state(false);
  // 表示中（または読み込み中）の画面のgameId。stateを受けるたびに読み直さないよう、変わったときだけ読む。
  // 描画に使わないため $state にしない
  let screenGameId: string | null = null;

  $effect(() => {
    const room = serverState.room;
    const gameId =
      room?.gameId && (room.lifecycle === "playing" || room.lifecycle === "finished") ? room.gameId : null;
    if (gameId === screenGameId) {
      return;
    }
    screenGameId = gameId;
    gameScreen = null;
    gameScreenFailed = false;
    const loader = gameId ? gameScreens[gameId] : undefined;
    if (!gameId || !loader) {
      return;
    }
    // 失敗を捨てると「しばらくお待ちください」のまま戻らない。動的importは失敗を覚えて再試行が効かないため、
    // 自動でページを読み直す。続けて失敗したら自動では読み直さず、ボタンを出す（screen-reload.ts）
    loader()
      .then((mod) => {
        if (screenGameId === gameId) {
          gameScreen = mod.default;
        }
      })
      .catch(() => {
        if (screenGameId === gameId && !scheduleScreenReload()) {
          gameScreenFailed = true;
        }
      });
  });

  const room = $derived(serverState.room);
</script>

<ConnectionBanner />

{#if hostMode && code}
  <HostView {code} {gameStageLabels} />
{:else if backstageMode && code}
  <BackstageView {code} />
{:else if !code}
  <Home onEnter={enterRoom} initialCode={pendingCode} />
{:else if !room || room.lifecycle === "lobby"}
  <Lobby {code} onShowGuide={(gameId) => openHowToPlay(gameId)} />
{:else if gameScreen}
  {@const Screen = gameScreen}
  <Screen {room} onLeave={leaveRoom} />
{:else}
  <UnknownStage failed={gameScreenFailed} />
{/if}

<!-- ホスト画面と裏画面はフッターの操作を出さない。書体の表記は画面内に静的に置く（基本設計/02） -->
{#if !hostMode && !backstageMode}
  <footer class="license-footer">
    <!-- 遊び方はどの画面からも開ける。プレイ中はそのゲームの説明を直接出す（基本設計/02） -->
    <button class="license-link" onclick={() => openHowToPlay(room?.gameId ?? null)}>遊び方</button>
    <button class="license-link" onclick={() => (showLicense = true)}>書体のライセンス表記</button>
  </footer>
{/if}

{#if showHowToPlay}
  <HowToPlay {gameGuides} gameId={howToPlayGameId} onClose={() => (showHowToPlay = false)} />
{/if}

{#if showLicense}
  <LicenseNotice onClose={() => (showLicense = false)} />
{/if}

<style>
  /* 画面下端に固定する。各画面はcalc(... + var(--footer-clearance))で余白を空け、
     主要ボタンと重ならないようにしている */
  .license-footer {
    position: fixed;
    bottom: 0;
    right: 0;
    padding: 0.4rem 0.6rem;
    z-index: 900;
    display: flex;
    gap: 0.5rem;
  }
  .license-link {
    /* 背景色が画面ごとに違うため、リンク側に下地を持たせて可読性を保つ */
    background: rgba(247, 248, 253, 0.92);
    border: 1px solid rgba(22, 27, 51, 0.25);
    border-radius: var(--radius-button, 999px);
    color: var(--ink, #161b33);
    padding: 0.2rem 0.7rem;
    font-family: var(--font-heading, sans-serif);
    font-size: 0.72rem;
    cursor: pointer;
  }
  .license-link:hover,
  .license-link:focus-visible {
    background: var(--panel, #f7f8fd);
  }
</style>
