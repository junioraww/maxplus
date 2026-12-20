use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[link(wasm_import_module = "env")]
extern "C" {
    fn random_bytes(ptr: *mut u8, len: usize);
}

#[no_mangle]
pub extern "C" fn alloc(size: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(size);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, size: usize) {
    if !ptr.is_null() && size > 0 {
        drop(Vec::from_raw_parts(ptr, 0, size));
    }
}

fn pack_result(bytes: Vec<u8>) -> i64 {
    let len = bytes.len();
    if len == 0 {
        return 0;
    }
    let mut boxed = bytes.into_boxed_slice();
    let ptr = boxed.as_mut_ptr();
    std::mem::forget(boxed);
    (((ptr as usize as u64) << 32) | (len as u64)) as i64
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct MarkovModel {
    version: u8,
    model_sha256: String,
    vocab: Vec<String>,
    unigram: Vec<(u32, u32)>,
    bigram: HashMap<u32, Vec<(u32, u32)>>,
    trigram: HashMap<u64, Vec<(u32, u32)>>,
    #[serde(default)]
    comma_before: HashSet<u32>,
    #[serde(default)]
    eos_words: HashSet<u32>,
    #[serde(skip)]
    vocab_map: HashMap<String, u32>,
}

impl MarkovModel {
    fn init_maps(&mut self) {
        if self.vocab_map.is_empty() {
            self.vocab_map = self
                .vocab
                .iter()
                .enumerate()
                .map(|(i, w)| (w.clone(), i as u32))
                .collect();
        }
    }

    fn candidates_for(&self, w0: Option<u32>, w1: Option<u32>) -> &[(u32, u32)] {
        if let (Some(a), Some(b)) = (w0, w1) {
            let key = ((a as u64) << 32) | (b as u64);
            if let Some(list) = self.trigram.get(&key) {
                if list.len() >= 2 {
                    return list;
                }
            }
        }
        if let Some(b) = w1 {
            if let Some(list) = self.bigram.get(&b) {
                if !list.is_empty() {
                    return list;
                }
            }
        }
        &self.unigram
    }
}

struct SingleThreadModel(std::cell::UnsafeCell<Option<MarkovModel>>);
unsafe impl Sync for SingleThreadModel {}

static MODEL: SingleThreadModel = SingleThreadModel(std::cell::UnsafeCell::new(None));

fn with_model<F, R>(f: F) -> Option<R>
where
    F: FnOnce(&MarkovModel) -> R,
{
    let model_ref = unsafe { &*MODEL.0.get() };
    model_ref.as_ref().map(f)
}

fn set_global_model(model: MarkovModel) {
    unsafe {
        *MODEL.0.get() = Some(model);
    }
}

const FRAME_MAGIC_NIBBLE: u8 = 0xA0;
const AC_TOP: u64 = 0xFFFF_FFFF;
const AC_HALF: u64 = 0x8000_0000;
const AC_QUARTER: u64 = 0x4000_0000;
const AC_THREE_QUARTER: u64 = 0xC000_0000;
const MAX_SUCCESSORS: usize = 4096;
const MAX_TOTAL_FREQ: u64 = 60_000;

fn normalize_word(s: &str) -> String {
    let filtered: String = s
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphabetic() || *c == '-')
        .map(|c| if c == 'ё' { 'е' } else { c })
        .collect();
    filtered.trim_matches('-').to_string()
}

fn tokenize_corpus_with_punct(text: &str) -> Vec<(String, bool, bool)> {
    let mut out = Vec::new();
    for raw in text.split_whitespace() {
        let has_comma_after = raw.ends_with(',');
        let has_eos_after = raw.ends_with('.') || raw.ends_with('!') || raw.ends_with('?');
        let w = normalize_word(raw);
        if !w.is_empty() {
            out.push((w, has_comma_after, has_eos_after));
        }
    }
    out
}

fn salt_mask_byte(salt: u8, idx: usize) -> u8 {
    let mut x = (salt as u32).wrapping_mul(0x9E37_79B1) ^ ((idx as u32).wrapping_mul(0x85EB_CA6B));
    x ^= x >> 13;
    x = x.wrapping_mul(0xC2B2_AE35);
    (x ^ (x >> 16)) as u8
}

