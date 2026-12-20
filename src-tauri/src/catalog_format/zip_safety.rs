//! Shared ZIP central-directory checks, independent of any data protocol.
/// 已定位并自洽的单盘 EOCD 条目数：目录区间必须紧邻 EOCD 且注释精确结束于文件末尾。
const EOCD_LENGTH: usize = 22;
const MAX_ZIP_COMMENT: usize = 65_535;
const EOCD_SIGNATURE: &[u8; 4] = b"PK\x05\x06";
#[cfg(feature = "desktop")]
const CENTRAL_SIGNATURE: &[u8; 4] = b"PK\x01\x02";

fn read_u16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

// The same EOCD rules cover both in-memory legacy input and a bounded tail
// from the Catalog 1.0 streaming reader.
pub(super) const END_SEARCH_BYTES: u64 = (EOCD_LENGTH + MAX_ZIP_COMMENT) as u64;

pub(super) fn central_directory(tail: &[u8], len: u64) -> Option<(u64, u64, u64)> {
    let tail_offset = len.checked_sub(tail.len() as u64)?;
    let mut index = tail.len().checked_sub(EOCD_LENGTH)?;
    loop {
        if tail.get(index..index + 4) == Some(EOCD_SIGNATURE.as_slice()) {
            let comment_length = read_u16(tail, index + 20)? as usize;
            if index + EOCD_LENGTH + comment_length == tail.len() {
                let disk = read_u16(tail, index + 4)?;
                let directory_disk = read_u16(tail, index + 6)?;
                let entries_disk = read_u16(tail, index + 8)? as u64;
                let entries = read_u16(tail, index + 10)? as u64;
                let size = read_u32(tail, index + 12)?;
                let offset = read_u32(tail, index + 16)?;
                if disk != 0
                    || directory_disk != 0
                    || entries == 0xffff
                    || size == u32::MAX
                    || offset == u32::MAX
                    || entries != entries_disk
                    || (size == 0 && entries != 0)
                    || u64::from(offset) + u64::from(size) != tail_offset + index as u64
                {
                    return None;
                }
                return Some((u64::from(offset), u64::from(size), entries));
            }
        }
        if index == 0 {
            return None;
        }
        index -= 1;
    }
}

#[cfg(feature = "desktop")]
pub(crate) fn central_entry_counts(bytes: &[u8]) -> Option<(u64, u64)> {
    let tail_start = bytes.len().saturating_sub(END_SEARCH_BYTES as usize);
    let (directory_offset, directory_size, entries) =
        central_directory(&bytes[tail_start..], bytes.len() as u64)?;
    let directory_end = (directory_offset + directory_size) as usize;
    let directory_offset = directory_offset as usize;
    // Validate each real central-directory entry before ZipArchive
    // can allocate metadata from the attacker-controlled EOCD count.
    let mut cursor = directory_offset;
    let mut actual_entries = 0u64;
    while cursor < directory_end {
        if bytes.get(cursor..cursor + 4) != Some(CENTRAL_SIGNATURE.as_slice()) {
            return None;
        }
        let name_len = read_u16(bytes, cursor + 28)? as usize;
        let extra_len = read_u16(bytes, cursor + 30)? as usize;
        let comment_len = read_u16(bytes, cursor + 32)? as usize;
        let entry_len = 46usize
            .checked_add(name_len)?
            .checked_add(extra_len)?
            .checked_add(comment_len)?;
        cursor = cursor.checked_add(entry_len)?;
        if cursor > directory_end {
            return None;
        }
        actual_entries = actual_entries.checked_add(1)?;
    }
    if cursor != directory_end {
        return None;
    }
    Some((entries, actual_entries))
}

#[cfg(feature = "desktop")]
pub(crate) fn declared_entry_count(bytes: &[u8]) -> Option<u64> {
    central_entry_counts(bytes).map(|(declared, _actual)| declared)
}
