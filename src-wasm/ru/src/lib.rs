use sha2::{Digest, Sha256};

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

fn ru_detect(text: &str) -> bool {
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

fn ru_obfuscate(bytes: &[u8]) -> Vec<u8> {
    let mut rand_buf = [0u8; 64];
    unsafe { random_bytes(rand_buf.as_mut_ptr(), rand_buf.len()) };
    let mut rand_pos = 0usize;
    let mut next_u8 = || -> u8 {
        if rand_pos >= rand_buf.len() {
            unsafe { random_bytes(rand_buf.as_mut_ptr(), rand_buf.len()) };
            rand_pos = 0;
        }
        let v = rand_buf[rand_pos];
        rand_pos += 1;
        v
    };

    let total_chars = 4 + (bytes.len() * 8 + 5) / 6;
    let mut raw_letters = Vec::with_capacity(total_chars);

    let mut seed = [0u8; 4];
    for s in &mut seed {
        let idx = ((next_u8() as usize) % 32) * 2;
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
        let word_len = (3 + (next_u8() as usize % 6)).min(raw_letters.len() - pos);
        for &ch in &raw_letters[pos..pos + word_len] {
            out.push(ch);
        }
        pos += word_len;
    }
    out.into_bytes()
}

fn ru_deobfuscate(text: &str) -> Option<Vec<u8>> {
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
        let idx = ru_char_index(c)?;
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
        return None;
    }
    Some(raw_bytes)
}

#[no_mangle]
pub unsafe extern "C" fn detect(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    match std::str::from_utf8(slice) {
        Ok(s) if ru_detect(s) => 1,
        _ => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn obfuscate(ptr: *const u8, len: usize) -> i64 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    pack_result(ru_obfuscate(slice))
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
    match ru_deobfuscate(text) {
        Some(bytes) => pack_result(bytes),
        None => 0,
    }
}