fn scale_and_sort_freqs(counts: HashMap<u32, u32>) -> Vec<(u32, u32)> {
    let mut list: Vec<(u32, u32)> = counts.into_iter().collect();
    list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    if list.len() > MAX_SUCCESSORS {
        list.truncate(MAX_SUCCESSORS);
    }
    let sum: u64 = list.iter().map(|&(_, f)| f as u64).sum();
    if sum > MAX_TOTAL_FREQ {
        for item in &mut list {
            item.1 = ((item.1 as u64 * MAX_TOTAL_FREQ) / sum).max(1) as u32;
        }
    }
    list
}

fn crc8_atm(data: &[u8]) -> u8 {
    let mut crc: u8 = 0xFF;
    for &b in data {
        crc ^= b;
        for _ in 0..8 {
            if (crc & 0x80) != 0 {
                crc = (crc << 1) ^ 0x07;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(f) => {
            let cap = f.to_uppercase().collect::<String>() + chars.as_str();
            if normalize_word(&cap) == s {
                cap
            } else {
                s.to_string()
            }
        }
    }
}

struct BitReader<'a> {
    data: &'a [u8],
    bit_pos: usize,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, bit_pos: 0 }
    }

    fn next_bit(&mut self) -> u64 {
        let byte_idx = self.bit_pos / 8;
        let bit_idx = 7 - (self.bit_pos % 8);
        self.bit_pos += 1;
        if byte_idx < self.data.len() {
            ((self.data[byte_idx] >> bit_idx) & 1) as u64
        } else {
            (self.bit_pos & 1) as u64
        }
    }
}

#[inline]
fn push_bit_plus_follow(bits: &mut Vec<u8>, bit: u8, pending: &mut usize) {
    bits.push(bit);
    let follow = bit ^ 1;
    for _ in 0..*pending {
        bits.push(follow);
    }
    *pending = 0;
}

