import { get } from "svelte/store";
import { layerStack, openDrawer, dismissLayer } from "$lib/services/layerManager";
import NavigationDrawer from "$components/NavigationDrawer.svelte";

export function openNavigationDrawer() {
  const existing = get(layerStack).find(
    (l) => l.type === "drawer" && !l.isClosing && l.component === NavigationDrawer
  );
  if (existing) {
    dismissLayer(existing.id);
    return;
  }
  return openDrawer(
    NavigationDrawer,
    {},
    {
      side: "left",
      maxWidth: "300px",
      dimOpacity: 0.45,
    }
  );
}
