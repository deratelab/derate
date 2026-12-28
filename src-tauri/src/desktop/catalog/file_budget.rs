//! Native file grants and XLSX resource preflight. No frontend path grants authority.
use super::package::sha256_hex;
use quick_xml::{events::Event, Reader};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Cursor, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const MAX_FILE_BYTES: usize = 24 * 1024 * 1024;
const MAX_EXPANDED: u64 = 64 * 1024 * 1024;
const MAX_MEMBER: u64 = 16 * 1024 * 1024;
const MAX_ROWS: u64 = 20_000;
const MAX_COLS: u64 = 256;
const MAX_CELLS: u64 = 250_000;
const MAX_XML_TEXT: usize = 16_384;

struct Grant {
    file: File,
    name: String,
    window: String,
    expires: Instant,
}
#[derive(Default)]
pub struct FileGrants {
    grants: HashMap<String, Grant>,
}
impl FileGrants {
    /// Called only after a native file picker / native drag event supplied an open File.
    pub fn grant(&mut self, file: File, name: String, window: &str) -> Result<String, String> {
        self.grant_import(file, name, window, false)
    }
    pub(in crate::desktop) fn grant_import(
        &mut self,
        file: File,
        name: String,
        window: &str,
        allow_tsv: bool,
    ) -> Result<String, String> {
        if !crate::desktop::is_main_window(window) {
            return Err("file-window-denied".into());
        }
        self.grants
            .retain(|_, grant| grant.expires > Instant::now());
        if self.grants.len() >= 32 {
            return Err("file-grant-limit".into());
        }
        import_extension(&name, allow_tsv)?;
        let metadata = file.metadata().map_err(|e| e.to_string())?;
        if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES as u64 {
            return Err("file-limit".into());
        }
        let token = uuid::Uuid::new_v4().to_string();
        self.grants.insert(
            token.clone(),
            Grant {
                file,
                name,
                window: window.into(),
                expires: Instant::now() + Duration::from_secs(300),
            },
        );
        Ok(token)
    }
    #[cfg(test)]
    pub fn consume(
        &mut self,
        token: &str,
        window: &str,
        cancel: &AtomicBool,
    ) -> Result<ImportArtifact, String> {
        let (file, name) = self.take(token, window)?;
        read_import(file, name, cancel)
    }
    pub fn take(&mut self, token: &str, window: &str) -> Result<(File, String), String> {
        let grant = self.grants.get(token).ok_or("file-grant-invalid")?;
        if grant.window != window || !crate::desktop::is_main_window(window) {
            return Err("file-window-denied".into());
        }
        let grant = self.grants.remove(token).ok_or("file-grant-invalid")?;
        if grant.expires <= Instant::now() {
            return Err("file-grant-expired".into());
        }
        Ok((grant.file, grant.name))
    }
    pub fn revoke_window(&mut self, window: &str) {
        self.grants.retain(|_, grant| grant.window != window);
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportArtifact {
    pub name: String,
    pub format: String,
    pub sha256: String,
    pub bytes: Vec<u8>,
    pub preflight: Preflight,
}
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preflight {
    pub members: usize,
    pub expanded_bytes: u64,
    pub cells: u64,
}

pub(in crate::desktop) fn extension(name: &str) -> Result<String, String> {
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "xls" {
        return Err("file-xls-unsupported".into());
    }
    if !matches!(ext.as_str(), "xlsx" | "csv") {
        return Err("file-format-unsupported".into());
    }
    Ok(ext)
}
fn import_extension(name: &str, allow_tsv: bool) -> Result<String, String> {
    if allow_tsv
        && std::path::Path::new(name)
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("tsv"))
    {
        Ok("tsv".into())
    } else {
        extension(name)
    }
}
fn is_legacy_xls(bytes: &[u8]) -> bool {
    // Detect old OLE compound files and raw BIFF BOF without parsing either format.
    bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
        || (bytes.len() >= 8
            && matches!(
                &bytes[..4],
                [0x09, 0, 4, 0] | [0x09, 2 | 4, 6, 0] | [0x09, 8, 8 | 16, 0]
            ))
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        Err("cancelled".into())
    } else {
        Ok(())
    }
}
pub fn read_import(
    mut file: File,
    name: String,
    cancel: &AtomicBool,
) -> Result<ImportArtifact, String> {
    let format = import_extension(&name, true)?;
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        check_cancel(cancel)?;
        let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        if bytes.len() + count > MAX_FILE_BYTES {
            return Err("file-limit".into());
        }
        bytes.extend_from_slice(&buffer[..count]);
    }
    if is_legacy_xls(&bytes) {
        return Err("file-xls-unsupported".into());
    }
    let preflight = if format == "xlsx" {
        preflight_xlsx(&bytes, cancel)?
    } else {
        Preflight::default()
    };
    Ok(ImportArtifact {
        name,
        format,
        sha256: sha256_hex(&bytes),
        bytes,
        preflight,
    })
}