fn build_model(text: &str) -> Result<MarkovModel, String> {
    let parsed = tokenize_corpus_with_punct(text);
    if parsed.len() < 32 {
        return Err("Corpus too small".into());
    }
    let mut unique_set: HashSet<String> = HashSet::new();
    for (t, _, _) in &parsed {
        unique_set.insert(t.clone());
    }
    if unique_set.len() < 16 {
        return Err("Not enough unique words".into());
    }

    let mut vocab: Vec<String> = unique_set.into_iter().collect();
    vocab.sort();
    if vocab.iter().any(|w| w.len() > u16::MAX as usize) {
        return Err("Dictionary contains a word exceeding maximum length".into());
    }
    let vocab_map: HashMap<String, u32> = vocab
        .iter()
        .enumerate()
        .map(|(i, w)| (w.clone(), i as u32))
        .collect();
    let ids: Vec<u32> = parsed.iter().map(|(t, _, _)| vocab_map[t]).collect();

    let mut uni_counts: HashMap<u32, u32> = HashMap::new();
    let mut bi_counts: HashMap<u32, HashMap<u32, u32>> = HashMap::new();
    let mut tri_counts: HashMap<u64, HashMap<u32, u32>> = HashMap::new();
    let mut comma_before_stats: HashMap<u32, (u32, u32)> = HashMap::new();
    let mut eos_stats: HashMap<u32, (u32, u32)> = HashMap::new();

    for i in 0..ids.len() {
        let wid = ids[i];
        *uni_counts.entry(wid).or_insert(0) += 1;

        let e_entry = eos_stats.entry(wid).or_insert((0, 0));
        e_entry.1 += 1;
        if parsed[i].2 {
            e_entry.0 += 1;
        }
        if i >= 1 {
            let c_entry = comma_before_stats.entry(wid).or_insert((0, 0));
            c_entry.1 += 1;
            if parsed[i - 1].1 {
                c_entry.0 += 1;
            }
            *bi_counts.entry(ids[i - 1]).or_default().entry(wid).or_insert(0) += 1;
        }
        if i >= 2 {
            let key = ((ids[i - 2] as u64) << 32) | (ids[i - 1] as u64);
            *tri_counts.entry(key).or_default().entry(wid).or_insert(0) += 1;
        }
    }

    let comma_before: HashSet<u32> = comma_before_stats
        .into_iter()
        .filter(|(_, (hits, total))| *total >= 2 && (*hits * 100) / *total >= 45)
        .map(|(wid, _)| wid)
        .collect();
    let eos_words: HashSet<u32> = eos_stats
        .into_iter()
        .filter(|(_, (hits, total))| *total >= 2 && (*hits * 100) / *total >= 35)
        .map(|(wid, _)| wid)
        .collect();

    let unigram = scale_and_sort_freqs(uni_counts);
    let bigram: HashMap<u32, Vec<(u32, u32)>> = bi_counts
        .into_iter()
        .map(|(k, v)| (k, scale_and_sort_freqs(v)))
        .collect();
    let trigram: HashMap<u64, Vec<(u32, u32)>> = tri_counts
        .into_iter()
        .filter(|(_, v)| v.len() >= 2)
        .map(|(k, v)| (k, scale_and_sort_freqs(v)))
        .collect();

    let mut hasher = Sha256::new();
    hasher.update(b"markov-v2:");
    for w in &vocab {
        hasher.update(w.as_bytes());
        hasher.update(b"\n");
    }
    hasher.update(b":uni:");
    for &(wid, freq) in &unigram {
        hasher.update(wid.to_le_bytes());
        hasher.update(freq.to_le_bytes());
    }
    hasher.update(b":bi:");
    let mut bi_keys: Vec<u32> = bigram.keys().copied().collect();
    bi_keys.sort_unstable();
    for k in bi_keys {
        hasher.update(k.to_le_bytes());
        for &(wid, freq) in &bigram[&k] {
            hasher.update(wid.to_le_bytes());
            hasher.update(freq.to_le_bytes());
        }
    }
    hasher.update(b":tri:");
    let mut tri_keys: Vec<u64> = trigram.keys().copied().collect();
    tri_keys.sort_unstable();
    for k in tri_keys {
        hasher.update(k.to_le_bytes());
        for &(wid, freq) in &trigram[&k] {
            hasher.update(wid.to_le_bytes());
            hasher.update(freq.to_le_bytes());
        }
    }
    hasher.update(b":cb:");
    let mut cb_sorted: Vec<u32> = comma_before.iter().copied().collect();
    cb_sorted.sort_unstable();
    for id in cb_sorted {
        hasher.update(id.to_le_bytes());
    }
    hasher.update(b":eos:");
    let mut eos_sorted: Vec<u32> = eos_words.iter().copied().collect();
    eos_sorted.sort_unstable();
    for id in eos_sorted {
        hasher.update(id.to_le_bytes());
    }
    let model_sha256 = hex_encode(&hasher.finalize());

    let model = MarkovModel {
        version: 2,
        model_sha256,
        vocab,
        unigram,
        bigram,
        trigram,
        comma_before,
        eos_words,
        vocab_map,
    };

    let max_probe = model.vocab.len().saturating_mul(2).max(64);
    for &(start_w, _) in model.unigram.iter().take(16) {
        let mut w0: Option<u32> = None;
        let mut w1: Option<u32> = Some(start_w);
        let mut found_branch = false;
        for _ in 0..max_probe {
            let cands = model.candidates_for(w0, w1);
            if cands.len() >= 2 {
                found_branch = true;
                break;
            }
            let Some(&(next_w, _)) = cands.first() else {
                break;
            };
            w0 = w1;
            w1 = Some(next_w);
        }
        if !found_branch {
            return Err("Dictionary transitions cannot encode data".into());
        }
    }

    Ok(model)
}

