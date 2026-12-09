<script>
  import { getAttachText, getSystemText } from "$lib/utils/attachs";
  import { CryptoPluginRegistry } from "$lib/crypto/plugins";
  import { getChatDecodedStore, decryptMessages, resolveMessageView } from "$lib/crypto/messageCache";

  export let chat;
  export let msg;
  export let cut = false;

  function strip(s) {
    return (s || "").replace(/<[^>]*>/g, "").trim();
  }

  $: targetChatId = msg?.chatId ?? chat?.id;
  $: decodedStore = targetChatId != null ? getChatDecodedStore(targetChatId) : null;
  $: if (targetChatId != null && msg?.id != null && typeof msg?.text === "string" && msg.text.trim()) {
    decryptMessages(0, targetChatId, [msg]).catch(() => {});
  }
  $: matchedDecoded = (decodedStore && $decodedStore && msg?.id != null)
    ? $decodedStore[String(msg.id)]
    : null;
  $: view = msg ? resolveMessageView(msg, matchedDecoded, { chat }) : null;

  $: isControl = Boolean(msg?.attaches?.some((x) => (x.type || x._type) === "CONTROL"));
  $: attachText = strip(view?.previewAttachLabel || getAttachText(chat, msg));
  $: rawMsgText = view ? view.previewText : (msg?.text || "");
  $: matchedCard = !isControl ? CryptoPluginRegistry.findMessageCard(rawMsgText, msg) : null;
  $: cardPreview = matchedCard?.handler?.previewText ? matchedCard.handler.previewText(rawMsgText, { chat, msg }) : null;
  $: rawText = strip(isControl ? (getSystemText(msg, false) || rawMsgText) : (cardPreview ?? rawMsgText));
  $: sameText = Boolean(attachText && rawText && (attachText === rawText || rawText.includes(attachText) || attachText.includes(rawText)));

  $: displayText = sameText ? (rawText || attachText) : rawText;
  $: bodyText = cut ? displayText.slice(0, 20) : displayText;
  $: isLong = cut && displayText.length > 20;
</script>

<div class="message">
  {#if !isControl && !sameText && attachText && rawText}
    <b>{attachText},</b> {bodyText}{#if isLong}...{/if}
  {:else if !isControl && !sameText && attachText}
    <b>{attachText}</b>
  {:else}
    {bodyText}{#if isLong}...{/if}
  {/if}
</div>
