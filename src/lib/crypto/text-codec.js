import { invoke } from "@tauri-apps/api/core";
import { writable, get } from "svelte/store";

const dictionaryStore = writable(undefined);
const summaryStore = writable(undefined);

export const dict = {
  getUrl: async () => {
    const summary = await dict.getSummary().catch(() => null);
    return summary?.url || null;
  },
  setUrl: async (url) => {
    await invoke("set_dictionary_url", { url: url || null });
    const cached = get(summaryStore);
    if (cached) summaryStore.set({ ...cached, url: url || null });
  },
  getSummary: async () => {
    const cached = get(summaryStore);
    if (cached) return cached;

    const summary = await invoke("get_dictionary_summary");
    if (summary && typeof summary === "object") {
      summaryStore.set(summary);
      return summary;
    }
    return null;
  },
  getDictionary: async () => {
    const cached = get(dictionaryStore);
    if (cached) return cached;

    const loaded = await invoke("common_store_load", { store: "dictionary" });
    const data = loaded?.data || loaded;
    if (data?.vocab && data?.model_sha256) {
      dictionaryStore.set(data);
      return data;
    }
    return null;
  },
  getCachedDictionary: () => get(dictionaryStore) || null,
  setDictionary: (data) => {
    dictionaryStore.set(data);
    if (data) {
      summaryStore.set({
        url: null,
        model_sha256: data.model_sha256 || null,
        vocab_len: Array.isArray(data.vocab) ? data.vocab.length : (data.vocab_len || 0),
      });
    }
  },
  resetCache: () => {
    dictionaryStore.set(undefined);
    summaryStore.set(undefined);
  }
};

export async function makeDictionary(text) {
  let textStr = text;
  if (text instanceof Uint8Array || Array.isArray(text)) {
    textStr = new TextDecoder().decode(new Uint8Array(text));
  } else if (typeof text !== "string") {
    textStr = String(text);
  }
  const result = await invoke("make_dictionary", { text: textStr });
  dictionaryStore.set(undefined);
  const prevSummary = get(summaryStore);
  summaryStore.set({
    url: prevSummary?.url || null,
    model_sha256: result?.model_sha256 || null,
    vocab_len: result?.vocab_len || 0,
  });
  return JSON.stringify(result, null, 2);
}

export async function previewDictionary(sampleText = "") {
  return invoke("preview_markov_dictionary", {
    sampleText: sampleText || null,
  });
}
