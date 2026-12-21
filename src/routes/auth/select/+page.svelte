<script>
  import { invoke } from "@tauri-apps/api/core";
  import { pickFileText } from "$lib/utils/filePicker";
  import {
    onMount,
    onDestroy,
  } from "svelte";
  import { get } from "svelte/store";
  import { goto } from "$app/navigation";
  import { page } from "$app/stores";
  import API, { currentUser, currentUserDetails } from "$lib/stores/api";
  import { set as sessionSet, openDevicesSettings, showConfirm } from "$lib/stores/session";
  import {
    getAccounts,
    getAccount,
    getAccountMeta,
    setAccountMeta,
    getCurrentAccount,
    setCurrentAccount,
    addAccount,
  } from "$lib/stores/accounts";
  import { openLockScreen } from "$lib/stores/lockScreen";
  import { resetImageCaches } from "$lib/utils/images";
  import { clearCachingUtils } from "$lib/utils/caching";

  import "$lib/styles/AnimatedPanel.css";
  import Avatar from "$components/main/Avatar.svelte";
  import OpenDevSettingsButton from "$components/main/dev/OpenButton.svelte";
  import { registerBackHandler } from "$lib/utils/backButton";

  let menu = null;
  let longPressed = false;
  let holdTimer;
  let unregisterMenuBack = null;
  let unregisterGeneralBack = null;

  let newMenu = null;
  let holdNewTimer;
  let longPressedNew = false;
  let unregisterNewMenuBack = null;
  let isImporting = false;

  let accounts = [];
  let loadingAccounts = true;
  let loggingOutAccountId = null;

  onMount(() => {
    clearCachingUtils();
    resetImageCaches(0);
    currentUser.set(null);
    currentUserDetails.set(null);
    invoke("lock_crypto_session").catch(() => {});
    refreshAccounts();
    window.addEventListener("pointerdown", handleClick);

    unregisterGeneralBack = registerBackHandler(() => {
      goBack();
      return true;
    });
  });

  async function refreshAccounts() {
    loadingAccounts = true;
    try {
      const encrypted = await getAccounts();
      accounts = await Promise.all(encrypted.map(entry => getAccount(entry.id)));
    } catch {
      accounts = [];
    } finally {
      loadingAccounts = false;
    }
  }

  async function goBack() {
    const from = $page?.url?.searchParams?.get("from");
    const current = await getCurrentAccount().catch(() => null);
    if (from === "login") {
      goto("/auth/login");
      return;
    }
    if (current?.id) {
      const fullAcc = await getAccount(current.id).catch(() => null);
      if (fullAcc) {
        if (fullAcc.contact) {
          currentUserDetails.set(fullAcc.contact);
          currentUser.set(fullAcc.contact.id);
        } else {
          currentUser.set(fullAcc.id);
        }
      }
      goto("/");
      return;
    }
    if (typeof window !== "undefined" && window.history?.length > 1) {
      window.history.back();
    } else {
      goto("/auth/login");
    }
  }

  async function select(selected) {
    sessionSet("openedChats", []);
    clearCachingUtils();
    resetImageCaches(selected.id);
    const account = await getAccount(selected.id);

    if (account.encryption && (!account.unlocked || !account.meta?.device)) {
      await setCurrentAccount(account.id);
      openLockScreen({
        mode: "decrypt",
        account,
        from: "/"
      });
      return;
    }

    sessionSet("sync", false);
    sessionSet("connected", false);
    await setCurrentAccount(account.id);
    if (account.contact) {
      currentUserDetails.set(account.contact);
      currentUser.set(account.contact.id);
    } else {
      currentUser.set(account.id);
    }
    $API.latest_init = 0;
    await $API.init(true, true);
    return goto("/");
  }

  async function removeAccountLocally(account) {
    closeMenu();
    try {
      await $API.removeAccountOnly(account);
    } catch {}
    await refreshAccounts();
  }

  async function confirmRemoveLockedAccount(account) {
    const ok = await showConfirm({
      title: "Аккаунт зашифрован",
      message: "Чтобы выйти на сервере, сначала разблокируйте аккаунт. Удалить его только с этого устройства?",
      confirmText: "Удалить с устройства",
      cancelText: "Отмена",
      isDangerous: true,
    });
    if (ok) {
      await $API.removeAccountOnly(account).catch(() => {});
    }
  }

  async function logoutAndRemoveAccount(account) {
    closeMenu();
    if (!account || loggingOutAccountId === account.id) return;
    loggingOutAccountId = account.id;
    try {
      if (account.encryption && !account.unlocked) {
        await confirmRemoveLockedAccount(account);
        return;
      }

      const displayName =
        account.contact?.names?.[0]?.firstName ||
        account.meta?.firstName ||
        "";
      const ok = await showConfirm({
        title: "Выйти из профиля?",
        message: displayName
          ? `Вы выйдете из аккаунта «${displayName}». Вы сможете снова войти в любой момент.`
          : "Вы сможете снова войти в аккаунт в любой момент.",
        confirmText: "Выйти",
        cancelText: "Отмена",
        isDangerous: true,
      });
      if (!ok) return;

      await $API.logoutAccount(account);
    } catch (e) {
      const msg = e?.message || String(e || "");
      if (msg.includes("Account is encrypted and locked")) {
        await confirmRemoveLockedAccount(account);
      } else {
        console.error(e);
      }
    } finally {
      loggingOutAccountId = null;
      await refreshAccounts();
    }
  }

  function addNew() {
    goto("/auth/login");
  }

  function startHoldNew(e) {
    longPressedNew = false;
    clearTimeout(holdNewTimer);

    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;

    holdNewTimer = setTimeout(() => {
      longPressedNew = true;
      openNewMenu(clientX, clientY);
    }, 450);
  }

  function cancelHoldNew() {
    clearTimeout(holdNewTimer);
    setTimeout(() => {
      longPressedNew = false;
    }, 150);
  }

  function openNewMenu(x, y) {
    closeMenu();
    const maxX = window.innerWidth - 220;
    const maxY = window.innerHeight - 150;

    newMenu = {
      x: Math.min(x, maxX),
      y: Math.min(y, maxY)
    };

    if (unregisterNewMenuBack) {
      unregisterNewMenuBack();
    }
    unregisterNewMenuBack = registerBackHandler(() => {
      closeNewMenu();
      return true;
    });
  }

  function closeNewMenu() {
    newMenu = null;
    if (unregisterNewMenuBack) {
      unregisterNewMenuBack();
      unregisterNewMenuBack = null;
    }
  }

  async function handleImportJson(jsonText) {
    let json;
    try {
      json = JSON.parse(jsonText);
    } catch {
      return alert("JSON-файл содержит ошибки!");
    }

    if (!json.version || json.type !== "account") {
      return alert("Неверный файл — это не конфиг аккаунта!");
    }

    if (json.version === 1 || json.version === 2) {
      const token = json.meta?.token || json.token;
      const device = json.meta?.device || json.meta || null;
      if (!token) {
        return alert("В файле отсутствует токен авторизации!");
      }
      const response = await addAccount(token, device);
      if (json.meta?.proxy !== undefined) {
        await setAccountMeta(response.id, "proxy", json.meta.proxy).catch(() => {});
      }
      if (typeof json.meta?.notify_when_inactive === "boolean") {
        await setAccountMeta(response.id, "notify_when_inactive", json.meta.notify_when_inactive).catch(() => {});
      }
      await setCurrentAccount(response.id);
      if (json.accountSettings && typeof json.accountSettings === "object") {
        if (json.accountSettings.client_settings && typeof json.accountSettings.client_settings === "object") {
          await invoke("common_store_save", { store: "client_settings", data: json.accountSettings.client_settings }).catch(() => {});
        }
        if (json.accountSettings.digital_id_biometry && typeof json.accountSettings.digital_id_biometry === "object") {
          await invoke("common_store_save", { store: "digital_id_biometry", data: json.accountSettings.digital_id_biometry }).catch(() => {});
        }
      }
      currentUser.set(undefined);
      goto("/");
    } else {
      return alert("Это конфиг для более новой версии Max+!");
    }
  }

  async function importAccount() {
    if (isImporting) return;
    isImporting = true;
    closeMenu();
    closeNewMenu();

    try {
      const file = await pickFileText({
        type: "JSON",
        extensions: ["json"],
        name: "Конфиг аккаунта (.json)",
      });
      if (!file) return;

      await handleImportJson(file.text);
    } catch (e) {
      console.error(e);
    } finally {
      isImporting = false;
    }
  }

  function startHold(e, account) {
    longPressed = false;
    clearTimeout(holdTimer);

    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;

    holdTimer = setTimeout(() => {
      longPressed = true;
      openContext(account, clientX, clientY);
    }, 450);
  }

  function cancelHold() {
    clearTimeout(holdTimer);
  }

  function openContext(account, x, y) {
    const maxX = window.innerWidth - 220;
    const maxY = window.innerHeight - 200;

    menu = {
      account,
      x: Math.min(x, maxX),
      y: Math.min(y, maxY)
    };

    if (unregisterMenuBack) {
      unregisterMenuBack();
    }
    unregisterMenuBack = registerBackHandler(() => {
      closeMenu();
      return true;
    });
  }

  async function exportAccount(account) {
    closeMenu();
    let meta = null;

    try {
      const data = await getAccountMeta(account.id);
      meta = data?.meta || null;
    } catch (e) {
      console.error(e);
    }

    let accountSettings = null;
    try {
      const cur = await getCurrentAccount().catch(() => null);
      if (cur?.id === account.id) {
        const [cs, bio] = await Promise.all([
          invoke("common_store_load", { store: "client_settings" }).catch(() => null),
          invoke("common_store_load", { store: "digital_id_biometry" }).catch(() => null),
        ]);
        if (cs || bio) {
          accountSettings = {};
          if (cs && typeof cs === "object") accountSettings.client_settings = cs;
          if (bio && typeof bio === "object") accountSettings.digital_id_biometry = bio;
        }
      }
    } catch {}

    const dataToSave = {
      version: 2,
      type: "account",
      meta: meta || account.meta || {
        token: account.token,
        device: account.device || null
      },
      ...(accountSettings ? { accountSettings } : {}),
    };

    const fileName = `${account.contact?.names?.[0]?.firstName || account.meta?.firstName || account.id || "account"}.json`;
    const json = JSON.stringify(dataToSave, null, 2);
    const { saveTextFile } = await import("$lib/utils/fileTransfer");
    await saveTextFile({
      defaultPath: fileName,
      filters: [{ name: "Аккаунт с токеном (.json)", extensions: ["json"] }],
      content: json,
      mimeType: "application/json",
    });
  }

  function closeMenu() {
    menu = null;
    if (unregisterMenuBack) {
      unregisterMenuBack();
      unregisterMenuBack = null;
    }
  }

  function handleClick(e) {
    if (menu && !longPressed && !e.target.closest(".context-menu")) {
      closeMenu();
    }
    if (newMenu && !longPressedNew && !e.target.closest(".context-menu")) {
      closeNewMenu();
    }
  }

  onDestroy(() => {
    if (unregisterMenuBack) {
      unregisterMenuBack();
      unregisterMenuBack = null;
    }
    if (unregisterNewMenuBack) {
      unregisterNewMenuBack();
      unregisterNewMenuBack = null;
    }
    if (unregisterGeneralBack) {
      unregisterGeneralBack();
      unregisterGeneralBack = null;
    }
    window.removeEventListener("pointerdown", handleClick);
  });
