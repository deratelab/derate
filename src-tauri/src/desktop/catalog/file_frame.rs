//! Bounded binary IPC framing avoids JSON number-array memory amplification.
use super::file_budget::MAX_FILE_BYTES;
use serde_json::Value;
const MAGIC: &[u8; 4] = b"PBF1";
const MAX_META: usize = 8192;
pub fn encode(metadata: &Value, bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let metadata = serde_json::to_vec(metadata).map_err(|_| "file-metadata-invalid")?;
    if metadata.len() > MAX_META || bytes.len() > MAX_FILE_BYTES {
        return Err("file-frame-limit".into());
    }
    let mut frame = Vec::with_capacity(8 + metadata.len() + bytes.len());
    frame.extend_from_slice(MAGIC);
    frame.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
    frame.extend_from_slice(&metadata);
    frame.extend_from_slice(&bytes);
    Ok(frame)
}
pub fn decode(frame: &[u8]) -> Result<(Value, Vec<u8>), String> {
    if frame.len() < 8 || frame.len() > MAX_FILE_BYTES + MAX_META + 8 || &frame[..4] != MAGIC {
        return Err("file-frame-invalid".into());
    }
    let length =
        u32::from_le_bytes(frame[4..8].try_into().map_err(|_| "file-frame-invalid")?) as usize;
    if length > MAX_META || 8 + length > frame.len() || frame.len() - 8 - length > MAX_FILE_BYTES {
        return Err("file-frame-limit".into());
    }
    let metadata =
        serde_json::from_slice(&frame[8..8 + length]).map_err(|_| "file-metadata-invalid")?;
    Ok((metadata, frame[8 + length..].to_vec()))
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn binary_roundtrip_and_malformed_frames() {
        let data = vec![0, 255, 3, 5];
        let frame = encode(&json!({"name":"非 ASCII 文件.csv"}), data.clone()).unwrap();
        assert_eq!(&frame[..4], b"PBF1");
        let (meta, bytes) = decode(&frame).unwrap();
        assert_eq!(meta["name"], "非 ASCII 文件.csv");
        assert_eq!(bytes, data);
        for invalid in [
            vec![],
            b"PBF1\xff\xff\xff\xff".to_vec(),
            b"BAD1\x00\x00\x00\x00".to_vec(),
        ] {
            assert!(decode(&invalid).is_err());
        }
    }
}
