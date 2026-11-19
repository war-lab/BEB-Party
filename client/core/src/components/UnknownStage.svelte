<!--
  未知のgameId/stageに対する汎用の待機表示。
  デプロイ直後の古いSPAが新しいステージ名を知らない場合等に使う（基本設計/02_クライアント.md）。
  ゲーム画面の読み込みが再試行しても失敗した場合は、再読み込みを促す。デプロイで古い画面のファイルが
  消えた場合は、再読み込みで新しいSPAを取得すれば戻れる（再接続の秘密値はsessionStorageに残る）
-->
<script lang="ts">
  interface Props {
    failed?: boolean;
  }
  let { failed = false }: Props = $props();
</script>

<main class="unknown">
  {#if failed}
    <p data-testid="screen-load-failed">画面を読み込めませんでした。</p>
    <button class="beb-btn red reload" onclick={() => location.reload()}><span>再読み込み</span></button>
  {:else}
    <p>しばらくお待ちください…</p>
  {/if}
</main>

<style>
  .unknown {
    min-height: 100vh;
    padding: 0 1rem var(--footer-clearance);
    display: flex;
    flex-direction: column;
    gap: 1rem;
    align-items: center;
    justify-content: center;
    background: var(--ground);
    color: var(--panel);
    font-family: var(--font-body);
  }
  .reload {
    max-width: 16rem;
  }
</style>
