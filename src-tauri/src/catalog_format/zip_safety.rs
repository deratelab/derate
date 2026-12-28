//! Shared ZIP central-directory checks, independent of any data protocol.
/// 已定位并自洽的单盘 EOCD 条目数：目录区间必须紧邻 EOCD 且注释精确结束于文件末尾。
const EOCD_LENGTH: usize = 22;
const MAX_ZIP_COMMENT: usize = 65_535;
const EOCD_SIGNATURE: &[u8; 4] = b"PK\x05\x06";
#[cfg(feature = "desktop")]
const CENTRAL_SIGNATURE: &[u8; 4] = b"PK\x01\x02";
#[cfg(feature = "desktop")]
const ZIP64_EOCD_SIGNATURE: &[u8; 4] = b"PK\x06\x06";
#[cfg(feature = "desktop")]
const ZIP64_LOCATOR_SIGNATURE: &[u8; 4] = b"PK\x06\x07";
#[cfg(feature = "desktop")]
const ZIP64_LOCATOR_LENGTH: usize = 20;
#[cfg(feature = "desktop")]
const ZIP64_EOCD_MIN_LENGTH: usize = 56;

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

#[cfg(feature = "desktop")]
fn read_u64(bytes: &[u8], offset: usize) -> Option<u64> {
    Some(u64::from_le_bytes(
        bytes.get(offset..offset + 8)?.try_into().ok()?,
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
fn walk_central_entries(
    bytes: &[u8],
    directory_offset: u64,
    directory_size: u64,
    max_entries: u64,
) -> Option<u64> {
    let directory_end = usize::try_from(directory_offset.checked_add(directory_size)?).ok()?;
    let mut cursor = usize::try_from(directory_offset).ok()?;
    if directory_end > bytes.len() || cursor > directory_end {
        return None;
    }
    // Validate each real central-directory entry before ZipArchive
    // can allocate metadata from the attacker-controlled EOCD count.
    let mut actual_entries = 0u64;
    while cursor < directory_end {
        if actual_entries >= max_entries {
            return None;
        }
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
    Some(actual_entries)
}

#[cfg(feature = "desktop")]
fn xlsx_central_directory(bytes: &[u8]) -> Option<(u64, u64, u64)> {
    let tail_start = bytes.len().saturating_sub(END_SEARCH_BYTES as usize);
    let tail = &bytes[tail_start..];
    let mut index = tail.len().checked_sub(EOCD_LENGTH)?;
    loop {
        if tail.get(index..index + 4) == Some(EOCD_SIGNATURE.as_slice()) {
            let comment_length = read_u16(tail, index + 20)? as usize;
            if index + EOCD_LENGTH + comment_length == tail.len() {
                let eocd_offset = tail_start.checked_add(index)?;
                let disk = read_u16(tail, index + 4)?;
                let directory_disk = read_u16(tail, index + 6)?;
                let entries_disk = read_u16(tail, index + 8)?;
                let entries = read_u16(tail, index + 10)?;
                let size = read_u32(tail, index + 12)?;
                let offset = read_u32(tail, index + 16)?;
                let uses_zip64 = disk == u16::MAX
                    || directory_disk == u16::MAX
                    || entries_disk == u16::MAX
                    || entries == u16::MAX
                    || size == u32::MAX
                    || offset == u32::MAX
                    || eocd_offset
                        .checked_sub(ZIP64_LOCATOR_LENGTH)
                        .and_then(|pos| bytes.get(pos..pos + 4))
                        == Some(ZIP64_LOCATOR_SIGNATURE.as_slice());
                if uses_zip64 {
                    let locator_offset = eocd_offset.checked_sub(ZIP64_LOCATOR_LENGTH)?;
                    if bytes.get(locator_offset..locator_offset + 4)
                        != Some(ZIP64_LOCATOR_SIGNATURE.as_slice())
                    {
                        return None;
                    }
                    let z64_disk = read_u32(bytes, locator_offset + 4)?;
                    let z64_offset = read_u64(bytes, locator_offset + 8)?;
                    let total_disks = read_u32(bytes, locator_offset + 16)?;
                    if z64_disk != 0 || total_disks != 1 {
                        return None;
                    }
                    let z64_pos = usize::try_from(z64_offset).ok()?;
                    if z64_pos.checked_add(ZIP64_EOCD_MIN_LENGTH)? > locator_offset
                        || bytes.get(z64_pos..z64_pos + 4) != Some(ZIP64_EOCD_SIGNATURE.as_slice())
                    {
                        return None;
                    }
                    let record_size = read_u64(bytes, z64_pos + 4)?;
                    if record_size < 44
                        || z64_offset.checked_add(12)?.checked_add(record_size)?
                            != locator_offset as u64
                    {
                        return None;
                    }
                    let r_disk = read_u32(bytes, z64_pos + 16)?;
                    let r_cd_disk = read_u32(bytes, z64_pos + 20)?;
                    let r_entries_disk = read_u64(bytes, z64_pos + 24)?;
                    let r_entries = read_u64(bytes, z64_pos + 32)?;
                    let r_size = read_u64(bytes, z64_pos + 40)?;
                    let r_offset = read_u64(bytes, z64_pos + 48)?;
                    if r_disk != 0
                        || r_cd_disk != 0
                        || r_entries != r_entries_disk
                        || (r_size == 0 && r_entries != 0)
                        || r_offset.checked_add(r_size)? != z64_offset
                    {
                        return None;
                    }
                    return Some((r_offset, r_size, r_entries));
                }
                if disk != 0
                    || directory_disk != 0
                    || entries != entries_disk
                    || (size == 0 && entries != 0)
                    || u64::from(offset).checked_add(u64::from(size))? != eocd_offset as u64
                {
                    return None;
                }
                return Some((u64::from(offset), u64::from(size), u64::from(entries)));
            }
        }
        if index == 0 {
            return None;
        }
        index -= 1;
    }
}

/// Validates central directory bounds and entry count before `ZipArchive::new` allocates metadata.
/// Supports single-disk ZIP64 for user `.xlsx` workbooks while `central_directory()` keeps
/// Catalog 1.0 strictly non-ZIP64.
#[cfg(feature = "desktop")]
pub(crate) fn xlsx_central_entry_counts(bytes: &[u8], max_entries: u64) -> Option<(u64, u64)> {
    let (directory_offset, directory_size, declared) = xlsx_central_directory(bytes)?;
    if declared > max_entries {
        return None;
    }
    let actual = walk_central_entries(bytes, directory_offset, directory_size, max_entries)?;
    Some((declared, actual))
}