</script>

<div
  class="page"
  on:click={handleClick}
>
  <button
    type="button"
    class="back-button"
    on:click={goBack}
    aria-label="Назад"
  >
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <line x1="19" y1="12" x2="5" y2="12"></line>
      <polyline points="12 19 5 12 12 5"></polyline>
    </svg>
  </button>

  <h1 class="title">Выберите аккаунт</h1>
  <a class="hint">Зажми для открытия меню действий.</a>

  <div class="accounts">
    {#if !loadingAccounts}
      {#each accounts as account}
        <div
          class="account"
          on:click={() => {
            if (longPressed) return;
            if (!menu) select(account);
          }}
          on:contextmenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setTimeout(() => {
              openContext(account, e.clientX, e.clientY);
            }, 0);
          }}
          on:touchstart={(e) => startHold(e, account)}
          on:touchend={cancelHold}
          on:touchmove={cancelHold}
          on:mousedown={(e) => e.button === 0 && startHold(e, account)}
          on:mouseup={cancelHold}
          on:mouseleave={cancelHold}
        >
          <div class="account-avatar-wrapper">
            {#if account.encryption && !account.unlocked}
              {#if account.preview?.avatarBlur}
                <img
                  class="blurred-avatar"
                  src={account.preview.avatarBlur}
                  alt=""
                  width="72"
                  height="72"
                />
              {:else}
                <div class="empty-encrypted-avatar">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#888" stroke-width="2">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                    <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                  </svg>
                </div>
              {/if}
            {:else}
              <Avatar
                contactId={account.contact?.id}
                src={account.contact?.baseRawUrl || account.contact?.baseUrl || account.contact?.photo}
                title={account.contact?.names?.[0]?.firstName || account.meta?.firstName || "Аккаунт"}
                seed={account.id}
                size=72
              />
            {/if}
          </div>
          <a>{ (account.encryption && !account.unlocked ? (account.preview?.firstName || "Locked") : (account.contact?.names?.[0]?.firstName || account.meta?.firstName || "Аккаунт")) }</a>
        </div>
      {/each}
    {/if}

    <div
      class="account"
      on:click={() => {
        if (longPressedNew) return;
        if (!newMenu) addNew();
      }}
      on:contextmenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setTimeout(() => {
          openNewMenu(e.clientX, e.clientY);
        }, 0);
      }}
      on:touchstart={(e) => startHoldNew(e)}
      on:touchend={cancelHoldNew}
      on:touchmove={cancelHoldNew}
      on:mousedown={(e) => e.button === 0 && startHoldNew(e)}
      on:mouseup={cancelHoldNew}
      on:mouseleave={cancelHoldNew}
    >
      <div class="avatar">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </div>
      <a>Новый</a>
    </div>
  </div>

  {#if newMenu}
    <div
      class="context-menu"
      style="left:{newMenu.x}px; top:{newMenu.y}px"
      on:click|stopPropagation
    >
      <button on:click={importAccount}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px;">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
        Импорт аккаунта
      </button>
    </div>
  {/if}


  {#if menu}
    <div
      class="context-menu"
      style="left:{menu.x}px; top:{menu.y}px"
      on:click|stopPropagation
    >
      <button on:click={() => exportAccount(menu.account)}>
        Экспортировать
      </button>

      <button on:click={() => removeAccountLocally(menu.account)}>
        Удалить с устройства
      </button>

      <button
        class="danger"
        on:click={() => logoutAndRemoveAccount(menu.account)}
      >
        Выйти из аккаунта
      </button>
    </div>
  {/if}
</div>

<OpenDevSettingsButton />

<div on:click={openDevicesSettings} class="open-devices">
  <a>Настройки устройства</a>
</div>

<style>
  .page {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    min-height: 100%;
    width: 100%;
    text-align: center;
    background-color: var(--bg-surface);
    color: var(--text-primary);
    box-sizing: border-box;
    padding: calc(30px + var(--safe-top, 0px)) 16px calc(24px + var(--safe-bottom, 0px)) 16px;
    overflow-y: auto;
  }

  .back-button {
    position: absolute;
    top: calc(16px + var(--safe-top, 0px));
    left: 16px;
    z-index: var(--z-header, 4);
    width: 44px;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: 50%;
    color: var(--text-primary);
    cursor: pointer;
    transition: background-color 0.15s ease;
  }

  .back-button:active {
    background-color: var(--bg-active);
  }

  .title {
    margin: 0;
    font-size: var(--font-size-title-1);
    font-weight: 700;
    color: var(--text-primary);
  }

  .hint {
    font-size: var(--font-size-subtitle);
    color: var(--text-muted);
    margin: 6px 0 24px 0;
  }

  .accounts {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: flex-start;
    gap: 24px 20px;
    width: 100%;
    max-width: 380px;
    margin: 0 auto;
    padding: 8px 12px;
    box-sizing: border-box;
  }

  @media (min-width: 520px) {
    .accounts {
      max-width: 520px;
      gap: 28px 24px;
    }
  }

  .account {
    width: 80px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    color: var(--text-primary);
    opacity: 0.9;
    transition: opacity 0.15s ease, transform 0.1s ease;
    position: relative;
    cursor: pointer;
  }

  .account:hover {
    opacity: 1;
  }

  .account:active {
    transform: scale(0.95);
  }

  .account > a {
    width: 80px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: center;
    font-size: var(--font-size-subtitle);
    font-weight: 500;
    color: var(--text-primary);
  }

  .account-avatar-wrapper {
    position: relative;
    width: 72px;
    height: 72px;
    border-radius: 50%;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-input);
    border: 1.5px solid var(--border-subtle);
  }

  .blurred-avatar {
    width: 72px;
    height: 72px;
    object-fit: cover;
    border-radius: 50%;
  }

  .empty-encrypted-avatar {
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: var(--bg-input);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .account .avatar {
    background-color: var(--bg-input);
    border: 1.5px solid var(--border-subtle);
    border-radius: 50%;
    width: 72px;
    height: 72px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--accent-primary);
  }

  .open-devices {
    position: absolute;
    z-index: var(--z-floating);
    color: white;
    width: 200px;
    height: 40px;
    top: calc(70px + var(--safe-top, 0px));
    right: 0;
    background: linear-gradient(270deg, #333, #444), #333;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 100px 0 0 100px;
    cursor: pointer;
    transition: padding 0.1s;
    font-size: var(--font-size-compact-dynamic, 15px);
    font-weight: 500;
  }

  .open-devices:hover {
    padding-right: 5px;
  }

  .context-menu {
    position: fixed;
    z-index: var(--z-dropdown);
    min-width: 210px;
    display: flex;
    flex-direction: column;
    background: var(--bg-panel);
    border: 1px solid var(--border-subtle);
    border-radius: 14px;
    overflow: hidden;
    animation: menuAppear .15s ease;
  }

  .context-menu button {
    display: flex;
    align-items: center;
    border: none;
    background: transparent;
    color: var(--text-primary);
    padding: 13px 16px;
    font-size: var(--font-size-body-compact);
    text-align: left;
    cursor: pointer;
    transition: background .15s;
    font-family: inherit;
  }

  .context-menu button:hover {
    background: var(--bg-hover);
  }

  .context-menu .danger {
    color: var(--status-danger);
  }

  @keyframes menuAppear {
    from {
      opacity: 0;
      transform: scale(.96) translateY(6px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }
</style>