fn markov_obfuscate(bytes: &[u8], model: &MarkovModel) -> Result<Vec<u8>, ()> {
    if bytes.is_empty() || bytes.len() > 0xFF_FFFF || model.unigram.len() < 2 {
        return Err(());
    }

    let mut salt = 0u8;
    unsafe { random_bytes(&mut salt as *mut u8, 1) };

    let inner = if bytes.len() <= 0x0FFF {
        let mut v = Vec::with_capacity(3 + bytes.len());
        v.push(FRAME_MAGIC_NIBBLE | (((bytes.len() >> 8) & 0x0F) as u8));
        v.push((bytes.len() & 0xFF) as u8);
        v.push(0);
        v.extend_from_slice(bytes);
        v[2] = crc8_atm(&v);
        v
    } else {
        let mut v = Vec::with_capacity(5 + bytes.len());
        v.push(0xB0);
        v.push(((bytes.len() >> 16) & 0xFF) as u8);
        v.push(((bytes.len() >> 8) & 0xFF) as u8);
        v.push((bytes.len() & 0xFF) as u8);
        v.push(0);
        v.extend_from_slice(bytes);
        v[4] = crc8_atm(&v);
        v
    };

    let mut frame = Vec::with_capacity(1 + inner.len());
    frame.push(salt);
    for (idx, b) in inner.into_iter().enumerate() {
        frame.push(b ^ salt_mask_byte(salt, idx));
    }

    let target_bits = frame.len() * 8 + 32;
    let mut reader = BitReader::new(&frame);

    let mut low: u64 = 0;
    let mut high: u64 = AC_TOP;
    let mut value: u64 = 0;
    for _ in 0..32 {
        value = (value << 1) | reader.next_bit();
    }

    let mut w0: Option<u32> = None;
    let mut w1: Option<u32> = None;
    let mut out_ids: Vec<u32> = Vec::new();
    let max_steps = frame.len() * 256 + 1024;

    while reader.bit_pos < target_bits && out_ids.len() < max_steps {
        let cands = model.candidates_for(w0, w1);
        let total: u64 = cands.iter().map(|&(_, f)| f as u64).sum();
        if total == 0 {
            return Err(());
        }

        let range = high - low + 1;
        let scaled = ((value - low + 1) * total - 1) / range;

        let mut cum_low: u64 = 0;
        let mut chosen = cands[0];
        let mut cum_high: u64 = cands[0].1 as u64;
        for &(word_id, freq) in cands {
            let next_cum = cum_low + freq as u64;
            if scaled < next_cum {
                chosen = (word_id, freq);
                cum_high = next_cum;
                break;
            }
            cum_low = next_cum;
        }

        out_ids.push(chosen.0);
        w0 = w1;
        w1 = Some(chosen.0);

        high = low + (range * cum_high) / total - 1;
        low = low + (range * cum_low) / total;

        loop {
            if high < AC_HALF {
            } else if low >= AC_HALF {
                value -= AC_HALF;
                low -= AC_HALF;
                high -= AC_HALF;
            } else if low >= AC_QUARTER && high < AC_THREE_QUARTER {
                value -= AC_QUARTER;
                low -= AC_QUARTER;
                high -= AC_QUARTER;
            } else {
                break;
            }
            low <<= 1;
            high = (high << 1) | 1;
            value = (value << 1) | reader.next_bit();
        }
    }

    if reader.bit_pos < target_bits {
        return Err(());
    }

    let mut words: Vec<String> = Vec::with_capacity(out_ids.len());
    let mut sentence_start = true;
    let mut since_eos = 0usize;

    for (idx, &wid) in out_ids.iter().enumerate() {
        if !sentence_start && since_eos >= 2 && model.comma_before.contains(&wid) {
            if let Some(prev) = words.last_mut() {
                if !prev.ends_with(',') && !prev.ends_with('.') {
                    prev.push(',');
                }
            }
        }
        let mut w = model.vocab[wid as usize].clone();
        if sentence_start {
            w = capitalize(&w);
            sentence_start = false;
        }
        since_eos += 1;

        let is_last = idx + 1 == out_ids.len();
        if !is_last && since_eos >= 8 && model.eos_words.contains(&wid) {
            w.push('.');
            sentence_start = true;
            since_eos = 0;
        }
        words.push(w);
    }

    let mut text = words.join(" ");
    if !text.ends_with('.') {
        text.push('.');
    }
    Ok(text.into_bytes())
}

