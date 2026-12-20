<script>
  import { tick } from "svelte";
  import BottomSheet from "$components/main/BottomSheet.svelte";
  import Switch from "$components/common/Switch.svelte";
  import {
    CryptoPluginRegistry,
    obfuscatorsStore,
    ciphersStore,
  } from "$lib/crypto/plugins";

  export let close = null;
  export let onClose = null;
  export let setBackHandler = null;

  let obfListEl;
  let cipherListEl;

  let dragState = null;

  $: visibleObfCount = $obfuscatorsStore.filter((x) => !x.hidden).length;
  $: visibleCipherCount = $ciphersStore.filter((x) => !x.hidden).length;

  function handleClose() {
    if (typeof close === "function") close();
    else if (typeof onClose === "function") onClose();
  }

  function toggleObfVisibility(item) {
    const visibleCount = $obfuscatorsStore.filter((x) => !x.hidden).length;
    if (!item.hidden && visibleCount <= 1) return;
    CryptoPluginRegistry.setObfuscatorHidden(item.id, !item.hidden);
  }

  function toggleCipherVisibility(item) {
    const visibleCount = $ciphersStore.filter((x) => !x.hidden).length;
    if (!item.hidden && visibleCount <= 1) return;
    CryptoPluginRegistry.setCipherHidden(item.id, !item.hidden);
  }

  function handleReset() {
    CryptoPluginRegistry.resetUiPrefs();
  }

  function startDrag(e, kind, idx) {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === "mouse") return;
    const listEl = kind === "obf" ? obfListEl : cipherListEl;
    if (!listEl) return;

    const rows = Array.from(listEl.querySelectorAll("[data-slot-row]"));
    const rects = rows.map((el) => el.getBoundingClientRect());
    const rowEl = rows[idx];
    if (!rowEl) return;

    e.preventDefault();
    e.currentTarget?.setPointerCapture?.(e.pointerId);

    dragState = {
      kind,
      pointerId: e.pointerId,
      startY: e.clientY,
      currentY: e.clientY,
      activeIdx: idx,
      rects,
    };
  }

  async function onDragMove(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const listEl = dragState.kind === "obf" ? obfListEl : cipherListEl;
    if (!listEl) return;

    dragState = { ...dragState, currentY: e.clientY };

    const list = dragState.kind === "obf" ? $obfuscatorsStore : $ciphersStore;
    const rows = Array.from(listEl.querySelectorAll("[data-slot-row]"));
    const curEl = rows[dragState.activeIdx];
    if (!curEl) return;

    const deltaY = dragState.currentY - dragState.startY;
    const draggedCenter = curEl.offsetTop + curEl.offsetHeight / 2 + deltaY;

    let targetIdx = dragState.activeIdx;
    for (let i = 0; i < rows.length; i++) {
      if (i === dragState.activeIdx) continue;
      const mid = rows[i].offsetTop + rows[i].offsetHeight / 2;
      if (i < dragState.activeIdx && draggedCenter < mid) {
        targetIdx = i;
        break;
      }
      if (i > dragState.activeIdx && draggedCenter > mid) {
        targetIdx = i;
      }
    }

    if (targetIdx !== dragState.activeIdx) {
      const oldTop = curEl.offsetTop;
      const ids = list.map((x) => x.id);
      const [moved] = ids.splice(dragState.activeIdx, 1);
      ids.splice(targetIdx, 0, moved);
      if (dragState.kind === "obf") {
        CryptoPluginRegistry.setObfuscatorOrder(ids);
      } else {
        CryptoPluginRegistry.setCipherOrder(ids);
      }
      await tick();
      const updatedRows = Array.from(listEl.querySelectorAll("[data-slot-row]"));
      const movedEl = updatedRows.find((el) => el.dataset.slotId === String(moved)) || updatedRows[targetIdx];
      const newTop = movedEl ? movedEl.offsetTop : oldTop;
      if (dragState) {
        dragState = {
          ...dragState,
          activeIdx: targetIdx,
          startY: dragState.startY + (newTop - oldTop),
        };
      }
    }
  }

  function endDrag(e) {
    if (!dragState || (e.pointerId !== undefined && e.pointerId !== dragState.pointerId)) return;
    dragState = null;
  }

  function getDragOffset(kind, idx) {
    if (!dragState || dragState.kind !== kind || dragState.activeIdx !== idx) return 0;
    return dragState.currentY - dragState.startY;
  }
</script>

<svelte:window
  on:pointermove={onDragMove}
  on:pointerup={endDrag}
  on:pointercancel={endDrag}
/>

<BottomSheet
  title=""
  showClose={false}
  showHandle={true}
  maxHeight="85vh"
  close={handleClose}
  {setBackHandler}
