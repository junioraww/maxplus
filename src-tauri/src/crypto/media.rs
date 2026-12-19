use crate::crypto::symmetric::{self, hkdf_sha512};
use rand::{RngCore, thread_rng};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const MAGIC_MEDIA_V2: [u8; 4] = [0x8F, 0x3D, 0x4D, 0x02];

const MEDIA_MODE_OBF_EPHEMERAL: u8 = 0x00;
const MEDIA_MODE_SESSION_HKDF: u8 = 0x01;
const MEDIA_MODE_PASSWORD_ARGON2: u8 = 0x02;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MediaDescriptor {
    pub attach_index: usize,
    pub name: String,
    pub mime: String,
    pub media_type: String,
    pub size: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration: Option<f64>,
    #[serde(default)]
    pub wave: Option<Vec<u8>>,
    #[serde(default)]
    pub video_type: Option<i32>,
    #[serde(default)]
    pub color: Option<String>,
}

fn dummy_header_for(dummy_type: &str) -> &'static [u8] {
    match dummy_type {
        "docx" | "xlsx" => b"PK\x03\x04\x14\x00\x08\x00\x08\x00",
        "mp3" => b"ID3\x03\x00\x00\x00\x00\x00",
        "ogg" => b"OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00",
        _ => b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n",
    }
}

