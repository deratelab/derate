//! Internal bounded batch stream, committed only after the read-only transaction postflight.
use super::{
    catalog_native_store::{
        check_public_key, read_public_lookup, read_public_page, read_public_summary,
    },
    catalog_readonly::read_profile,
    catalog_schema,
    catalog_store::{check_generation, generation as current_generation},
    error::{CatalogError, Result},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, io::Write, path::Path};

const OUTPUT_BYTES: usize = 40 * 1024 * 1024;
const FRAME_BYTES: usize = 4 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(
    tag = "mode",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Request {
    Lookup {
        generation: Option<u64>,
        part_keys: Vec<String>,
        #[serde(default)]
        include_summary: bool,
    },
    Summary {},
    Scan {
        generation: u64,
        offset: u32,
        limit: u32,
        #[serde(default)]
        include_summary: bool,
    },
}
fn error(code: &str) -> CatalogError {
    CatalogError::new(
        code,
        "read-only Catalog batch rejected; discard provisional frames",
    )
}

fn write_frame(out: &mut impl Write, cumulative: &mut usize, value: Value) -> Result<()> {
    let bytes = serde_json::to_vec(&value)?;
    if bytes.len() > FRAME_BYTES || *cumulative + bytes.len() + 1 > OUTPUT_BYTES {
        return Err(error("package-limit"));
    }
    out.write_all(&bytes)?;
    out.write_all(b"\n")?;
    out.flush()?;
    *cumulative += bytes.len() + 1;
    Ok(())
}

fn count_array(value: &Value, key: &str) -> Result<usize> {
    value[key]
        .as_array()
        .map(Vec::len)
        .ok_or_else(|| error("database-unavailable"))
}
fn summary(
    tx: &rusqlite::Connection,
    legacy_detected: bool,
    out: &mut impl Write,
    bytes: &mut usize,
) -> Result<()> {
    write_frame(
        out,
        bytes,
        json!({"type":"summary","summary":read_public_summary(tx,legacy_detected)?}),
    )
}
pub(super) fn parse_request(input: &[u8]) -> Result<Request> {
    if input.len() > 512 * 1024 {
        return Err(error("query-invalid"));
    }
    let request: Request = serde_json::from_slice(input).map_err(|_| error("query-invalid"))?;
    let request = match request {
        Request::Lookup {
            generation,
            part_keys,
            include_summary,
        } => {
            // The bounded input frame limits raw submissions; enforce the unique-key budget.
            if part_keys.is_empty() {
                return Err(error("query-invalid"));
            }
            let mut seen = HashSet::new();
            let mut keys = Vec::new();
            for key in part_keys {
                check_public_key(&key).map_err(|e| error(&e.code))?;
                if seen.insert(key.clone()) {
                    if keys.len() == 300 {
                        return Err(error("query-invalid"));
                    }
                    keys.push(key);
                }
            }
            Request::Lookup {
                generation,
                part_keys: keys,
                include_summary,
            }
        }
        Request::Summary {} => Request::Summary {},
        Request::Scan {
            generation,
            offset,
            limit,
            include_summary,
        } => {
            if !(1..=2000).contains(&limit) {
                return Err(error("query-invalid"));
            }
            Request::Scan {
                generation,
                offset,
                limit,
                include_summary,
            }
        }
    };
    Ok(request)
}
pub fn batch_profile(profile: &Path, input: &[u8], mut out: impl Write) -> Result<()> {
    let request = parse_request(input)?;
    let mut cumulative = 0;
    // Provisional frames are internal only and MUST be discarded if postflight fails.
    let complete = read_profile(profile, |tx| {
        execute_request(
            tx,
            catalog_schema::detect_legacy_databases(profile)?,
            request,
            &mut out,
            &mut cumulative,
        )
    })
    .map_err(|e| error(&e.code))?;
    // No success marker is sent before the transaction and both file-group fences finish.
    write_frame(&mut out, &mut cumulative, complete).map_err(|e| error(&e.code))
}
fn execute_request(
    tx: &rusqlite::Connection,
    legacy_detected: bool,
    request: Request,
    out: &mut impl Write,
    cumulative: &mut usize,
) -> Result<Value> {
    match request {
        Request::Summary {} => {
            let generation = current_generation(tx)?;
            summary(tx, legacy_detected, out, cumulative)?;
            Ok(
                json!({"type":"complete","generation":generation,"checkedCount":0,"returnedCount":0}),
            )
        }
        Request::Lookup {
            generation,
            part_keys,
            include_summary,
        } => {
            let generation = match generation {
                Some(expected) => {
                    check_generation(tx, expected)?;
                    expected
                }
                None => current_generation(tx)?,
            };
            if include_summary {
                summary(tx, legacy_detected, out, cumulative)?;
            }
            let mut returned = 0;
            for keys in part_keys.chunks(50) {
                let mut page = read_public_lookup(tx, generation, keys)?;
                returned += count_array(&page, "parts")?;
                page["type"] = json!("lookup");
                write_frame(out, cumulative, page)?;
            }
            Ok(
                json!({"type":"complete","generation":generation,"checkedCount":part_keys.len(),"returnedCount":returned}),
            )
        }
        Request::Scan {
            generation,
            offset,
            limit,
            include_summary,
        } => {
            check_generation(tx, generation)?;
            if include_summary {
                summary(tx, legacy_detected, out, cumulative)?;
            }
            let mut checked = 0u32;
            let mut next = offset;
            let mut total = 0u64;
            for _ in 0..10 {
                if checked >= limit {
                    break;
                }
                let mut page = read_public_page(tx, generation, next, (limit - checked).min(200))?;
                total = page["total"]
                    .as_u64()
                    .ok_or_else(|| error("database-unavailable"))?;
                let rows = u32::try_from(count_array(&page, "parts")?)
                    .map_err(|_| error("database-unavailable"))?;
                if rows == 0 && u64::from(next) < total {
                    return Err(error("database-unavailable"));
                }
                page["type"] = json!("page");
                if *cumulative + serde_json::to_vec(&page)?.len() + 1024 > OUTPUT_BYTES {
                    if checked == 0 {
                        return Err(error("package-limit"));
                    }
                    break;
                }
                write_frame(out, cumulative, page)?;
                checked += rows;
                next = next
                    .checked_add(rows)
                    .ok_or_else(|| error("query-invalid"))?;
                if u64::from(next) >= total {
                    break;
                }
            }
            Ok(
                json!({"type":"complete","generation":generation,"checkedCount":checked,"returnedCount":checked,"total":total,"nextOffset":next}),
            )
        }
    }
}
#[cfg(any(test, all(windows, not(feature = "workbench-validation"))))]
pub(super) fn collect_request(
    tx: &rusqlite::Connection,
    legacy_detected: bool,
    request: Request,
) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut cumulative = 0;
    let complete = execute_request(tx, legacy_detected, request, &mut output, &mut cumulative)?;
    write_frame(&mut output, &mut cumulative, complete)?;
    Ok(output)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn six_key_chunks_share_one_full_validation() {
        let root =
            std::env::temp_dir().join(format!("derate-batch-count-{}", uuid::Uuid::new_v4()));
        let catalog = root.join("catalog");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&catalog).unwrap();
        fs::File::create(catalog.join("catalog-host.lock")).unwrap();
        let db =
            super::super::catalog_store::CatalogDatabase::open(&catalog.join("catalog.sqlite3"))
                .unwrap();
        drop(db);
        super::super::catalog_readonly::VERIFY_READS.with(|count| count.set(0));
        let keys: Vec<_> = (0..300).map(|i| format!("synthetic:{i}")).collect();
        let mut output = Vec::new();
        let input =
            serde_json::to_vec(&json!({"mode":"lookup","partKeys":keys,"includeSummary":true}))
                .unwrap();
        batch_profile(&root, &input, &mut output).unwrap();
        assert_eq!(
            super::super::catalog_readonly::VERIFY_READS.with(std::cell::Cell::get),
            1
        );
        let frames: Vec<_> = String::from_utf8(output)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect();
        assert_eq!(frames.len(), 8);
        assert_eq!(frames.last().unwrap()["checkedCount"], 300);
        for entry in fs::read_dir(&catalog).unwrap() {
            fs::remove_file(entry.unwrap().path()).unwrap();
        }
        fs::remove_dir(&catalog).unwrap();
        fs::remove_dir(&root).unwrap();
    }
}
