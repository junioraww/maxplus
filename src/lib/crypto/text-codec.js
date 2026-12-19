import { invoke } from "@tauri-apps/api/core";
import { writable, get } from "svelte/store";

const dictionaryStore = writable(undefined);
const summaryStore = writable(undefined);
let dictionaryInFlight = null;
let summaryInFlight = null;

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
    if (cached !== undefined) return cached;
    if (summaryInFlight) return summaryInFlight;

    summaryInFlight = (async () => {
      try {
        const summary = await invoke("get_dictionary_summary");
        if (summary && typeof summary === "object") {
          summaryStore.set(summary);
          return summary;
        }
        summaryStore.set(null);
        return null;
      } finally {
        summaryInFlight = null;
      }
    })();
    return summaryInFlight;
  },
  getDictionary: async () => {
    const cached = get(dictionaryStore);
    if (cached !== undefined) return cached;
    if (dictionaryInFlight) return dictionaryInFlight;

    dictionaryInFlight = (async () => {
      try {
        const loaded = await invoke("common_store_load", { store: "dictionary" });
        const data = loaded?.data || loaded;
        if (data?.vocab && data?.model_sha256) {
          dictionaryStore.set(data);
          return data;
        }
        dictionaryStore.set(null);
        return null;
      } finally {
        dictionaryInFlight = null;
      }
    })();
    return dictionaryInFlight;
  },
  getCachedDictionary: () => get(dictionaryStore) || null,
  setDictionary: (data) => {
    dictionaryInFlight = null;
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
    dictionaryInFlight = null;
    summaryInFlight = null;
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
  const { buildMarkovModelWithWasm } = await import("./builtin-plugins/words/plugin");
  const model = await buildMarkovModelWithWasm(textStr);
  const existing = (await invoke("common_store_load", { store: "dictionary" }).catch(() => null)) || {};
  const payload = { url: existing?.url || null, data: model };
  await invoke("common_store_save", { store: "dictionary", data: payload });

  dictionaryStore.set(model);
  const result = {
    model_sha256: model?.model_sha256 || null,
    vocab_len: Array.isArray(model?.vocab) ? model.vocab.length : 0,
  };
  const prevSummary = get(summaryStore);
  summaryStore.set({
    url: prevSummary?.url || payload.url || null,
    ...result,
  });
  return JSON.stringify(result, null, 2);
}

export async function previewDictionary(sampleText = "") {
  const sample = (sampleText && sampleText.trim()) ? sampleText : "Привет! Это тестовое сообщение.";
  const bytes = new TextEncoder().encode(sample);
  if (bytes.length > 0x0fff) {
    throw new Error("Текст для превью слишком длинный (максимум 4095 байт UTF-8)");
  }
  const { obfuscateWithMarkovWasm } = await import("./builtin-plugins/words/plugin");
  return obfuscateWithMarkovWasm(bytes);
}
