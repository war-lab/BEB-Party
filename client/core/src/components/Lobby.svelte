<!-- ロビー。キャラクターセレクト風のグリッドとタイトルカード（ビジュアルデザイン.mdのモック） -->
<script lang="ts">
  import { GAME_TAG_LABELS, type GameSummary, type Player } from "@beb/shared-core";
  import { serverState } from "../stores/server-state.svelte";
  import { ui } from "../stores/ui.svelte";
  import { sendCommon } from "../connection";
  import { formatPlayerCount, orderGamesByPlayerCount } from "../game-order";
  import ParticipantTile from "./ParticipantTile.svelte";

  interface Props {
    code: string;
    /** ゲームごとの遊び方を開く。どのゲームかは選択カードが決める */
  onShowGuide: (gameId: string) => void;
}
  let { code, onShowGuide }: Props = $props();

  let catalog = $state<GameSummary[]>([]);
  let qrSvg = $state<string | null>(null);
  // ゲーム固有の設定名を共通コアが持たない。カタログが配る記述子から組み立てる（不変条件4）
  // 値の型は記述子ごとに違う（numberは秒数、selectはゲームモジュールが決めた文字列）
  let settings = $state<Record<string, number | string>>({});
  let showQr = $state(false);

  $effect(() => {
    fetch("/api/catalog")
      .then((response) => response.json())
      .then((body: { games: GameSummary[] }) => {
        catalog = body.games;
      })
      .catch(() => {
        catalog = [];
      });
  });

  $effect(() => {
    // ロビー画面からのみ動的importする。初回ロードのバンドルにuqrを含めない（基本設計/02_クライアント.md）
    import("uqr").then(({ renderSVG }) => {
      qrSvg = renderSVG(`${location.origin}/room/${code}`);
    });
  });

  const room = $derived(serverState.room);
  const isHost = $derived(room?.players.find((p) => p.id === ui.myPlayerId)?.isHost ?? false);
  const selectedGame = $derived(catalog.find((game) => game.id === room?.gameId));
  const contents = $derived(selectedGame?.contents ?? []);
  // 参加者タイルの枠数。選択中のゲームの上限、未選択ならカタログ内の上限の最大値とする。
  // サーバのroomCapacityと同じ決め方であり、入室できる人数と枠の数をそろえる（ADR-0033）
  const capacity = $derived(
    selectedGame?.playerCount[1] ?? catalog.reduce((max, game) => Math.max(max, game.playerCount[1]), 0),
  );
  const emptySlots = $derived(Math.max(0, capacity - (room?.players.length ?? 0)));
  const orderedGames = $derived(orderGamesByPlayerCount(catalog, room?.players.length ?? 0));

  function selectGame(gameId: string): void {
    lastSent = null;
    sendCommon({ type: "selectGame", gameId });
  }

  // 直前に設定を組んだゲーム。$stateにしない（この$effectが自分の書き込みで再実行されるのを避ける）
  let appliedGameId: string | null = null;

  // 選択中のゲームが変わったときだけ、そのゲームの既定値で設定を組み直す。
  // 前のゲームのキーを残すと、受け取らない側のvalidateSettingsへ無関係な値が流れる。
  //
  // gameIdの一致で打ち切るのは、serverStateがstate受信のたびにroomをオブジェクトごと
  // 差し替えるためである。roomの参照だけを見ると、入室や準備完了の受信でも再実行され、
  // ホストが入力した値が既定値へ戻る
  $effect(() => {
    const game = catalog.find((entry) => entry.id === room?.gameId);
    const gameId = game?.id ?? null;
    if (gameId === appliedGameId) {
      return;
    }
    appliedGameId = gameId;
    settings = Object.fromEntries((game?.settingsFields ?? []).map((field) => [field.key, field.default]));
  });

  // コンテンツと設定は同じconfigureで送る。コンテンツ未選択のstartはサーバが拒否する（基本設計/01）
  // settingsの中身は解釈せずそのまま渡す。受理の可否はサーバが決める（ADR-0012）
  function configure(id: string): void {
    lastSent = null;
    sendCommon({ type: "configure", contentId: id, settings: { ...settings } });
  }

  /**
   * 入力された値を控えて送り直す。
   *
   * 数値にならない入力は無視する。空欄は0として送られ、サーバのvalidateSettingsが拒否する
   */
  /** 選択肢の設定を控えて送り直す。値の意味は解釈せず、ゲームモジュールが決めた文字列を渡す */
  function selectSetting(key: string, value: string): void {
    settings = { ...settings, [key]: value };
    reconfigure();
  }

  function updateSetting(key: string, raw: string): void {
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      return;
    }
    settings = { ...settings, [key]: value };
    reconfigure();
  }

  // 設定だけを変えるときは、サーバが持っているコンテンツ選択をそのまま送り直す。
  // クライアント側の控えを条件にすると、リロードやホスト移譲のあとに送信されなくなる
  function reconfigure(): void {
    if (room?.contentId) {
      configure(room.contentId);
    }
  }

  // ゲームを選んだ直後は先頭のコンテンツ（おまかせ）を既定にする。
  // ホストが事件を選ばなくても始められるようにするため。別のものを選べば上書きされる
  $effect(() => {
    if (isHost && room?.gameId && room.contentId === undefined && contents.length > 0) {
      configure(contents[0]!.id);
    }
  });

  /**
   * 開始できない理由。押せない・押しても始まらない場合に何を直せばよいかを1行で出す。
   *
   * 3つの経路がいずれも黙って失敗していた。ボタンの無効化条件がコンテンツ選択だけだったため、
   * 人数が範囲外でも押せてサーバが拒否するだけになり、未接続では送信そのものが捨てられていた。
   * 判定に使う人数の範囲とコンテンツの有無は、サーバの handleStart と同じカタログ由来の値である。
   */
  const startBlocker = $derived.by(() => {
    if (ui.connectionStatus !== "connected") {
      return "接続が戻るまで待ってください";
    }
    if (!room?.gameId) {
      return "遊ぶゲームを選んでください";
    }
    if (contents.length > 0 && room?.contentId === undefined) {
      return "選択がサーバに届いていません。上の一覧からもう一度選んでください";
    }
    const range = selectedGame?.playerCount;
    const count = room?.players.length ?? 0;
    if (range && count < range[0]) {
      return `あと${range[0] - count}人必要です（いま${count}人、${formatPlayerCount(range)}で遊べます）`;
    }
    if (range && count > range[1]) {
      return `${range[1]}人までで遊べます（いま${count}人）`;
    }
    return null;
  });

  /** サーバが開始を断ったときの理由。押した時点で消し、返ってきたものだけを出す */
  const START_ERRORS: Record<string, string> = {
    player_count_mismatch: "人数が範囲外のため、サーバが開始を断りました",
    invalid_payload: "選択が確定していないため、サーバが開始を断りました",
    unknown_game: "ゲームが選ばれていないため、サーバが開始を断りました",
    not_host: "ホストではないため開始できません",
    invalid_lifecycle: "すでに始まっています",
    rate_limited: "操作が多すぎます。少し待ってからもう一度押してください",
  };
  // サーバの拒否は直前に送った操作の結果として読む。外す操作の拒否（invalid_payload 等）を開始の理由として出さない
  let lastSent = $state<"start" | "kick" | null>(null);
  const serverError = $derived(
    lastSent === "start" && ui.lastErrorCode ? (START_ERRORS[ui.lastErrorCode] ?? null) : null,
  );
  let sendError = $state<string | null>(null);

  const KICK_ERRORS: Record<string, string> = {
    invalid_payload: "その人は戻ってきたため、外しませんでした",
    not_host: "ホストではないため外せません",
    invalid_lifecycle: "ゲームが始まったため外せません",
    rate_limited: "操作が多すぎます。少し待ってからもう一度押してください",
  };
  let kickSendError = $state<string | null>(null);
  // 「接続が戻っていない」は接続が戻った時点で古くなる。次に押すまで残さない
  $effect(() => {
    if (ui.connectionStatus === "connected") {
      kickSendError = null;
    }
  });
  const kickNote = $derived(
    kickSendError ?? (lastSent === "kick" && ui.lastErrorCode ? (KICK_ERRORS[ui.lastErrorCode] ?? null) : null),
  );

  /** 外せるのは切断中の他人の席だけ。サーバも同じ条件で検証する（ADR-0028） */
  function canKick(player: Player): boolean {
    return isHost && !player.connected && player.id !== ui.myPlayerId;
  }

  function kick(playerId: string): void {
    ui.lastErrorCode = null;
    lastSent = "kick";
    kickSendError = sendCommon({ type: "kick", playerId })
      ? null
      : "接続が戻っていないため送れませんでした。戻ったらもう一度押してください";
  }

  // 出す順は「いま直せること」が先。サーバの拒否と送信の失敗はその後に残る
  const startNote = $derived(startBlocker ?? sendError ?? serverError);

  function start(): void {
    // 前回の拒否を残さない。押し直したことが分かるようにする
    ui.lastErrorCode = null;
    sendError = null;
    lastSent = "start";
    if (!sendCommon({ type: "start" })) {
      sendError = "接続が戻っていないため送れませんでした。戻ったらもう一度押してください";
    }
  }
