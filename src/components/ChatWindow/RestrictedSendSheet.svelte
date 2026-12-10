<script context="module">
  import { openSheet, dismissLayer } from "$lib/services/layerManager";
  import RestrictedSendSheetSelf from "./RestrictedSendSheet.svelte";

  let activeLayerId = null;

  export function openRestrictedSendSheet() {
    if (activeLayerId) return;
    const res = openSheet(RestrictedSendSheetSelf, {}, {
      onClose: () => {
        activeLayerId = null;
      },
    });
    activeLayerId = res.id;
  }

  export function closeRestrictedSendSheet() {
    if (activeLayerId) {
      const id = activeLayerId;
      activeLayerId = null;
      dismissLayer(id);
    }
  }
</script>

<script>
  import { currentUserDetails } from "$lib/stores/api";
  import { showAlert } from "$lib/utils/alert";

  export let close = () => {};
  export let setBackHandler = null;

  $: if (setBackHandler) {
    setBackHandler(() => {
      close();
      return false;
    });
  }

  function buildInviteLink() {
    const user = $currentUserDetails || {};
    const rawLink = user?.link;
    if (rawLink && typeof rawLink === "string" && rawLink.trim()) {
      return `https://max.ru/${rawLink.trim().replace(/^@/, "")}`;
    }
    const id = user?.id;
    if (id) return `https://max.ru/u/${id}`;
    return "https://max.ru";
  }

  async function handleSendInvite() {
    const link = buildInviteLink();
    const text = `Присоединяйся ко мне в MAX: ${link}`;

    try {
      await navigator.clipboard?.writeText?.(text);
    } catch {}

    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({
          title: "Приглашение в MAX",
          text,
          url: link,
        });
      } catch (e) {
        if (e?.name !== "AbortError") {
          showAlert("Приглашение скопировано в буфер обмена");
        }
      }
    } else {
      showAlert("Приглашение скопировано в буфер обмена");
    }

    close();
  }
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
  class="restricted-sheet"
  on:click|stopPropagation
  role="dialog"
  aria-modal="true"
  aria-labelledby="restricted-send-title"
>
  <div class="sheet-handle"></div>
  <h2 id="restricted-send-title" class="sheet-title">Хотите написать первым?</h2>
  <p class="sheet-desc">
    Вы сможете начать общаться, когда пользователь добавит вас в&nbsp;контакты или&nbsp;напишет вам первым
  </p>
  <div class="sheet-actions">
    <button type="button" class="btn-primary" on:click={handleSendInvite}>
      Отправить приглашение
    </button>
    <button type="button" class="btn-secondary" on:click={() => close()}>
      Не отправлять
    </button>
  </div>
</div>

<style>
  .restricted-sheet {
    width: 100%;
    max-width: 460px;
    margin: 0 auto;
    background: var(--bg-sheet);
    color: var(--text-primary);
    border-radius: 20px 20px 0 0;
    padding: 10px 20px calc(20px + var(--safe-bottom, 0px));
    box-sizing: border-box;
    box-shadow: var(--shadow-elevated);
  }

  .sheet-handle {
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--text-subtle);
    margin: 0 auto 16px;
  }

  .sheet-title {
    margin: 0 0 8px;
    font-size: var(--font-size-title-2, 20px);
    font-weight: 600;
    text-align: center;
  }

  .sheet-desc {
    margin: 0 0 20px;
    font-size: var(--font-size-subtitle-dynamic, 14px);
    line-height: 1.45;
    color: var(--text-secondary, #8e8e93);
    text-align: center;
  }

  .sheet-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .btn-primary,
  .btn-secondary {
    width: 100%;
    height: 46px;
    border-radius: 12px;
    border: none;
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.15s ease;
  }

  .btn-primary {
    background: var(--accent-primary, #007aff);
    color: #ffffff;
  }

  .btn-secondary {
    background: var(--bg-tertiary, rgba(255, 255, 255, 0.08));
    color: var(--text-primary, #ffffff);
  }

  .btn-primary:hover,
  .btn-secondary:hover {
    opacity: 0.9;
  }
</style>
