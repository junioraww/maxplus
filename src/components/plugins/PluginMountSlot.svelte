<script>
  import { onMount, onDestroy } from "svelte";

  export let item;
  export let context = {};
  export let className = "";
  export let inline = false;

  let containerEl;
  let lifecycle = null;
  let lastItemId = null;

  function teardown() {
    if (!lifecycle) return;
    try {
      if (typeof lifecycle === "function") {
        lifecycle();
      } else if (typeof lifecycle.destroy === "function") {
        lifecycle.destroy();
      }
    } catch (e) {
      console.error(`[plugin-mount:${item?.pluginId || item?.id}] destroy error:`, e);
    }
    lifecycle = null;
  }

  function mountPlugin() {
    if (!containerEl || !item) return;
    teardown();
    containerEl.innerHTML = item.html || "";
    const onMountFn = item.options?.onMount;
    if (typeof onMountFn === "function") {
      try {
        lifecycle = onMountFn(containerEl, context) || null;
      } catch (e) {
        console.error(`[plugin-mount:${item?.pluginId || item?.id}] onMount error:`, e);
      }
    }
    lastItemId = item.id;
  }

  onMount(() => {
    if (item && item.id !== lastItemId) {
      mountPlugin();
    }
  });

  $: if (containerEl && item) {
    if (item.id !== lastItemId) {
      mountPlugin();
    } else if (lifecycle && typeof lifecycle === "object" && typeof lifecycle.update === "function") {
      try {
        lifecycle.update(context);
      } catch (e) {
        console.error(`[plugin-mount:${item?.pluginId || item?.id}] update error:`, e);
      }
    }
  }

  onDestroy(() => {
    teardown();
  });
</script>

{#if inline}
  <span
    bind:this={containerEl}
    class={className}
    data-plugin-mount={item?.pluginId || item?.id}
  ></span>
{:else}
  <div
    bind:this={containerEl}
    class={className}
    data-plugin-mount={item?.pluginId || item?.id}
  ></div>
{/if}