const MAX_SHEET_ROWS: u64 = 1_048_576;
const MAX_SHEET_COLS: u64 = 16_384; // XFD

fn parse_cell_address(address: &[u8]) -> Result<(u64, u64), String> {
    let mut column = 0u64;
    let mut row = 0u64;
    let mut numeric = false;
    for byte in address {
        if byte.is_ascii_alphabetic() && !numeric {
            column = column
                .checked_mul(26)
                .and_then(|n| n.checked_add(byte.to_ascii_uppercase() as u64 - b'A' as u64 + 1))
                .ok_or("xlsx-cell-reference-invalid")?;
        } else if byte.is_ascii_digit() {
            numeric = true;
            row = row
                .checked_mul(10)
                .and_then(|n| n.checked_add((byte - b'0') as u64))
                .ok_or("xlsx-cell-reference-invalid")?;
        } else {
            return Err("xlsx-cell-reference-invalid".into());
        }
    }
    if row == 0 || column == 0 || row > MAX_SHEET_ROWS || column > MAX_SHEET_COLS {
        return Err("xlsx-cell-reference-invalid".into());
    }
    Ok((row, column))
}

fn check_data_cell_bounds(row: u64, column: u64) -> Result<(), String> {
    if row > MAX_ROWS || column > MAX_COLS || row * column > MAX_CELLS {
        return Err("xlsx-dimension-limit".into());
    }
    Ok(())
}

