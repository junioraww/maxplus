use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

const RU_CHARS: [char; 64] = [
    'а', 'б', 'в', 'г', 'д', 'е', 'ж', 'з', 'и', 'й', 'к', 'л', 'м', 'н', 'о', 'п',
    'р', 'с', 'т', 'у', 'ф', 'х', 'ц', 'ч', 'ш', 'щ', 'ъ', 'ы', 'ь', 'э', 'ю', 'я',
    'А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З', 'И', 'Й', 'К', 'Л', 'М', 'Н', 'О', 'П',
    'Р', 'С', 'Т', 'У', 'Ф', 'Х', 'Ц', 'Ч', 'Ш', 'Щ', 'Ъ', 'Ы', 'Ь', 'Э', 'Ю', 'Я',
];

#[inline]
fn ru_char_index(c: char) -> Option<usize> {
    let cp = c as u32;
    if (0x0430..=0x044F).contains(&cp) {
        Some((cp - 0x0430) as usize)
    } else if (0x0410..=0x042F).contains(&cp) {
        Some((cp - 0x0410 + 32) as usize)
    } else {
        None
    }
}

#[inline]
fn keystream_block(seed: &[u8; 4], block_idx: u32) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"ru-obf-ws-v1");
    hasher.update(seed);
    hasher.update(block_idx.to_le_bytes());
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

pub struct RussianObfuscator;

impl RussianObfuscator {
    pub fn detect(text: &str) -> bool {
        let mut count = 0usize;
        for c in text.chars() {
            if c == ' ' {
                continue;
            }
            let Some(idx) = ru_char_index(c) else {
                return false;
            };
            if count < 4 && (idx & 1) != 0 {
                return false;
            }
            count += 1;
        }
        count >= 6
    }

    pub fn obfuscate(bytes: &[u8]) -> String {
        let mut rng = rand::thread_rng();
        let total_chars = 4 + (bytes.len() * 8 + 5) / 6;
        let mut raw_letters = Vec::with_capacity(total_chars);

        let mut seed = [0u8; 4];
        for s in &mut seed {
            let idx = rng.gen_range(0..32) * 2;
            *s = idx as u8;
            raw_letters.push(RU_CHARS[idx]);
        }

        let mut bit_buffer: u32 = 0;
        let mut bit_count = 0;
        let mut ks_block = [0u8; 32];

        for (i, &b) in bytes.iter().enumerate() {
            let pos_in_block = i & 31;
            if pos_in_block == 0 {
                ks_block = keystream_block(&seed, (i >> 5) as u32);
            }
            let wb = b ^ ks_block[pos_in_block];
            bit_buffer = (bit_buffer << 8) | (wb as u32);
            bit_count += 8;
            while bit_count >= 6 {
                bit_count -= 6;
                let idx = ((bit_buffer >> bit_count) & 0x3F) as usize;
                raw_letters.push(RU_CHARS[idx]);
                bit_buffer &= (1 << bit_count) - 1;
            }
        }

        if bit_count > 0 {
            let idx = ((bit_buffer << (6 - bit_count)) & 0x3F) as usize;
            raw_letters.push(RU_CHARS[idx]);
        }

        let mut out = String::with_capacity(raw_letters.len() * 2 + raw_letters.len() / 4);
        let mut pos = 0;
        while pos < raw_letters.len() {
            if pos > 0 {
                out.push(' ');
            }
            let word_len = rng.gen_range(3..=8).min(raw_letters.len() - pos);
            for &ch in &raw_letters[pos..pos + word_len] {
                out.push(ch);
            }
            pos += word_len;
        }
        out
    }

