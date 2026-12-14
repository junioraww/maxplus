<script>
  import { openUrl } from "@tauri-apps/plugin-opener";
  import API, { currentUser } from "$lib/stores/api";
  import { openMiniApp } from "$lib/stores/webapp";
  import { processMaxLink } from "$lib/utils/maxLink";

  let { chat, msg, attach } = $props();

  let loadingKey = $state(null);

  function getKeyboardRows(att) {
    if (!att) return [];
    if (Array.isArray(att.rows)) return att.rows;
    if (att.keyboard && Array.isArray(att.keyboard.buttons)) {
      return att.keyboard.buttons;
    }
    if (Array.isArray(att.buttons)) {
      return att.buttons;
    }
    return [];
  }

  let rows = $derived(getKeyboardRows(attach));
  let callbackId = $derived(attach?.callbackId || "");

  async function handleButtonClick(button, rowIdx, colIdx) {
    const bType = (button.type || button.buttonType || "").toUpperCase();
    const key = `${rowIdx}_${colIdx}`;

    if (bType === "LINK") {
      const url = button.url;
      if (url) {
        try {
          await openUrl(url);
        } catch {
          window.open(url, "_blank");
        }
      }
      return;
    }

    if (bType === "CLIPBOARD") {
      const payload = button.payload || "";
      if (payload) {
        try {
          await navigator.clipboard.writeText(payload);
          alert("Скопировано");
        } catch (e) {
          console.error("Clipboard error:", e);
        }
      }
      return;
    }

    if (bType === "OPEN_APP") {
      const botId =
        button.contactId ||
        button.botId ||
        (chat?.type === "DIALOG" || chat?.type === "private" ? chat.id : null);
      const rawUrl = button.webApp || button.url;
      let startParam = button.payload || null;
      let targetChatId = chat?.id ?? msg?.chatId ?? null;

      if (rawUrl) {
        try {
          const parsed = new URL(
            rawUrl.startsWith("max://")
              ? rawUrl.replace(/^max:\/\//, "https://max.ru/")
              : rawUrl
          );
          startParam =
            startParam ||
            parsed.searchParams.get("startapp") ||
            parsed.searchParams.get("startApp") ||
            parsed.searchParams.get("WebAppStartParam") ||
            parsed.searchParams.get("start_param");
          const cid = parsed.searchParams.get("chat_id");
          if (cid) {
            const parsedCid = Number(cid);
            if (!Number.isNaN(parsedCid)) {
              targetChatId = parsedCid;
            }
          }
        } catch {}
      }

      if (botId) {
        openMiniApp({
          botId,
          title: button.text || "Мини-приложение",
          startParam,
          chatId: targetChatId,
          entryPoint: "inline_button",
        });
        return;
      }

      if (rawUrl) {
        const handled = await processMaxLink(rawUrl, {
          currentUserId: $currentUser ?? null,
          api: $API,
          onLaunchApp: (appData) => openMiniApp(appData),
        });
        if (handled) return;
      }

      if (rawUrl && (rawUrl.startsWith("http://") || rawUrl.startsWith("https://"))) {
        try {
          await openUrl(rawUrl);
        } catch {
          window.open(rawUrl, "_blank");
        }
      }
      return;
    }

    if (bType === "MESSAGE") {
      const textToSend = button.text || button.payload || "";
      if (textToSend && chat?.id != null && typeof $API.sendMessage === "function") {
        loadingKey = key;
        try {
          await $API.sendMessage(textToSend, chat.id, { notify: true });
        } catch (e) {
          console.error("Message button error:", e);
        } finally {
          loadingKey = null;
        }
      }
      return;
    }

    if (bType === "REQUEST_CONTACT") {
      if (chat?.id != null && typeof $API.sendMessage === "function") {
        // Send own contact or trigger callback if server expects it
        try {
          await $API.sendButtonCallback(chat.id, msg.id, callbackId, button.payload);
        } catch (e) {
          console.error("Request contact error:", e);
        }
      }
      return;
    }

    if (bType === "REQUEST_GEO_LOCATION") {
      if (typeof navigator !== "undefined" && navigator.geolocation && chat?.id != null) {
        loadingKey = key;
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            try {
              await $API.sendMessage("", chat.id, {
                notify: true,
                attaches: [{
                  _type: "LOCATION",
                  latitude: pos.coords.latitude,
                  longitude: pos.coords.longitude,
                }],
              });
            } catch (e) {
              console.error("Send location error:", e);
            } finally {
              loadingKey = null;
            }
          },
          () => {
            loadingKey = null;
          },
          { enableHighAccuracy: true, timeout: 10000 }
        );
      }
      return;
    }

    if (loadingKey) return;
    loadingKey = key;

    try {
      const resp = await $API.sendButtonCallback(
        chat.id,
        msg.id,
        callbackId,
        button.payload
      );

      if (resp) {
        const payload = resp.payload || resp;
        const url = payload.url;
        const botId = payload.botId || payload.bot_id || button.contactId;
        if (botId && url) {
          openMiniApp({
            botId,
            title: button.text || "Мини-приложение",
            url,
            chatId: chat?.id,
            entryPoint: "inline_button",
          });
          return;
        }
        if (url) {
          try {
            await openUrl(url);
          } catch {
            window.open(url, "_blank");
          }
          return;
        }
        const text = payload.text;
        if (text) {
          alert(text);
        }
      }
    } catch (e) {
      console.error("Callback error:", e);
    } finally {
      loadingKey = null;
    }
  }
