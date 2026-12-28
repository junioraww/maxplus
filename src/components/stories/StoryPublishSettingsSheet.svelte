<script>
  import { onMount } from "svelte";
  import { currentUser } from "$lib/stores/api";
  import { getCachedContacts, getContactDisplayName } from "$lib/stores/contacts";

  export let audience = 1;
  export let storyTtlHours = 24;
  export let blacklistIds = [];
  export let onChange = () => {};
  export let close = () => {};

  const TTL_OPTIONS = [6, 12, 24, 48];
  let cachedContactsList = [];
  let blacklistSearch = "";

  onMount(async () => {
    try {
      const list = await getCachedContacts();
      cachedContactsList = Array.isArray(list) ? list : [];
    } catch (_) {
      cachedContactsList = [];
    }
  });

  function emit() {
    onChange({ audience, storyTtlHours, blacklistIds });
  }

  function setAudience(val) {
    audience = val;
    emit();
  }

  function setTtl(hrs) {
    storyTtlHours = hrs;
    emit();
  }

  function toggleBlacklistContact(cid) {
    const id = Number(cid);
    if (!id) return;
    blacklistIds = blacklistIds.includes(id)
      ? blacklistIds.filter((x) => x !== id)
      : [...blacklistIds, id];
    emit();
  }

  $: filteredContacts = cachedContactsList.filter((c) => {
    const cid = Number(c?.id);
    if (!cid || cid === Number($currentUser)) return false;
    const q = blacklistSearch.trim().toLowerCase();
    if (!q) return true;
    const name = (getContactDisplayName(c) || c?.name || "").toLowerCase();
    return name.includes(q);
  });
</script>