    pub fn deobfuscate(text: &str) -> Result<Vec<u8>, String> {
        let mut seed = [0u8; 4];
        let mut seed_len = 0usize;
        let mut bit_buffer: u32 = 0;
        let mut bit_count = 0;
        let mut raw_bytes = Vec::with_capacity(text.len() / 2);
        let mut ks_block = [0u8; 32];

        for c in text.chars() {
            if c == ' ' {
                continue;
            }
            let idx = ru_char_index(c).ok_or("Invalid character in Russian obfuscated text")?;
            if seed_len < 4 {
                seed[seed_len] = idx as u8;
                seed_len += 1;
                continue;
            }
            bit_buffer = (bit_buffer << 6) | (idx as u32);
            bit_count += 6;
            if bit_count >= 8 {
                bit_count -= 8;
                let wb = ((bit_buffer >> bit_count) & 0xFF) as u8;
                bit_buffer &= (1 << bit_count) - 1;
                let byte_idx = raw_bytes.len();
                let pos_in_block = byte_idx & 31;
                if pos_in_block == 0 {
                    ks_block = keystream_block(&seed, (byte_idx >> 5) as u32);
                }
                raw_bytes.push(wb ^ ks_block[pos_in_block]);
            }
        }

        if seed_len < 4 || raw_bytes.is_empty() {
            return Err("Text too short for Russian deobfuscation".into());
        }

        Ok(raw_bytes)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MarkovModel {
    pub version: u8,
    pub model_sha256: String,
    pub vocab: Vec<String>,
    pub unigram: Vec<(u32, u32)>,
    pub bigram: HashMap<u32, Vec<(u32, u32)>>,
    pub trigram: HashMap<u64, Vec<(u32, u32)>>,
    #[serde(default)]
    pub comma_before: HashSet<u32>,
    #[serde(default)]
    pub eos_words: HashSet<u32>,
    #[serde(skip)]
    pub vocab_map: HashMap<String, u32>,
}

impl MarkovModel {
    pub fn init_maps(&mut self) {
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

pub struct MarkovObfuscator;

const FRAME_MAGIC_NIBBLE: u8 = 0xA0;
const AC_TOP: u64 = 0xFFFF_FFFF;
const AC_HALF: u64 = 0x8000_0000;
const AC_QUARTER: u64 = 0x4000_0000;
const AC_THREE_QUARTER: u64 = 0xC000_0000;
const MAX_SUCCESSORS: usize = 4096;
const MAX_TOTAL_FREQ: u64 = 60_000;

fn normalize_word(s: &str) -> String {
    let filtered: String = s
        .chars()
        .filter(|c| c.is_alphabetic() || *c == '-')
        .flat_map(|c| c.to_lowercase())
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

impl MarkovObfuscator {
    pub fn build_model(text: &str) -> Result<MarkovModel, String> {
        let parsed = tokenize_corpus_with_punct(text);
        if parsed.len() < 32 {
            return Err(format!(
                "Corpus too small: need at least 32 words, got {}",
                parsed.len()
            ));
        }

        let mut unique_set: HashSet<String> = HashSet::new();
        for (t, _, _) in &parsed {
            unique_set.insert(t.clone());
        }
        if unique_set.len() < 16 {
            return Err(format!(
                "Not enough unique words: need at least 16, got {}",
                unique_set.len()
            ));
        }

        let mut vocab: Vec<String> = unique_set.into_iter().collect();
        vocab.sort();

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
        let model_sha256 = hex::encode(hasher.finalize());

        Ok(MarkovModel {
            version: 2,
            model_sha256,
            vocab,
            unigram,
            bigram,
            trigram,
            comma_before,
            eos_words,
            vocab_map,
        })
    }

    pub fn detect(text: &str, model: &MarkovModel) -> bool {
        Self::deobfuscate(text, model).is_ok()
    }

    pub fn obfuscate(bytes: &[u8], model: &MarkovModel) -> Result<String, String> {
        if bytes.len() > 0x0FFF {
            return Err("Payload too large for Markov framing".into());
        }
        if model.unigram.len() < 2 {
            return Err("Markov model has insufficient vocabulary".into());
        }

        let salt: u8 = rand::thread_rng().gen();
        let mut inner = Vec::with_capacity(3 + bytes.len());
        inner.push(FRAME_MAGIC_NIBBLE | (((bytes.len() >> 8) & 0x0F) as u8));
        inner.push((bytes.len() & 0xFF) as u8);
        inner.push(0);
        inner.extend_from_slice(bytes);
        inner[2] = crc8_atm(&inner);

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
        let max_steps = frame.len() * 32 + 256;

        while reader.bit_pos < target_bits && out_ids.len() < max_steps {
            let cands = model.candidates_for(w0, w1);
            let total: u64 = cands.iter().map(|&(_, f)| f as u64).sum();
            if total == 0 {
                return Err("Empty candidate distribution in Markov model".into());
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
                    // MSB is 0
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
            return Err("Failed to encode all bits within step limit".into());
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
        Ok(text)
    }

    pub fn deobfuscate(text: &str, model: &MarkovModel) -> Result<Vec<u8>, String> {
        if text.trim().is_empty() || !text.contains(' ') {
            return Err("Empty or single-word text for Markov deobfuscation".into());
        }
        let mut word_ids = Vec::new();
        for raw in text.split_whitespace() {
            let t = normalize_word(raw);
            if t.is_empty() {
                continue;
            }
            let &id = model
                .vocab_map
                .get(&t)
                .ok_or_else(|| format!("Word not found in Markov vocabulary: {t}"))?;
            word_ids.push(id);
        }
        if word_ids.len() < 4 {
            return Err("Too few words for Markov deobfuscation".into());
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
                return Err("Empty candidate distribution in Markov model".into());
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

            let cum_high = cum_high.ok_or_else(|| "Unexpected transition in cover text".to_string())?;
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
            return Err("Invalid Markov frame header".into());
        }
        let salt = bytes[0];
        let mut inner = Vec::with_capacity(bytes.len() - 1);
        for (idx, &b) in bytes[1..].iter().enumerate() {
            inner.push(b ^ salt_mask_byte(salt, idx));
        }

        if inner.len() < 3 || (inner[0] & 0xF0) != FRAME_MAGIC_NIBBLE {
            return Err("Invalid Markov frame header".into());
        }
        let payload_len = (((inner[0] & 0x0F) as usize) << 8) | (inner[1] as usize);
        if inner.len() < 3 + payload_len {
            return Err("Truncated Markov frame".into());
        }
        let expected_crc = inner[2];
        let mut check_buf = Vec::with_capacity(3 + payload_len);
        check_buf.push(inner[0]);
        check_buf.push(inner[1]);
        check_buf.push(0);
        check_buf.extend_from_slice(&inner[3..3 + payload_len]);
        let actual_crc = crc8_atm(&check_buf);
        if expected_crc != actual_crc {
            return Err(format!(
                "Markov frame CRC mismatch (len={}, expected={:#04x}, actual={:#04x})",
                payload_len, expected_crc, actual_crc
            ));
        }

        Ok(inner[3..3 + payload_len].to_vec())
    }
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_russian_roundtrip_various_lengths() {
        for len in [1, 2, 3, 5, 7, 10, 11, 16, 22, 33, 64, 128] {
            let original: Vec<u8> = (0..len).map(|i| (i * 17) as u8).collect();
            let obfuscated = RussianObfuscator::obfuscate(&original);
            assert!(RussianObfuscator::detect(&obfuscated));

            let deobfuscated = RussianObfuscator::deobfuscate(&obfuscated).unwrap();
            assert_eq!(deobfuscated, original, "Failed for length {}", len);
        }
    }

    #[test]
    fn test_russian_detect_rejects_plain_text() {
        assert!(!RussianObfuscator::detect("Hello world"));
        assert!(!RussianObfuscator::detect("Привет мир, как дела?"));
        assert!(!RussianObfuscator::detect(""));
    }

    const SAMPLE_CORPUS: &str = "
        Я помню чудное мгновенье передо мной явилась ты как мимолетное виденье
        как гений чистой красоты в томленьях грусти безнадежной в тревогах шумной суеты
        звучал мне долго голос нежный и снились милые черты шли годы бурь порыв мятежный
        рассеял прежние мечты и я забыл твой голос нежный твои небесные черты
        в глуши во мраке заточенья тянулись тихо дни мои без божества без вдохновенья
        без слез без жизни без любви душе настало пробужденье и вот опять явилась ты
        как мимолетное виденье как гений чистой красоты и сердце бьется в упоенье
        и для него воскресли вновь и божество и вдохновенье и жизнь и слезы и любовь
        у лукоморья дуб зеленый златая цепь на дубе том и днем и ночью кот ученый
        все ходит по цепи кругом идет направо песнь заводит налево сказку говорит
        там чудеса там леший бродит русалка на ветвях сидит там на неведомых дорожках
        следы невиданных зверей избушка там на курьих ножках стоит без окон без дверей
    ";

    #[test]
    fn test_markov_roundtrip_various_lengths() {
        let model = MarkovObfuscator::build_model(SAMPLE_CORPUS).expect("build model");
        for len in [0, 1, 2, 7, 16, 33, 64, 256, 1024] {
            let payload: Vec<u8> = (0..len).map(|i| ((i * 73 + 19) & 0xFF) as u8).collect();
            let cover = MarkovObfuscator::obfuscate(&payload, &model).expect("obfuscate");
            let res = MarkovObfuscator::deobfuscate(&cover, &model);
            assert!(
                MarkovObfuscator::detect(&cover, &model),
                "detect failed for len={}, cover={:?}, deobf={:?}",
                len,
                cover,
                res
            );
            let decoded = res.expect("deobfuscate");
            assert_eq!(decoded, payload, "roundtrip mismatch for len={}", len);
        }
    }

    #[test]
    fn test_markov_json_roundtrip_and_init_maps() {
        let model = MarkovObfuscator::build_model(SAMPLE_CORPUS).expect("build model");
        let json = serde_json::to_string(&model).expect("serialize");
        let mut loaded: MarkovModel = serde_json::from_str(&json).expect("deserialize");
        loaded.init_maps();

        let payload = b"secret-handshake-payload-v2";
        let cover = MarkovObfuscator::obfuscate(payload, &model).expect("obfuscate");
        let decoded = MarkovObfuscator::deobfuscate(&cover, &loaded).expect("deobfuscate");
        assert_eq!(decoded, payload);
    }

    #[test]
    fn test_markov_messenger_mangling_resilience() {
        let model = MarkovObfuscator::build_model(SAMPLE_CORPUS).expect("build model");
        let payload = b"resilience-check-12345";
        let cover = MarkovObfuscator::obfuscate(payload, &model).expect("obfuscate");

        // Simulate messenger formatting: lowercase, ё->е, extra spaces/newlines, quotes, ellipsis
        let mangled = format!("«{}»\n  ", cover.to_lowercase().replace('е', "ё").replace(',', "… "));
        assert!(MarkovObfuscator::detect(&mangled, &model));
        let decoded = MarkovObfuscator::deobfuscate(&mangled, &model).expect("decode mangled");
        assert_eq!(decoded, payload);
    }

    #[test]
    fn test_markov_tamper_and_wrong_model_rejection() {
        let model = MarkovObfuscator::build_model(SAMPLE_CORPUS).expect("build model");
        let payload = b"authenticated-frame-test";
        let cover = MarkovObfuscator::obfuscate(payload, &model).expect("obfuscate");

        // Truncate half of the words -> incomplete frame must fail
        let words: Vec<&str> = cover.split_whitespace().collect();
        let truncated = words[..words.len() / 2].join(" ");
        assert!(MarkovObfuscator::deobfuscate(&truncated, &model).is_err());

        // Tamper a middle word -> CRC or transition mismatch must fail
        let mut tampered_words: Vec<&str> = words.clone();
        let mid = tampered_words.len() / 2;
        tampered_words[mid] = if tampered_words[mid] == "дуб" { "кот" } else { "дуб" };
        let tampered = tampered_words.join(" ");
        assert!(MarkovObfuscator::deobfuscate(&tampered, &model).is_err());

        // Normal sentence using in-vocab words must not be detected as stego
        let normal = "Я помню чудное мгновенье, и сердце бьется в упоенье.";
        assert!(!MarkovObfuscator::detect(normal, &model));
    }

    #[test]
    fn test_markov_minimal_corpus_backoff() {
        let tiny = "один два три четыре пять шесть семь восемь девять десять \
                    одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать \
                    один три пять семь девять два четыре шесть восемь десять \
                    пятнадцать тринадцать одиннадцать двенадцать четырнадцать шестнадцать";
        let model = MarkovObfuscator::build_model(tiny).expect("tiny model");
        let payload = b"tiny";
        let cover = MarkovObfuscator::obfuscate(payload, &model).expect("obfuscate tiny");
        let decoded = MarkovObfuscator::deobfuscate(&cover, &model).expect("deobfuscate tiny");
        assert_eq!(decoded, payload);
    }
    #[test]
    fn test_markov_hyphenated_words_preserved() {
        let corpus = "что-либо кто-то по-русски из-за давным-давно все-таки как-нибудь где-то \
                      что-либо по-русски из-за кто-то давным-давно все-таки как-нибудь где-то \
                      один два три четыре пять шесть семь восемь девять десять \
                      один три пять семь девять два четыре шесть восемь десять \
                      что-либо все-таки кто-то где-то по-русски как-нибудь из-за давным-давно";
        let model = MarkovObfuscator::build_model(corpus).expect("build model");
        assert!(model.vocab.contains(&"что-либо".to_string()));
        assert!(!model.vocab.contains(&"чтолибо".to_string()));

        let payload = b"hyphen-test";
        let cover = MarkovObfuscator::obfuscate(payload, &model).expect("obfuscate");
        let decoded = MarkovObfuscator::deobfuscate(&cover, &model).expect("deobfuscate");
        assert_eq!(decoded, payload);
    }
}