</script>

<main class="lobby">
  <div class="room-chip">
    <span class="lbl">ROOM CODE</span>
    <span class="code">{code}</span>
    <button class="qr-toggle" onclick={() => (showQr = !showQr)}>{showQr ? "とじる" : "QR"}</button>
  </div>

  {#if showQr && qrSvg}
    <div class="qr-panel">
      <!-- uqrのrenderSVGが自室コードURLから生成したSVGであり、外部・ユーザー入力は含まれない -->
      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
      {@html qrSvg}
      <p>このコードで参加: <strong>{code}</strong></p>
    </div>
  {/if}

  <section class="roster" aria-label="参加者">
    {#each room?.players ?? [] as player (player.id)}
      <ParticipantTile {player} onKick={canKick(player) ? () => kick(player.id) : undefined} />
    {/each}
    {#each Array.from({ length: emptySlots }, (_, index) => index) as slot (slot)}
      <div class="beb-tile empty">待機中…</div>
    {/each}
  </section>
  {#if kickNote}
    <p class="kick-note" role="status" data-testid="kick-note">{kickNote}</p>
  {/if}

  {#if isHost}
    <section class="host-controls">
      <h2>ゲームを選ぶ</h2>
      <ul class="title-cards">
        {#each orderedGames as { game, playable } (game.id)}
          <li>
            <div class="title-card-row">
            <!-- 人数外でも選択はできる。人が揃う前にゲームを決めて呼び込めるようにし、開始だけをstartBlockerで止める（ADR-0026） -->
            <button
              class="title-card"
              class:selected={room?.gameId === game.id}
              class:unplayable={!playable}
              data-playable={playable}
              onclick={() => selectGame(game.id)}
            >
              <span class="title-card-emblem">
                <span class="title-card-icon" aria-hidden="true">{game.icon}</span>
                <span class="title-card-meta" data-testid="player-count">{formatPlayerCount(game.playerCount)}</span>
              </span>
              <span class="title-card-body">
                <span class="title-card-name">{game.title}</span>
                <!-- 遊び方の形を一覧で見分けられるようにする。並びはカタログが決めている（基本設計/02、05） -->
                <span class="title-card-tags">
                  {#each game.tags as tag (tag)}
                    <span class="game-tag" data-testid="game-tag" data-tag={tag}>{GAME_TAG_LABELS[tag]}</span>
                  {/each}
                </span>
                <span class="title-card-tagline">{game.tagline}</span>
                {#if !playable}
                  <span class="visually-hidden">いまの人数では遊べません</span>
                {/if}
              </span>
              <span class="title-card-check" aria-hidden="true">✓</span>
            </button>
            <button
              class="title-card-guide"
              data-testid="game-guide"
              onclick={() => onShowGuide(game.id)}
              aria-label={`${game.title}の遊び方`}
            >
              遊び方
            </button>
            </div>
          </li>
        {/each}
      </ul>

      {#if room?.gameId}
        <h2>{selectedGame?.contentLabelJa ?? "コンテンツを選ぶ"}</h2>
        <ul class="content-chips">
          {#each contents as content (content.id)}
            <li>
              <button
                class="content-chip"
                class:selected={room?.contentId === content.id}
                onclick={() => configure(content.id)}
              >
                {content.title}
              </button>
            </li>
          {/each}
        </ul>

        {#each selectedGame?.settingsFields ?? [] as field (field.key)}
          {#if field.type === "select"}
            <!-- コンテンツ選択と同じ見出し・チップにする（ビジュアルデザイン.mdのゲーム選択カード） -->
            <h2>{field.labelJa}</h2>
            <ul class="content-chips">
              {#each field.options as option (option.value)}
                <li>
                  <button
                    class="content-chip"
                    class:selected={(settings[field.key] ?? field.default) === option.value}
                    onclick={() => selectSetting(field.key, option.value)}
                  >
                    {option.labelJa}
                  </button>
                </li>
              {/each}
            </ul>
          {:else}
            <label class="seconds">
              <span class="seconds-label">{field.labelJa}</span>
              <input
                type="number"
                value={settings[field.key] ?? field.default}
                min={field.min}
                max={field.max}
                step={field.step}
                onchange={(event) => updateSetting(field.key, event.currentTarget.value)}
              />
            </label>
          {/if}
        {/each}

        <button
          class="beb-btn yellow"
          data-testid="start"
          onclick={start}
          disabled={startBlocker !== null}
          aria-describedby={startNote ? "start-note" : undefined}
        >
          <span>ゲームスタート</span>
        </button>
        {#if startNote}
          <p class="start-note" id="start-note" data-testid="start-note" role="status">{startNote}</p>
        {/if}
      {/if}
    </section>
  {:else}
    <p class="waiting-note">ホストが始めるのを待っています…</p>
  {/if}
</main>

<style>
  .lobby {
    min-height: 100vh;
    background: linear-gradient(180deg, #63d2ff, #2fa6ee);
    color: #fff;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 1.1rem 1rem calc(1rem + var(--footer-clearance));
  }

  .room-chip {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    background: var(--ink);
    border-radius: var(--radius-tile);
    padding: 0.55rem 0.85rem;
    box-shadow: var(--shadow-hard);
  }
  .room-chip .lbl {
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    font-size: 0.68rem;
    color: var(--mist);
    letter-spacing: 0.1em;
  }
  .room-chip .code {
    font-family: var(--font-display);
    font-size: 1.35rem;
    color: var(--yellow);
    letter-spacing: 0.14em;
  }
  .qr-toggle {
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    font-size: 0.7rem;
    color: var(--ink);
    background: var(--yellow);
    border: none;
    border-radius: var(--radius-button);
    padding: 0.2rem 0.7rem;
    cursor: pointer;
  }

  .qr-panel {
    background: var(--panel);
    color: var(--ink);
    border-radius: var(--radius-card);
    border: var(--outline-width) solid var(--ink);
    box-shadow: var(--shadow-hard);
    padding: 0.75rem;
    text-align: center;
    max-width: 15rem;
    align-self: center;
  }
  .qr-panel p {
    margin: 0.4rem 0 0;
    font-size: 0.8rem;
  }

  .kick-note {
    margin: 0;
    font-size: 0.78rem;
    color: var(--ink);
    background: rgba(255, 255, 255, 0.85);
    border-radius: var(--radius-tile);
    padding: 0.3rem 0.7rem;
  }

  .roster {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.55rem;
  }

  h2 {
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    font-size: 0.82rem;
    letter-spacing: 0.06em;
    color: var(--ink);
    background: var(--yellow);
    border-radius: var(--radius-button);
    padding: 0.1rem 0.7rem;
    align-self: flex-start;
    margin: 0.6rem 0 0.4rem;
  }

  /* 選択UIは参加者一覧の直下から始め、主要ボタンだけを画面下端へ寄せる。
     ブロックごと下げると、ゲームが1本のときに選択UIが画面の底に取り残される */
  .host-controls {
    display: flex;
    flex-direction: column;
    flex: 1;
    margin-top: 0.25rem;
  }
  .host-controls .beb-btn {
    margin-top: auto;
  }

  .title-cards,
  .content-chips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  /* キャラクターセレクトの文法（ビジュアルデザイン.md）。アイコン → 名前 → 一行説明の順に読ませ、
     選択中はカードごと持ち上げて黄色の縁で示す */
  .title-cards {
    flex-direction: column;
    gap: 0.55rem;
    width: 100%;
  }
  /* 選択カードと、そのゲームの遊び方を横に並べる。遊び方はカードの枠内に収める */
  .title-card-row {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: stretch;
    gap: 0.4rem;
  }
  .title-card-guide {
    background: var(--ground-2);
    color: var(--panel);
    border: var(--outline-width) solid var(--ink);
    border-radius: var(--radius-tile);
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    font-size: 0.72rem;
    letter-spacing: 0.06em;
    padding: 0 0.6rem;
    cursor: pointer;
    writing-mode: vertical-rl;
  }
  .title-cards li {
    width: 100%;
  }

  .title-card {
    position: relative;
    width: 100%;
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: 0.75rem;
    text-align: left;
    background: linear-gradient(160deg, #ffffff, var(--panel));
    color: var(--ink);
    border: var(--outline-width) solid var(--ink);
    border-radius: var(--radius-tile);
    box-shadow: var(--shadow-tile);
    padding: 0.6rem 0.8rem;
    cursor: pointer;
    overflow: hidden;
    transition:
      transform 120ms ease-out,
      box-shadow 120ms ease-out;
  }
  .title-card:active {
    transform: translateY(3px);
    box-shadow: 0 1px 0 rgba(0, 0, 0, 0.25);
  }

  .title-card-icon {
    font-size: 2.1rem;
    line-height: 1;
    width: 3.1rem;
    height: 3.1rem;
    display: grid;
    place-items: center;
    background: var(--ink);
    border-radius: var(--radius-tile);
    box-shadow: inset 0 -3px 0 rgba(0, 0, 0, 0.35);
  }
  .title-card-body {
    display: grid;
    gap: 0.1rem;
    min-width: 0;
  }
  .title-card-name {
    font-family: var(--font-display);
    font-size: 1.05rem;
    line-height: 1.15;
    transform: skew(var(--skew-angle));
    transform-origin: left;
  }
  .title-card-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    margin: 0.1rem 0 0.05rem;
  }
  /* 形は塗りで、性質（正体隠匿）は輪郭だけで描き、形を先に読ませる */
  .game-tag {
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    font-size: 0.66rem;
    line-height: 1.4;
    padding: 0 0.5rem;
    border-radius: var(--radius-button);
    border: 1.5px solid var(--ink);
    background: var(--panel);
    color: var(--ink);
    white-space: nowrap;
  }
  /* 人数バッジの色（通常は青、遊べないときは濃い赤）と重ならない明るい色に、濃い文字を載せる */
  .game-tag[data-tag="solo"] {
    background: var(--sky);
  }
  .game-tag[data-tag="team"] {
    background: var(--red);
  }
  .game-tag[data-tag="coop"] {
    background: var(--yellow);
  }
  .game-tag[data-tag="faction"] {
    background: var(--ink);
    color: #fff;
  }
  .game-tag[data-tag="hidden"] {
    border-style: dashed;
  }
  .title-card-tagline {
    font-size: 0.76rem;
    line-height: 1.45;
    color: var(--ink-soft);
  }
  /* 対応人数はアイコンの下端に重ねる。少人数の場では人数がゲームを選ぶ第一の基準になるため（ADR-0026） */
  .title-card-emblem {
    position: relative;
    display: grid;
    padding-bottom: 0.45rem;
  }
  .title-card-meta {
    position: absolute;
    left: 50%;
    bottom: 0;
    transform: translateX(-50%);
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    font-size: 0.66rem;
    color: #fff;
    background: var(--blue);
    border-radius: var(--radius-button);
    padding: 0.1rem 0.6rem;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .title-card-check {
    position: absolute;
    top: 0;
    right: 0;
    display: none;
    background: var(--yellow);
    color: var(--ink);
    font-family: var(--font-display);
    font-size: 0.8rem;
    padding: 0.05rem 0.5rem 0.15rem;
    border-bottom-left-radius: var(--radius-tile);
  }

  .title-card.selected {
    background-image: repeating-linear-gradient(
        var(--skew-angle),
        rgba(255, 196, 0, 0.35) 0 10px,
        transparent 10px 26px
      ),
      linear-gradient(160deg, #fffdf2, #ffefb8);
    border-color: var(--ink);
    outline: 4px solid var(--yellow);
    outline-offset: -2px;
    transform: translateY(-2px);
    box-shadow: var(--shadow-hard);
  }
  .title-card.selected .title-card-icon {
    background: var(--red);
    transform: rotate(-4deg) scale(1.04);
  }
  .title-card.selected .title-card-meta {
    background: var(--ink);
  }
  .title-card.selected .title-card-check {
    display: block;
  }

  /* いまの人数で遊べないゲーム。淡色にし、理由である人数バッジだけは濃い赤で残す */
  .title-card.unplayable .title-card-icon,
  .title-card.unplayable .title-card-body {
    opacity: 0.45;
  }
  .title-card.unplayable .title-card-icon {
    filter: grayscale(1);
  }
  .title-card.unplayable .title-card-meta {
    background: var(--red-deep);
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .content-chip {
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    font-size: 0.78rem;
    color: var(--ink);
    background: var(--panel);
    border: var(--outline-width) solid var(--ink);
    border-radius: var(--radius-button);
    padding: 0.25rem 0.75rem;
    cursor: pointer;
  }
  .content-chip.selected {
    background: var(--blue);
    color: #fff;
    box-shadow: var(--shadow-tile);
  }
  .content-chip.selected::before {
    content: "✓ ";
    color: var(--yellow);
  }

  .seconds {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0.7rem 0;
  }
  .seconds-label {
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    font-size: 0.72rem;
    color: var(--ink);
    background: rgba(255, 255, 255, 0.85);
    border-radius: var(--radius-button);
    padding: 0.1rem 0.6rem;
  }
  .seconds input {
    width: 5.5rem;
    font-family: var(--font-body);
    font-weight: 700;
    font-size: 0.95rem;
    color: var(--ink);
    background: var(--panel);
    border: var(--outline-width) solid var(--ink);
    border-radius: var(--radius-tile);
    padding: 0.3rem 0.5rem;
    font-variant-numeric: tabular-nums;
  }

  /* 開始できない理由。ボタンの真下に置き、押す前に目に入るようにする */
  .start-note {
    margin: 0.5rem 0 0;
    background: rgba(0, 0, 0, 0.28);
    border-radius: var(--radius-tile);
    padding: 0.45rem 0.7rem;
    font-size: 0.82rem;
    line-height: 1.5;
    text-align: center;
  }

  .waiting-note {
    margin-top: auto;
    font-family: var(--font-heading);
    font-weight: var(--font-heading-weight);
    color: var(--ink);
    background: rgba(255, 255, 255, 0.8);
    border-radius: var(--radius-button);
    padding: 0.35rem 0.9rem;
    align-self: center;
  }
</style>