</script>

{#if rows && rows.length > 0}
  <div class="inline-keyboard">
    {#each rows as row, rowIdx}
      <div class="keyboard-row">
        {#each row as button, colIdx}
          {@const bType = (button.type || button.buttonType || "").toUpperCase()}
          {@const isCurrentLoading = loadingKey === `${rowIdx}_${colIdx}`}
          {@const hasCornerIcon = bType === "LINK" || bType === "CLIPBOARD" || bType === "OPEN_APP" || bType === "REQUEST_CONTACT" || bType === "REQUEST_GEO_LOCATION"}
          <button
            type="button"
            class="inline-btn"
            class:has-corner-icon={hasCornerIcon}
            class:loading={isCurrentLoading}
            disabled={isCurrentLoading}
            onclick={(e) => {
              e.stopPropagation();
              handleButtonClick(button, rowIdx, colIdx);
            }}
          >
            {#if isCurrentLoading}
              <span class="btn-spinner"></span>
            {:else}
              <span class="btn-text">{button.text}</span>
              {#if bType === "LINK"}
                <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                  <polyline points="15 3 21 3 21 9"></polyline>
                  <line x1="10" y1="14" x2="21" y2="3"></line>
                </svg>
              {:else if bType === "CLIPBOARD"}
                <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg>
              {:else if bType === "OPEN_APP"}
                <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="7" height="7" rx="1.5"></rect>
                  <rect x="14" y="3" width="7" height="7" rx="1.5"></rect>
                  <rect x="3" y="14" width="7" height="7" rx="1.5"></rect>
                  <rect x="14" y="14" width="7" height="7" rx="1.5"></rect>
                </svg>
              {:else if bType === "REQUEST_CONTACT"}
                <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                  <circle cx="12" cy="7" r="4"></circle>
                </svg>
              {:else if bType === "REQUEST_GEO_LOCATION"}
                <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
                  <circle cx="12" cy="10" r="3"></circle>
                </svg>
              {/if}
            {/if}
          </button>
        {/each}
      </div>
    {/each}
  </div>
{/if}

<style>
  .inline-keyboard {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
    margin-top: 5px;
    box-sizing: border-box;
  }

  .keyboard-row {
    display: flex;
    flex-direction: row;
    gap: 4px;
    width: 100%;
  }

  .inline-btn {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    min-height: 36px;
    padding: 6px 10px;
    background: rgba(255, 255, 255, 0.12);
    border: none;
    border-radius: 8px;
    color: #ffffff;
    font-size: var(--font-size-subtitle-dynamic, 13px);
    font-weight: 500;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    transition: background-color 0.15s ease, transform 0.08s ease;
    user-select: none;
    box-sizing: border-box;
  }

  .inline-btn.has-corner-icon {
    padding: 6px 20px;
  }

  .inline-btn:hover {
    background: rgba(255, 255, 255, 0.15);
  }

  .inline-btn:active {
    background: rgba(255, 255, 255, 0.22);
    transform: scale(0.98);
  }

  .inline-btn.loading {
    cursor: wait;
    opacity: 0.8;
  }

  .btn-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .btn-icon {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 13px;
    height: 13px;
    opacity: 0.78;
    pointer-events: none;
  }

  .btn-spinner {
    width: 14px;
    height: 14px;
    border: 2px solid rgba(255, 255, 255, 0.3);
    border-top-color: #ffffff;
    border-radius: 50%;
    animation: btn-spin 0.6s linear infinite;
    display: inline-block;
  }

  @keyframes btn-spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
