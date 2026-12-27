//! Random-access container checks before starting bounded decompression.
use super::{invalid, zip_safety, Result, DOCUMENTS, MANIFEST, PARTS};
use std::io::{Read, Seek, SeekFrom};

fn field16(raw: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(raw[offset..offset + 2].try_into().unwrap())
}
fn field32(raw: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(raw[offset..offset + 4].try_into().unwrap())
}
fn read_at(reader: &mut (impl Read + Seek), where_: u64, buf: &mut [u8]) -> Result<()> {
    reader.seek(SeekFrom::Start(where_))?;
    reader
        .read_exact(buf)
        .map_err(|_| invalid("truncated ZIP container"))
}
fn read_cached_at(
    reader: &mut (impl Read + Seek),
    cache_start: u64,
    cache: &[u8],
    where_: u64,
    buf: &mut [u8],
) -> Result<()> {
    if let Some(bytes) = where_
        .checked_sub(cache_start)
        .and_then(|offset| usize::try_from(offset).ok())
        .and_then(|offset| {
            offset
                .checked_add(buf.len())
                .and_then(|end| cache.get(offset..end))
        })
    {
        buf.copy_from_slice(bytes);
        Ok(())
    } else {
        read_at(reader, where_, buf)
    }
}

fn check_extra(mut raw: &[u8]) -> Result<()> {
    while !raw.is_empty() {
        if raw.len() < 4 || field16(raw, 0) == 1 {
            return Err(invalid("malformed ZIP extra field or ZIP64"));
        }
        raw = raw
            .get(4 + field16(raw, 2) as usize..)
            .ok_or_else(|| invalid("truncated ZIP extra field"))?;
    }
    Ok(())
}

struct Entry {
    name: Vec<u8>,
    local: u64,
    crc: u32,
    compressed: u32,
    size: u32,
    flags: u16,
    method: u16,
}

// ZIP library used for payload/CRC; here bind exact local headers and a complete
// nonoverlapping layout to the verified central directory before it allocates.
pub(super) fn check(reader: &mut (impl Read + Seek), len: u64) -> Result<()> {
    if len < 22 {
        return Err(invalid("missing ZIP end record"));
    }
    let tail_start = len.saturating_sub(zip_safety::END_SEARCH_BYTES);
    let mut tail = vec![0; (len - tail_start) as usize];
    read_at(reader, tail_start, &mut tail)?;
    let (start, size, entries) = zip_safety::central_directory(&tail, len)
        .ok_or_else(|| invalid("missing or inconsistent ZIP end record"))?;
    if entries != 3 {
        return Err(invalid("expected exactly three ZIP entries"));
    }

    let mut position = start;
    let mut entries: Vec<Entry> = Vec::with_capacity(3);
    for _ in 0..3 {
        let mut header = [0; 46];
        read_cached_at(reader, tail_start, &tail, position, &mut header)?;
        let flags = field16(&header, 8);
        let method = field16(&header, 10);
        let name_len = field16(&header, 28) as usize;
        let extra_len = field16(&header, 30) as usize;
        let comment = field16(&header, 32) as u64;
        let local = field32(&header, 42) as u64;
        let external = field32(&header, 38);
        let kind = (external >> 16) & 0o170000;
        if &header[..4] != b"PK\x01\x02"
            || field16(&header, 34) != 0
            || flags & !0x080e != 0
            || !matches!(method, 0 | 8)
            || external & 0x10 != 0
            || !matches!(kind, 0 | 0o100000)
            || !(10..=15).contains(&name_len)
            || local >= start
        {
            return Err(invalid(
                "unsupported ZIP entry, flags, method, type or name",
            ));
        }
        let end = position + 46 + name_len as u64 + extra_len as u64 + comment;
        if end > start + size {
            return Err(invalid("ZIP central entry extends beyond the directory"));
        }
        let mut data = vec![0; name_len + extra_len];
        read_cached_at(reader, tail_start, &tail, position + 46, &mut data)?;
        let (name, extra) = data.split_at(name_len);
        check_extra(extra)?;
        if ![MANIFEST.as_bytes(), DOCUMENTS.as_bytes(), PARTS.as_bytes()].contains(&name)
            || entries.iter().any(|entry| entry.name == name)
        {
            return Err(invalid("unexpected or duplicate ZIP member"));
        }
        entries.push(Entry {
            name: name.to_vec(),
            local,
            flags,
            method,
            crc: field32(&header, 16),
            compressed: field32(&header, 20),
            size: field32(&header, 24),
        });
        position = end;
    }
    if position != start + size {
        return Err(invalid("ZIP central-directory length mismatch"));
    }

    entries.sort_unstable_by_key(|entry| entry.local);
    if entries[0].local != 0 {
        return Err(invalid("ZIP must start with its first local header"));
    }
    for (i, entry) in entries.iter().enumerate() {
        let next = entries.get(i + 1).map_or(start, |entry| entry.local);
        let mut header = [0; 30];
        read_cached_at(reader, tail_start, &tail, entry.local, &mut header)?;
        let name_len = field16(&header, 26) as usize;
        let extra_len = field16(&header, 28) as usize;
        let data_start = entry.local + 30 + name_len as u64 + extra_len as u64;
        let data_end = data_start + entry.compressed as u64;
        if &header[..4] != b"PK\x03\x04"
            || field16(&header, 6) != entry.flags
            || field16(&header, 8) != entry.method
            || name_len != entry.name.len()
            || data_end > next
            || (entry.method == 0 && entry.size != entry.compressed)
        {
            return Err(invalid("ZIP local and central headers disagree"));
        }
        let mut data = vec![0; name_len + extra_len];
        read_cached_at(reader, tail_start, &tail, entry.local + 30, &mut data)?;
        if data[..name_len] != entry.name {
            return Err(invalid("ZIP local name differs from central name"));
        }
        check_extra(&data[name_len..])?;
        let expected = [entry.crc, entry.compressed, entry.size];
        let local = [
            field32(&header, 14),
            field32(&header, 18),
            field32(&header, 22),
        ];
        if entry.flags & 8 == 0 {
            if data_end != next || local != expected {
                return Err(invalid("ZIP entry sizes, CRC or layout disagree"));
            }
        } else {
            let width = next - data_end;
            if !local
                .into_iter()
                .zip(expected)
                .all(|(a, b)| a == 0 || a == b)
                || !matches!(width, 12 | 16)
            {
                return Err(invalid("invalid ZIP data descriptor"));
            }
            let mut descriptor = [0; 16];
            read_cached_at(
                reader,
                tail_start,
                &tail,
                data_end,
                &mut descriptor[..width as usize],
            )?;
            let offset = if width == 16 {
                if &descriptor[..4] != b"PK\x07\x08" {
                    return Err(invalid("invalid ZIP descriptor signature"));
                }
                4
            } else {
                0
            };
            if [
                field32(&descriptor, offset),
                field32(&descriptor, offset + 4),
                field32(&descriptor, offset + 8),
            ] != expected
            {
                return Err(invalid("ZIP descriptor and central directory disagree"));
            }
        }
    }
    Ok(())
}