fn markov_deobfuscate(text: &str, model: &MarkovModel) -> Result<Vec<u8>, ()> {
    if text.trim().is_empty() || !text.contains(' ') {
        return Err(());
    }
    let mut word_ids = Vec::new();
    for raw in text.split_whitespace() {
        let t = normalize_word(raw);
        if t.is_empty() {
            continue;
        }
        let &id = model.vocab_map.get(&t).ok_or(())?;
        word_ids.push(id);
    }
    if word_ids.len() < 4 {
        return Err(());
    }

    let mut low: u64 = 0;
    let mut high: u64 = AC_TOP;
    let mut pending: usize = 0;
    let mut bits: Vec<u8> = Vec::with_capacity(word_ids.len() * 6);

    let mut w0: Option<u32> = None;
    let mut w1: Option<u32> = None;

    for &wid in &word_ids {
        let cands = model.candidates_for(w0, w1);
        let total: u64 = cands.iter().map(|&(_, f)| f as u64).sum();
        if total == 0 {
            return Err(());
        }

        let mut cum_low: u64 = 0;
        let mut cum_high: Option<u64> = None;
        for &(cand_id, freq) in cands {
            let next_cum = cum_low + freq as u64;
            if cand_id == wid {
                cum_high = Some(next_cum);
                break;
            }
            cum_low = next_cum;
        }

        let cum_high = cum_high.ok_or(())?;
        let range = high - low + 1;
        high = low + (range * cum_high) / total - 1;
        low = low + (range * cum_low) / total;

        loop {
            if high < AC_HALF {
                push_bit_plus_follow(&mut bits, 0, &mut pending);
            } else if low >= AC_HALF {
                push_bit_plus_follow(&mut bits, 1, &mut pending);
                low -= AC_HALF;
                high -= AC_HALF;
            } else if low >= AC_QUARTER && high < AC_THREE_QUARTER {
                pending += 1;
                low -= AC_QUARTER;
                high -= AC_QUARTER;
            } else {
                break;
            }
            low <<= 1;
            high = (high << 1) | 1;
        }

        w0 = w1;
        w1 = Some(wid);
    }

    pending += 1;
    if low < AC_QUARTER {
        push_bit_plus_follow(&mut bits, 0, &mut pending);
    } else {
        push_bit_plus_follow(&mut bits, 1, &mut pending);
    }

    let byte_len = bits.len() / 8;
    let mut bytes = Vec::with_capacity(byte_len);
    for chunk in bits.chunks_exact(8) {
        let mut b = 0u8;
        for (i, &bit) in chunk.iter().enumerate() {
            b |= bit << (7 - i);
        }
        bytes.push(b);
    }

    if bytes.len() < 4 {
        return Err(());
    }
    let salt = bytes[0];
    let mut inner = Vec::with_capacity(bytes.len() - 1);
    for (idx, &b) in bytes[1..].iter().enumerate() {
        inner.push(b ^ salt_mask_byte(salt, idx));
    }

    let (hdr_len, payload_len, crc_idx) = if (inner[0] & 0xF0) == FRAME_MAGIC_NIBBLE && inner.len() >= 3 {
        let len = (((inner[0] & 0x0F) as usize) << 8) | (inner[1] as usize);
        (3usize, len, 2usize)
    } else if inner[0] == 0xB0 && inner.len() >= 5 {
        let len = ((inner[1] as usize) << 16) | ((inner[2] as usize) << 8) | (inner[3] as usize);
        (5usize, len, 4usize)
    } else {
        return Err(());
    };
    if payload_len == 0 || inner.len() < hdr_len + payload_len {
        return Err(());
    }
    let expected_crc = inner[crc_idx];
    let mut check_buf = Vec::with_capacity(hdr_len + payload_len);
    check_buf.extend_from_slice(&inner[..hdr_len]);
    check_buf[crc_idx] = 0;
    check_buf.extend_from_slice(&inner[hdr_len..hdr_len + payload_len]);
    if expected_crc != crc8_atm(&check_buf) {
        return Err(());
    }

    Ok(inner[hdr_len..hdr_len + payload_len].to_vec())
}

const MWBM_MAGIC: &[u8; 4] = b"MWBM";
const MWBM_VERSION: u8 = 2;

fn write_u16(buf: &mut Vec<u8>, v: u16) {
    buf.extend_from_slice(&v.to_le_bytes());
}
fn write_u32(buf: &mut Vec<u8>, v: u32) {
    buf.extend_from_slice(&v.to_le_bytes());
}
fn write_u64(buf: &mut Vec<u8>, v: u64) {
    buf.extend_from_slice(&v.to_le_bytes());
}

