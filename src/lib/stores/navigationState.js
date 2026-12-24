import { writable } from "svelte/store";

export const navigationState = writable({
  activeId: "chats",
  activeIndex: 0,
  pages: [],
});

const handlers = {
  selectPageById: null,
  selectPageByIndex: null,
};

export function registerNavigationHandlers(nextHandlers) {
  Object.assign(handlers, nextHandlers);
}

export function updateNavigationState({ activeId, activeIndex, pages }) {
  navigationState.set({
    activeId: activeId || "chats",
    activeIndex: Number.isFinite(activeIndex) ? activeIndex : 0,
    pages: Array.isArray(pages) ? pages : [],
  });
}

export function selectNavigationPage(idOrIndex) {
  if (typeof idOrIndex === "number" && typeof handlers.selectPageByIndex === "function") {
    handlers.selectPageByIndex(idOrIndex);
    return;
  }
  if (typeof handlers.selectPageById === "function") {
    handlers.selectPageById(String(idOrIndex));
  }
}