<div class="publish-settings-sheet" role="dialog" aria-modal="true" aria-labelledby="publish-settings-title">
  <div class="sheet-drag-handle" aria-hidden="true"></div>
  <h3 id="publish-settings-title" class="sheet-title">Кто видит историю</h3>

  <div class="audience-options">
    <button
      type="button"
      class="audience-option-btn"
      class:active={audience === 1}
      on:click={() => setAudience(1)}
    >
      <span class="opt-title">Все</span>
      <span class="opt-sub">Видна всем пользователям</span>
    </button>
    <button
      type="button"
      class="audience-option-btn"
      class:active={audience === 2}
      on:click={() => setAudience(2)}
    >
      <span class="opt-title">Контакты</span>
      <span class="opt-sub">Только ваши контакты</span>
    </button>
  </div>

  <h4 class="section-label">Время жизни истории</h4>
  <div class="ttl-chips-row">
    {#each TTL_OPTIONS as hrs (hrs)}
      <button
        type="button"
        class="ttl-chip-btn"
        class:active={storyTtlHours === hrs}
        on:click={() => setTtl(hrs)}
      >
        {hrs} ч
      </button>
    {/each}
  </div>

  {#if cachedContactsList.length > 0}
    <h4 class="section-label">
      Скрыть истории от {blacklistIds.length > 0 ? `(${blacklistIds.length})` : ""}
    </h4>
    <input
      type="text"
      class="blacklist-search-input"
      placeholder="Поиск контакта..."
      bind:value={blacklistSearch}
    />
    <div class="blacklist-contacts-scroll">
      {#each filteredContacts.slice(0, 40) as c (c.id)}
        {@const cid = Number(c.id)}
        {@const checked = blacklistIds.includes(cid)}
        <button
          type="button"
          class="blacklist-contact-row"
          class:active={checked}
          on:click={() => toggleBlacklistContact(cid)}
        >
          <span class="blacklist-contact-name">{getContactDisplayName(c) || c.name || `ID ${cid}`}</span>
          <span class="blacklist-check">{checked ? "✓" : ""}</span>
        </button>
      {/each}
    </div>
  {/if}

  <button type="button" class="done-btn" on:click={close}>
    Готово
  </button>
</div>

<style>
  .publish-settings-sheet {
    width: 100%;
    max-height: 80dvh;
    background: var(--settings-surface);
    color: var(--settings-text-primary);
    border-top-left-radius: 20px;
    border-top-right-radius: 20px;
    padding: 10px 16px calc(16px + var(--safe-area-bottom, var(--safe-bottom, 0px))) 16px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }

  .sheet-drag-handle {
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--settings-separator);
    margin: 0 auto 12px;
    flex-shrink: 0;
  }

  .sheet-title {
    margin: 0 0 12px;
    font-size: var(--font-size-body-dynamic, 16px);
    font-weight: 600;
    text-align: center;
  }

  .audience-options {
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex-shrink: 0;
  }

  .audience-option-btn {
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: flex-start;
    gap: 2px;
    min-height: 58px;
    padding: 10px 12px;
    border-radius: 12px;
    border: 1px solid var(--settings-separator);
    background: var(--settings-card-bg);
    color: var(--settings-text-primary);
    box-sizing: border-box;
    flex-shrink: 0;
    outline: none;
    cursor: pointer;
    text-align: left;
  }

  .audience-option-btn:focus-visible {
    box-shadow: inset 0 0 0 2px var(--accent-primary);
  }

  .audience-option-btn.active {
    border-color: var(--accent-primary);
    background: var(--accent-subtle, var(--settings-card-elevated));
  }

  .opt-title {
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
  }

  .opt-sub {
    font-size: var(--font-size-caption-dynamic, 12px);
    color: var(--settings-text-muted);
  }

  .section-label {
    margin: 14px 0 8px;
    font-size: var(--font-size-caption-dynamic, 13px);
    font-weight: 600;
    color: var(--settings-text-secondary);
  }

  .ttl-chips-row {
    display: flex;
    gap: 8px;
    flex-shrink: 0;
  }

  .ttl-chip-btn {
    flex: 1;
    height: 36px;
    min-height: 36px;
    padding: 0 6px;
    border-radius: 10px;
    border: 1px solid var(--settings-separator);
    background: var(--settings-card-bg);
    color: var(--settings-text-primary);
    font-size: var(--font-size-caption-dynamic, 13px);
    font-weight: 600;
    box-sizing: border-box;
    outline: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .ttl-chip-btn:focus-visible {
    box-shadow: inset 0 0 0 2px var(--accent-primary);
  }

  .ttl-chip-btn.active {
    background: var(--accent-primary);
    color: var(--accent-contrast, var(--viewer-text));
    border-color: var(--accent-primary);
  }

  .blacklist-search-input {
    width: 100%;
    height: 36px;
    min-height: 36px;
    padding: 0 10px;
    border-radius: 10px;
    border: 1px solid var(--settings-separator);
    background: var(--settings-input-bg);
    color: var(--settings-text-primary);
    font-size: var(--font-size-caption-dynamic, 13px);
    box-sizing: border-box;
    flex-shrink: 0;
    margin-bottom: 6px;
    outline: none;
  }

  .blacklist-contacts-scroll {
    max-height: 150px;
    flex-shrink: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 12px;
  }

  .blacklist-contact-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    height: 38px;
    min-height: 38px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: var(--settings-card-bg);
    color: var(--settings-text-primary);
    font-size: var(--font-size-caption-dynamic, 13px);
    line-height: 1.2;
    box-sizing: border-box;
    flex-shrink: 0;
    outline: none;
    cursor: pointer;
    text-align: left;
  }

  .blacklist-contact-row:focus-visible {
    box-shadow: inset 0 0 0 2px var(--accent-primary);
  }

  .blacklist-contact-row.active {
    background: var(--accent-subtle, var(--settings-card-elevated));
    color: var(--accent-primary);
  }

  .blacklist-contact-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .blacklist-check {
    width: 20px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    line-height: 1;
  }

  .done-btn {
    margin-top: 8px;
    height: 44px;
    min-height: 44px;
    padding: 0 14px;
    border-radius: 12px;
    border: none;
    background: var(--accent-primary);
    color: var(--accent-contrast, var(--viewer-text));
    font-size: var(--font-size-subtitle-dynamic, 14px);
    font-weight: 600;
    box-sizing: border-box;
    flex-shrink: 0;
    outline: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .done-btn:focus-visible {
    box-shadow: inset 0 0 0 2px var(--accent-contrast, var(--viewer-text));
  }
</style>