fn read_u16(data: &[u8], pos: &mut usize) -> Option<u16> {
    let end = pos.checked_add(2)?;
    let arr: [u8; 2] = data.get(*pos..end)?.try_into().ok()?;
    *pos = end;
    Some(u16::from_le_bytes(arr))
}
fn read_u32(data: &[u8], pos: &mut usize) -> Option<u32> {
    let end = pos.checked_add(4)?;
    let arr: [u8; 4] = data.get(*pos..end)?.try_into().ok()?;
    *pos = end;
    Some(u32::from_le_bytes(arr))
}
fn read_u64(data: &[u8], pos: &mut usize) -> Option<u64> {
    let end = pos.checked_add(8)?;
    let arr: [u8; 8] = data.get(*pos..end)?.try_into().ok()?;
    *pos = end;
    Some(u64::from_le_bytes(arr))
}

fn encode_model_bin(model: &MarkovModel) -> Vec<u8> {
    let mut raw = Vec::with_capacity(64 * 1024);
    raw.extend_from_slice(MWBM_MAGIC);
    raw.push(MWBM_VERSION);

    let sha_bytes = model.model_sha256.as_bytes();
    write_u16(&mut raw, sha_bytes.len().min(u16::MAX as usize) as u16);
    raw.extend_from_slice(&sha_bytes[..sha_bytes.len().min(u16::MAX as usize)]);

    write_u32(&mut raw, model.vocab.len() as u32);
    for w in &model.vocab {
        let wb = w.as_bytes();
        write_u16(&mut raw, wb.len() as u16);
        raw.extend_from_slice(wb);
    }

    write_u32(&mut raw, model.comma_before.len() as u32);
    for &id in &model.comma_before {
        write_u32(&mut raw, id);
    }

    write_u32(&mut raw, model.eos_words.len() as u32);
    for &id in &model.eos_words {
        write_u32(&mut raw, id);
    }

    write_u32(&mut raw, model.unigram.len() as u32);
    for &(id, freq) in &model.unigram {
        write_u32(&mut raw, id);
        write_u32(&mut raw, freq);
    }

    write_u32(&mut raw, model.bigram.len() as u32);
    for (&k, list) in &model.bigram {
        write_u32(&mut raw, k);
        write_u32(&mut raw, list.len() as u32);
        for &(id, freq) in list {
            write_u32(&mut raw, id);
            write_u32(&mut raw, freq);
        }
    }

    write_u32(&mut raw, model.trigram.len() as u32);
    for (&k, list) in &model.trigram {
        write_u64(&mut raw, k);
        write_u32(&mut raw, list.len() as u32);
        for &(id, freq) in list {
            write_u32(&mut raw, id);
            write_u32(&mut raw, freq);
        }
    }

    lz4_flex::compress_prepend_size(&raw)
}

fn decode_model_bin(compressed: &[u8]) -> Option<MarkovModel> {
    let raw = lz4_flex::decompress_size_prepended(compressed).ok()?;
    let mut pos = 0usize;
    if raw.get(pos..pos + 4)? != MWBM_MAGIC {
        return None;
    }
    pos += 4;
    let version = *raw.get(pos)?;
    pos += 1;
    if version != MWBM_VERSION {
        return None;
    }

    let sha_len = read_u16(&raw, &mut pos)? as usize;
    let sha_end = pos.checked_add(sha_len)?;
    let model_sha256 = std::str::from_utf8(raw.get(pos..sha_end)?).ok()?.to_string();
    pos = sha_end;

    let vocab_len = read_u32(&raw, &mut pos)? as usize;
    let mut vocab = Vec::with_capacity(vocab_len.min(500_000));
    for _ in 0..vocab_len {
        let wl = read_u16(&raw, &mut pos)? as usize;
        let we = pos.checked_add(wl)?;
        let w = std::str::from_utf8(raw.get(pos..we)?).ok()?.to_string();
        pos = we;
        vocab.push(w);
    }

    let comma_len = read_u32(&raw, &mut pos)? as usize;
    let mut comma_before = HashSet::with_capacity(comma_len.min(100_000));
    for _ in 0..comma_len {
        comma_before.insert(read_u32(&raw, &mut pos)?);
    }

    let eos_len = read_u32(&raw, &mut pos)? as usize;
    let mut eos_words = HashSet::with_capacity(eos_len.min(100_000));
    for _ in 0..eos_len {
        eos_words.insert(read_u32(&raw, &mut pos)?);
    }

    let uni_len = read_u32(&raw, &mut pos)? as usize;
    let mut unigram = Vec::with_capacity(uni_len.min(100_000));
    for _ in 0..uni_len {
        unigram.push((read_u32(&raw, &mut pos)?, read_u32(&raw, &mut pos)?));
    }

    let bi_len = read_u32(&raw, &mut pos)? as usize;
    let mut bigram = HashMap::with_capacity(bi_len.min(200_000));
    for _ in 0..bi_len {
        let k = read_u32(&raw, &mut pos)?;
        let ll = read_u32(&raw, &mut pos)? as usize;
        let mut list = Vec::with_capacity(ll.min(4096));
        for _ in 0..ll {
            list.push((read_u32(&raw, &mut pos)?, read_u32(&raw, &mut pos)?));
        }
        bigram.insert(k, list);
    }

    let tri_len = read_u32(&raw, &mut pos)? as usize;
    let mut trigram = HashMap::with_capacity(tri_len.min(500_000));
    for _ in 0..tri_len {
        let k = read_u64(&raw, &mut pos)?;
        let ll = read_u32(&raw, &mut pos)? as usize;
        let mut list = Vec::with_capacity(ll.min(4096));
        for _ in 0..ll {
            list.push((read_u32(&raw, &mut pos)?, read_u32(&raw, &mut pos)?));
        }
        trigram.insert(k, list);
    }

    let mut model = MarkovModel {
        version: 2,
        model_sha256,
        vocab,
        unigram,
        bigram,
        trigram,
        comma_before,
        eos_words,
        vocab_map: HashMap::new(),
    };
    model.init_maps();
    Some(model)
}