fn inspect_xml(data: &[u8], worksheet: bool, cancel: &AtomicBool) -> Result<u64, String> {
    // OOXML is normally UTF-8. Reject unknown encodings before passing bytes to a JS parser.
    let text = std::str::from_utf8(data).map_err(|_| "xlsx-encoding-unsupported")?;
    let mut reader = Reader::from_str(text);
    let mut depth = 0usize;
    let mut count = 0u64;
    let mut rows = 0u64;
    let mut row_cells = 0u64;
    let mut events = 0u64;
    let mut active_cell_coord: Option<(u64, u64)> = None;
    let mut active_cell_depth: usize = 0;
    loop {
        events += 1;
        if events.is_multiple_of(512) {
            check_cancel(cancel)?;
        }
        let event = reader.read_event().map_err(|_| "xlsx-xml-invalid")?;
        let start = matches!(&event, Event::Start(_));
        match event {
            Event::DocType(_) => return Err("xlsx-doctype-denied".into()),
            Event::Decl(declaration) => {
                if let Some(encoding) = declaration.encoding() {
                    if !encoding
                        .map_err(|_| "xlsx-xml-invalid")?
                        .eq_ignore_ascii_case(b"utf-8")
                    {
                        return Err("xlsx-encoding-unsupported".into());
                    }
                }
            }
            Event::Start(element) | Event::Empty(element) => {
                let name = element.name();
                let local = name
                    .as_ref()
                    .rsplit(|b| *b == b':')
                    .next()
                    .unwrap_or_default();
                if worksheet && local == b"row" {
                    rows += 1;
                    row_cells = 0;
                    if rows > MAX_ROWS {
                        return Err("xlsx-row-limit".into());
                    }
                }
                if worksheet && local == b"c" {
                    count += 1;
                    row_cells += 1;
                    if count > MAX_CELLS || row_cells > MAX_COLS {
                        return Err("xlsx-cell-limit".into());
                    }
                }
                if let Some((r, c)) =
                    active_cell_coord.take_if(|_| worksheet && matches!(local, b"v" | b"f" | b"is"))
                {
                    check_data_cell_bounds(r, c)?;
                }
                let mut attributes = 0;
                let mut cell_coord = None;
                for attribute in element.attributes() {
                    attributes += 1;
                    if attributes > 64 {
                        return Err("xlsx-attribute-limit".into());
                    }
                    let attribute = attribute.map_err(|_| "xlsx-xml-invalid")?;
                    if attribute.value.len() > MAX_XML_TEXT {
                        return Err("xlsx-text-limit".into());
                    }
                    if worksheet && attribute.key.as_ref() == b"r" && local == b"c" {
                        cell_coord = Some(parse_cell_address(&attribute.value)?);
                    }
                    if worksheet && local == b"dimension" && attribute.key.as_ref() == b"ref" {
                        let mut endpoints = 0usize;
                        for endpoint in attribute.value.split(|b| *b == b':') {
                            endpoints += 1;
                            if endpoints > 2 {
                                return Err("xlsx-cell-reference-invalid".into());
                            }
                            parse_cell_address(endpoint)?;
                        }
                    }
                }
                if start {
                    depth = depth.saturating_add(1);
                    if depth > 128 {
                        return Err("xlsx-depth-limit".into());
                    }
                    if worksheet && local == b"c" {
                        active_cell_coord = cell_coord;
                        active_cell_depth = depth;
                    }
                }
            }
            Event::End(_) => {
                if active_cell_coord.is_some() && depth == active_cell_depth {
                    active_cell_coord = None;
                }
                depth = depth.saturating_sub(1);
            }
            Event::Text(value) => {
                if value.len() > MAX_XML_TEXT {
                    return Err("xlsx-text-limit".into());
                }
            }
            Event::CData(value) => {
                if value.len() > MAX_XML_TEXT {
                    return Err("xlsx-text-limit".into());
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    check_cancel(cancel)?;
    Ok(count)
}

pub fn preflight_xlsx(bytes: &[u8], cancel: &AtomicBool) -> Result<Preflight, String> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err("file-limit".into());
    }
    // Validate central-directory bounds and entry count before ZipArchive allocates metadata.
    let Some((declared, actual)) = super::zip_safety::xlsx_central_entry_counts(bytes, 512) else {
        return Err("xlsx-members-invalid".into());
    };
    if declared != actual || declared > 512 {
        return Err("xlsx-members-invalid".into());
    }
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "xlsx-container-invalid")?;
    if archive.len() as u64 != actual {
        return Err("xlsx-members-invalid".into());
    }
    let mut names = HashSet::new();
    let mut report = Preflight {
        members: archive.len(),
        ..Preflight::default()
    };
    for index in 0..archive.len() {
        check_cancel(cancel)?;
        let mut file = archive
            .by_index(index)
            .map_err(|_| "xlsx-container-invalid")?;
        let name = file.name().to_string();
        if !names.insert(name.clone())
            || name.starts_with('/')
            || name.contains(['\\', ':'])
            || name.split('/').any(|part| part == ".." || part == ".")
        {
            return Err("xlsx-path-invalid".into());
        }
        if file.encrypted()
            || !matches!(
                file.compression(),
                zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated
            )
        {
            return Err("xlsx-compression-denied".into());
        }
        if file.size() > MAX_MEMBER {
            return Err("xlsx-member-limit".into());
        }
        if file
            .unix_mode()
            .map(|mode| mode & 0o170000 == 0o120000)
            .unwrap_or(false)
        {
            return Err("xlsx-link-denied".into());
        }
        let mut data = Vec::new();
        let mut buffer = [0u8; 8192];
        loop {
            check_cancel(cancel)?;
            let count = file.read(&mut buffer).map_err(|_| "xlsx-member-invalid")?;
            if count == 0 {
                break;
            }
            report.expanded_bytes += count as u64;
            if report.expanded_bytes > MAX_EXPANDED || data.len() + count > MAX_MEMBER as usize {
                return Err("xlsx-expanded-limit".into());
            }
            data.extend_from_slice(&buffer[..count]);
        }
        if name.ends_with(".xml") || name.ends_with(".rels") {
            report.cells += inspect_xml(&data, name.starts_with("xl/worksheets/"), cancel)?;
            if report.cells > MAX_CELLS {
                return Err("xlsx-cell-limit".into());
            }
        }
    }
    if !names.contains("[Content_Types].xml") || !names.contains("xl/workbook.xml") {
        return Err("xlsx-required-member-missing".into());
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn workbook(sheet: &str) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, value) in [
            ("[Content_Types].xml", "<Types/>"),
            ("xl/workbook.xml", "<workbook/>"),
            ("xl/worksheets/sheet1.xml", sheet),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(value.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }
    #[test]
    fn archive_bounds_and_dtd_are_rejected_before_js() {
        let cancel = AtomicBool::new(false);
        // Valid sheets including whole-row styling dimension refs (A1:XFD50, A1:XFD1048576) pass.
        for valid in [
            "<worksheet><dimension ref=\"A1:B3\"/><row><c r=\"A1\"><v>1</v></c></row></worksheet>",
            "<worksheet><dimension ref=\"A1:XFD50\"/><row r=\"1\"><c r=\"A1\"><v>1</v></c><c r=\"XFD1\" s=\"1\"/></row></worksheet>",
            "<worksheet><dimension ref=\"A1:XFD1048576\"/><row r=\"1\"><c r=\"A1\"><v>1</v></c></row></worksheet>",
        ] {
            assert!(
                preflight_xlsx(&workbook(valid), &cancel).is_ok(),
                "{valid}"
            );
        }
        // Invalid syntax, DTD, far-out populated cells, and actual cell-limit violations fail closed.
        for sheet in [
            "<worksheet><dimension ref=\"A1:ZZZ999999\"/></worksheet>",
            "<!DOCTYPE x [<!ENTITY y SYSTEM 'file:///etc/passwd'>]><worksheet/>",
            "<worksheet><row><c r=\"ZZZ999999\"/></row></worksheet>",
            "<worksheet><row r=\"1\"><c r=\"XFD1\"><v>1</v></c></row></worksheet>",
        ] {
            assert!(
                preflight_xlsx(&workbook(sheet), &cancel).is_err(),
                "{sheet}"
            );
        }
        assert_eq!(
            preflight_xlsx(&workbook("<worksheet/>"), &AtomicBool::new(true)).unwrap_err(),
            "cancelled"
        );
    }
    #[test]
    fn bogus_eocd_count_is_rejected_and_single_disk_zip64_is_accepted() {
        let cancel = AtomicBool::new(false);
        let mut bogus = workbook("<worksheet><row><c r=\"A1\"><v>1</v></c></row></worksheet>");
        let eocd = bogus
            .windows(4)
            .rposition(|w| w == b"PK\x05\x06")
            .expect("eocd");
        // Forge declared entry count in EOCD (entries_disk & entries = 999) before opening ZipArchive.
        bogus[eocd + 8..eocd + 10].copy_from_slice(&999u16.to_le_bytes());
        bogus[eocd + 10..eocd + 12].copy_from_slice(&999u16.to_le_bytes());
        assert_eq!(
            preflight_xlsx(&bogus, &cancel).unwrap_err(),
            "xlsx-members-invalid"
        );

        let mut zip64 = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default().large_file(true);
        for (name, value) in [
            ("[Content_Types].xml", "<Types/>"),
            ("xl/workbook.xml", "<workbook/>"),
            (
                "xl/worksheets/sheet1.xml",
                "<worksheet><row><c r=\"A1\"><v>1</v></c></row></worksheet>",
            ),
        ] {
            zip64.start_file(name, opts).unwrap();
            zip64.write_all(value.as_bytes()).unwrap();
        }
        let zip64_bytes = zip64.finish().unwrap().into_inner();
        assert!(preflight_xlsx(&zip64_bytes, &cancel).is_ok());
    }
    #[test]
    fn legacy_xls_is_rejected_before_grant_or_workbook_preflight() {
        let cancel = AtomicBool::new(false);
        let path = std::env::temp_dir().join(format!("derate-legacy-{}.xls", uuid::Uuid::new_v4()));
        let signatures: [&[u8]; 2] = [
            &[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
            &[0x09, 0x08, 0x10, 0x00, 0, 0, 0, 0],
        ];
        assert_eq!(extension("old.XLS").unwrap_err(), "file-xls-unsupported");
        assert_eq!(
            extension("legacy.tsv").unwrap_err(),
            "file-format-unsupported"
        );
        for bytes in signatures {
            std::fs::write(&path, bytes).unwrap();
            assert_eq!(
                FileGrants::default()
                    .grant(File::open(&path).unwrap(), "old.XLS".into(), "main")
                    .unwrap_err(),
                "file-xls-unsupported"
            );
            for disguise in ["renamed.xlsx", "renamed.csv"] {
                assert_eq!(
                    read_import(File::open(&path).unwrap(), disguise.into(), &cancel).unwrap_err(),
                    "file-xls-unsupported"
                );
            }
        }
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn tsv_is_only_admitted_through_the_explicit_bom_picker_grant() {
        let path = std::env::temp_dir().join(format!("derate-tsv-{}.tsv", uuid::Uuid::new_v4()));
        std::fs::write(&path, "MPN\tValue\nA\t0").unwrap();
        let mut grants = FileGrants::default();
        assert!(extension("export.tsv").is_err());
        assert!(grants
            .grant(File::open(&path).unwrap(), "board.tsv".into(), "main")
            .is_err());
        assert!(grants
            .grant_import(
                File::open(&path).unwrap(),
                "board.tsv".into(),
                "secondary",
                true
            )
            .is_err());
        let token = grants
            .grant_import(File::open(&path).unwrap(), "board.tsv".into(), "main", true)
            .unwrap();
        let cancel = AtomicBool::new(false);
        assert!(grants.consume(&token, "secondary", &cancel).is_err());
        let artifact = grants.consume(&token, "main", &cancel).unwrap();
        assert_eq!(artifact.format, "tsv");
        assert_eq!(artifact.bytes, b"MPN\tValue\nA\t0");
        assert!(grants.consume(&token, "main", &cancel).is_err());
        let oversized = File::options().write(true).open(&path).unwrap();
        oversized.set_len(MAX_FILE_BYTES as u64 + 1).unwrap();
        drop(oversized);
        assert_eq!(
            grants
                .grant_import(File::open(&path).unwrap(), "board.tsv".into(), "main", true)
                .unwrap_err(),
            "file-limit"
        );
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn tokens_are_single_use_and_bound_to_the_native_window() {
        let path =
            std::env::temp_dir().join(format!("derate-file-grant-{}.csv", uuid::Uuid::new_v4()));
        std::fs::write(&path, "料号,数量\nA,1").unwrap();
        let mut grants = FileGrants::default();
        let token = grants
            .grant(File::open(&path).unwrap(), "物料.csv".into(), "main")
            .unwrap();
        assert!(grants
            .consume(&token, "admin", &AtomicBool::new(false))
            .is_err());
        assert!(grants
            .consume(&token, "main", &AtomicBool::new(false))
            .is_ok());
        assert!(grants
            .consume(&token, "main", &AtomicBool::new(false))
            .is_err());
        std::fs::remove_file(path).unwrap();
    }
}
