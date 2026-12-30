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
    fn exact_public_payload_boundary_and_next_byte_are_distinct() {
        const LIMIT: usize = 25_165_824;
        let mut data = vec![42; LIMIT];
        data[LIMIT - 1] = 255;
        let metadata = json!({"name": "boundary.csv"});
        let frame = encode(&metadata, data.clone()).unwrap();
        let (decoded, bytes) = decode(&frame).unwrap();
        assert_eq!(decoded, metadata);
        assert_eq!(bytes, data);
        data.push(0);
        assert_eq!(encode(&metadata, data).unwrap_err(), "file-frame-limit");
        let mut too_large = frame;
        too_large.push(0);
        assert_eq!(decode(&too_large).unwrap_err(), "file-frame-limit");
    }

    #[test]
    fn metadata_budget_and_malformed_frames_are_independent_of_payload() {
        let overhead = serde_json::to_vec(&json!({"name": ""})).unwrap().len();
        let name = "a".repeat(8192 - overhead);
        let metadata = json!({"name": name});
        let frame = encode(&metadata, vec![42]).unwrap();
        assert_eq!(u32::from_le_bytes(frame[4..8].try_into().unwrap()), 8192);
        assert_eq!(decode(&frame).unwrap(), (metadata, vec![42]));
        assert_eq!(
            encode(&json!({"name": name + "a"}), vec![42]).unwrap_err(),
            "file-frame-limit"
        );
        let mut too_much_meta = b"PBF1".to_vec();
        too_much_meta.extend_from_slice(&8193u32.to_le_bytes());
        too_much_meta.resize(8 + 8193, 0);
        assert_eq!(decode(&too_much_meta).unwrap_err(), "file-frame-limit");
        assert_eq!(
            decode(b"PBF1\x01\x00\x00\x00{").unwrap_err(),
            "file-metadata-invalid"
        );
        assert_eq!(decode(&frame[..7]).unwrap_err(), "file-frame-invalid");
        let mut bad_magic = frame.clone();
        bad_magic[0] = 0;
        assert_eq!(decode(&bad_magic).unwrap_err(), "file-frame-invalid");
        assert_eq!(
            decode(&frame[..frame.len() - 2]).unwrap_err(),
            "file-frame-limit"
        );
    }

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