pub enum MediaEncryptAuth<'a> {
    Session(&'a [u8; 32]),
    Password(&'a str),
    ObfuscationOnly,
}

pub fn encrypt_media_bytes_v2(
    raw_bytes: &[u8],
    auth: MediaEncryptAuth<'_>,
    dummy_type: &str,
) -> Result<Vec<u8>, String> {
    let dummy_header = dummy_header_for(dummy_type);
    let mut xnonce = [0u8; 24];
    thread_rng().fill_bytes(&mut xnonce);

    let (mode_byte, param_bytes): (u8, Vec<u8>) = match auth {
        MediaEncryptAuth::Session(_) => {
            let mut salt = [0u8; 16];
            thread_rng().fill_bytes(&mut salt);
            (MEDIA_MODE_SESSION_HKDF, salt.to_vec())
        }
        MediaEncryptAuth::Password(_) => {
            let mut salt = [0u8; 16];
            thread_rng().fill_bytes(&mut salt);
            (MEDIA_MODE_PASSWORD_ARGON2, salt.to_vec())
        }
        MediaEncryptAuth::ObfuscationOnly => {
            let mut eph_key = Zeroizing::new([0u8; 32]);
            thread_rng().fill_bytes(&mut *eph_key);
            (MEDIA_MODE_OBF_EPHEMERAL, eph_key.to_vec())
        }
    };

    let mut file_key = Zeroizing::new([0u8; 32]);
    match auth {
        MediaEncryptAuth::Session(session_key) => {
            hkdf_sha512(session_key, &param_bytes, b"maxplus-media-v2", &mut *file_key)?;
        }
        MediaEncryptAuth::Password(pwd) => {
            let k = symmetric::derive_key(pwd, &param_bytes)?;
            *file_key = k;
        }
        MediaEncryptAuth::ObfuscationOnly => {
            file_key.copy_from_slice(&param_bytes);
        }
    }

    let mut aad = Vec::with_capacity(MAGIC_MEDIA_V2.len() + 1 + param_bytes.len());
    aad.extend_from_slice(&MAGIC_MEDIA_V2);
    aad.push(mode_byte);
    aad.extend_from_slice(&param_bytes);

    let ciphertext = symmetric::encrypt_xchacha(&file_key, &xnonce, raw_bytes, Some(&aad))?;

    let mut out = Vec::with_capacity(
        dummy_header.len() + MAGIC_MEDIA_V2.len() + 1 + param_bytes.len() + 24 + ciphertext.len(),
    );
    out.extend_from_slice(dummy_header);
    out.extend_from_slice(&MAGIC_MEDIA_V2);
    out.push(mode_byte);
    out.extend_from_slice(&param_bytes);
    out.extend_from_slice(&xnonce);
    out.extend_from_slice(&ciphertext);

    Ok(out)
}

pub fn decrypt_media_bytes_v2(
    encrypted_bytes: &[u8],
    session_keys: &[[u8; 32]],
    password: Option<&str>,
) -> Result<Vec<u8>, String> {
    if let Some(pos) = encrypted_bytes
        .windows(MAGIC_MEDIA_V2.len())
        .position(|w| w == MAGIC_MEDIA_V2)
    {
        let payload = &encrypted_bytes[pos + MAGIC_MEDIA_V2.len()..];
        if payload.is_empty() {
            return Err("Corrupted v2 media header".into());
        }
        let mode_byte = payload[0];
        let rest = &payload[1..];

        match mode_byte {
            MEDIA_MODE_OBF_EPHEMERAL => {
                if rest.len() < 32 + 24 + 16 {
                    return Err("Truncated v2 obfuscated media payload".into());
                }
                let mut eph_key = Zeroizing::new([0u8; 32]);
                eph_key.copy_from_slice(&rest[..32]);
                let mut xnonce = [0u8; 24];
                xnonce.copy_from_slice(&rest[32..56]);
                let ct = &rest[56..];
                let mut aad = Vec::with_capacity(MAGIC_MEDIA_V2.len() + 1 + 32);
                aad.extend_from_slice(&MAGIC_MEDIA_V2);
                aad.push(mode_byte);
                aad.extend_from_slice(&*eph_key);
                return symmetric::decrypt_xchacha(&eph_key, &xnonce, ct, Some(&aad));
            }
            MEDIA_MODE_SESSION_HKDF => {
                if rest.len() < 16 + 24 + 16 {
                    return Err("Truncated v2 session media payload".into());
                }
                let salt = &rest[..16];
                let mut xnonce = [0u8; 24];
                xnonce.copy_from_slice(&rest[16..40]);
                let ct = &rest[40..];
                let mut aad = Vec::with_capacity(MAGIC_MEDIA_V2.len() + 1 + 16);
                aad.extend_from_slice(&MAGIC_MEDIA_V2);
                aad.push(mode_byte);
                aad.extend_from_slice(salt);

                for sk in session_keys {
                    let mut file_key = Zeroizing::new([0u8; 32]);
                    if hkdf_sha512(sk, salt, b"maxplus-media-v2", &mut *file_key).is_ok() {
                        if let Ok(pt) = symmetric::decrypt_xchacha(&file_key, &xnonce, ct, Some(&aad)) {
                            return Ok(pt);
                        }
                    }
                }
                return Err("Failed to decrypt v2 media with available session keys".into());
            }
            MEDIA_MODE_PASSWORD_ARGON2 => {
                if rest.len() < 16 + 24 + 16 {
                    return Err("Truncated v2 password media payload".into());
                }
                let pwd = password.ok_or_else(|| "Password required to decrypt v2 media".to_string())?;
                let salt = &rest[..16];
                let mut xnonce = [0u8; 24];
                xnonce.copy_from_slice(&rest[16..40]);
                let ct = &rest[40..];
                let mut aad = Vec::with_capacity(MAGIC_MEDIA_V2.len() + 1 + 16);
                aad.extend_from_slice(&MAGIC_MEDIA_V2);
                aad.push(mode_byte);
                aad.extend_from_slice(salt);

                let file_key = Zeroizing::new(symmetric::derive_key(pwd, salt)?);
                return symmetric::decrypt_xchacha(&file_key, &xnonce, ct, Some(&aad));
            }
            _ => return Err("Unknown media encryption mode".into()),
        }
    }

    Err("Missing encrypted media header".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_media_v2_session_and_obf_roundtrip() {
        let sk = [0x44u8; 32];
        let sample = b"synthetic-media-v2-bytes-0123456789";

        let enc_session = encrypt_media_bytes_v2(sample, MediaEncryptAuth::Session(&sk), "pdf").unwrap();
        assert!(enc_session.starts_with(b"%PDF-1.4"));
        let dec_session = decrypt_media_bytes_v2(&enc_session, &[sk], None).unwrap();
        assert_eq!(dec_session, sample);
        assert!(decrypt_media_bytes_v2(&enc_session, &[[0x99u8; 32]], None).is_err());

        let enc_obf = encrypt_media_bytes_v2(sample, MediaEncryptAuth::ObfuscationOnly, "docx").unwrap();
        let dec_obf = decrypt_media_bytes_v2(&enc_obf, &[], None).unwrap();
        assert_eq!(dec_obf, sample);
    }
}