>
  <div class="slots-sheet">
    <header class="slots-header">
      <div>
        <h2 class="slots-title">Слоты шифрования</h2>
        <p class="slots-subtitle">Перетаскивайте за полоски или скрывайте переключателем</p>
      </div>
      <button type="button" class="slots-reset-btn" on:click={handleReset}>Сбросить</button>
    </header>

    <div class="slots-scroll">
      <section class="slots-section">
        <div class="slots-caption">Маскировка сообщений</div>
        <div class="slots-list" bind:this={obfListEl}>
          {#each $obfuscatorsStore as item, idx (item.id)}
            {@const isDragging = dragState?.kind === "obf" && dragState?.activeIdx === idx}
            <div
              data-slot-row
              data-slot-id={item.id}
              class="slot-row"
              class:dragging={isDragging}
              style={isDragging ? `transform: translateY(${getDragOffset("obf", idx)}px);` : ""}
            >
              <button
                type="button"
                class="drag-handle"
                aria-label="Перетащить"
                title="Перетащить"
                on:pointerdown={(e) => startDrag(e, "obf", idx)}
              >
                <span class="drag-bars"></span>
              </button>
              <div class="slot-info">
                <div class="slot-name">
                  <span>{item.label}</span>
                  <span class="slot-tag">{item.native || item.builtin ? "Встроенный" : "Плагин"}</span>
                </div>
                {#if item.description}
                  <div class="slot-desc">{item.description}</div>
                {/if}
              </div>
              <Switch
                standalone
                checked={!item.hidden}
                disabled={!item.hidden && visibleObfCount <= 1}
                on:change={() => toggleObfVisibility(item)}
              />
            </div>
          {/each}
        </div>
      </section>

      <section class="slots-section">
        <div class="slots-caption">Алгоритмы шифрования</div>
        <div class="slots-list" bind:this={cipherListEl}>
          {#each $ciphersStore as item, idx (item.id)}
            {@const isDragging = dragState?.kind === "cipher" && dragState?.activeIdx === idx}
            <div
              data-slot-row
              data-slot-id={item.id}
              class="slot-row"
              class:dragging={isDragging}
              style={isDragging ? `transform: translateY(${getDragOffset("cipher", idx)}px);` : ""}
            >
              <button
                type="button"
                class="drag-handle"
                aria-label="Перетащить"
                title="Перетащить"
                on:pointerdown={(e) => startDrag(e, "cipher", idx)}
              >
                <span class="drag-bars"></span>
              </button>
              <div class="slot-info">
                <div class="slot-name">
                  <span>{item.label}</span>
                  <span class="slot-tag">{item.native || item.builtin ? "Встроенный" : "Плагин"}</span>
                </div>
                {#if item.description}
                  <div class="slot-desc">{item.description}</div>
                {/if}
              </div>
              <Switch
                standalone
                checked={!item.hidden}
                disabled={!item.hidden && visibleCipherCount <= 1}
                on:change={() => toggleCipherVisibility(item)}
              />
            </div>
          {/each}
        </div>
      </section>
    </div>

    <footer class="slots-footer">
      <button type="button" class="slots-done-btn" on:click={handleClose}>Готово</button>
    </footer>
  </div>
</BottomSheet>

<style>
  .slots-sheet {
    display: flex;
    flex-direction: column;
    max-height: 78vh;
    background: var(--bg-sheet);
    color: var(--text-primary);
  }

  .slots-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 4px 18px 12px 18px;
    border-bottom: 1px solid var(--border-subtle);
  }

  .slots-title {
    margin: 0;
    font-size: var(--font-size-headline);
    font-weight: var(--font-weight-title);
    color: var(--text-primary);
  }

  .slots-subtitle {
    margin: 2px 0 0 0;
    font-size: var(--font-size-caption-dynamic);
    color: var(--text-muted);
  }

  .slots-reset-btn {
    background: var(--bg-surface-secondary);
    border: 1px solid var(--border-card);
    color: var(--text-secondary);
    border-radius: 12px;
    padding: 6px 12px;
    font-size: var(--font-size-caption-dynamic);
    font-weight: var(--font-weight-medium);
    cursor: pointer;
    flex-shrink: 0;
  }

  .slots-reset-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .slots-scroll {
    overflow-y: auto;
    padding: 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .slots-caption {
    font-size: var(--font-size-caption-dynamic);
    font-weight: var(--font-weight-title);
    color: var(--accent-primary);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin-bottom: 8px;
  }

  .slots-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .slot-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border-radius: var(--card-border-radius);
    background: var(--bg-surface-secondary);
    border: 1px solid var(--border-card);
    position: relative;
    transition: box-shadow 0.15s ease, border-color 0.15s ease;
  }

  .slot-row.dragging {
    z-index: var(--z-sticky, 20);
    border-color: var(--accent-primary);
    box-shadow: var(--shadow-elevated);
    transition: none;
  }

  .drag-handle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 36px;
    padding: 0;
    border: none;
    background: transparent;
    cursor: grab;
    touch-action: none;
    flex-shrink: 0;
    color: var(--icon-muted);
    border-radius: 8px;
  }

  .drag-handle:active {
    cursor: grabbing;
    background: var(--bg-hover);
    color: var(--icon-primary);
  }

  .drag-bars {
    width: 14px;
    height: 10px;
    border-top: 2px solid currentColor;
    border-bottom: 2px solid currentColor;
    position: relative;
  }

  .drag-bars::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: 2px;
    height: 2px;
    background: currentColor;
  }

  .slot-info {
    flex: 1;
    min-width: 0;
  }

  .slot-name {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--font-size-subtitle-dynamic);
    font-weight: var(--font-weight-medium);
    color: var(--text-primary);
    flex-wrap: wrap;
  }

  .slot-tag {
    font-size: var(--font-size-meta-dynamic);
    padding: 2px 6px;
    border-radius: 6px;
    background: var(--bg-pill);
    color: var(--text-secondary);
  }

  .slot-desc {
    margin-top: 2px;
    font-size: var(--font-size-caption-dynamic);
    color: var(--text-muted);
    line-height: 1.3;
  }

  .slots-footer {
    padding: 10px 16px calc(14px + var(--safe-bottom)) 16px;
    border-top: 1px solid var(--border-subtle);
  }

  .slots-done-btn {
    width: 100%;
    height: var(--btn-h-small);
    border: none;
    border-radius: 12px;
    background: var(--accent-primary);
    color: var(--accent-contrast);
    font-size: var(--font-size-subtitle-dynamic);
    font-weight: var(--font-weight-title);
    cursor: pointer;
  }

  .slots-done-btn:hover {
    background: var(--accent-primary-hover);
  }
</style>