#[no_mangle]
pub unsafe extern "C" fn init_dict(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    let Ok(mut model) = serde_json::from_slice::<MarkovModel>(slice) else {
        return 0;
    };
    model.init_maps();
    set_global_model(model);
    1
}

#[no_mangle]
pub unsafe extern "C" fn init_dict_bin(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    let Some(model) = decode_model_bin(slice) else {
        return 0;
    };
    set_global_model(model);
    1
}

#[no_mangle]
pub unsafe extern "C" fn build_model_json(ptr: *const u8, len: usize) -> i64 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    let Ok(text) = std::str::from_utf8(slice) else {
        return 0;
    };
    let Ok(model) = build_model(text) else {
        return 0;
    };
    let Ok(json_bytes) = serde_json::to_vec(&model) else {
        return 0;
    };
    set_global_model(model);
    pack_result(json_bytes)
}

#[no_mangle]
pub unsafe extern "C" fn build_model_bin(ptr: *const u8, len: usize) -> i64 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    let Ok(text) = std::str::from_utf8(slice) else {
        return 0;
    };
    let Ok(model) = build_model(text) else {
        return 0;
    };
    let bin_bytes = encode_model_bin(&model);
    let meta = serde_json::json!({
        "model_sha256": model.model_sha256,
        "vocab": model.vocab,
    });
    let Ok(meta_bytes) = serde_json::to_vec(&meta) else {
        return 0;
    };
    set_global_model(model);

    let mut combined = Vec::with_capacity(4 + meta_bytes.len() + bin_bytes.len());
    write_u32(&mut combined, meta_bytes.len() as u32);
    combined.extend_from_slice(&meta_bytes);
    combined.extend_from_slice(&bin_bytes);
    pack_result(combined)
}

#[no_mangle]
pub unsafe extern "C" fn detect(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    let Ok(text) = std::str::from_utf8(slice) else {
        return 0;
    };
    with_model(|model| if markov_deobfuscate(text, model).is_ok() { 1 } else { 0 }).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn obfuscate(ptr: *const u8, len: usize) -> i64 {
    if ptr.is_null() {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    with_model(|model| match markov_obfuscate(slice, model) {
        Ok(bytes) => pack_result(bytes),
        Err(_) => 0,
    })
    .unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn deobfuscate(ptr: *const u8, len: usize) -> i64 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    let Ok(text) = std::str::from_utf8(slice) else {
        return 0;
    };
    with_model(|model| match markov_deobfuscate(text, model) {
        Ok(bytes) => pack_result(bytes),
        Err(_) => 0,
    })
    .unwrap_or(0)
}
