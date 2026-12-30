//! Native file grants and XLSX resource preflight. No frontend path grants authority.
use super::package::sha256_hex;
use quick_xml::{events::Event, Reader};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Cursor, Read};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const MAX_FILE_BYTES: usize = 24 * 1024 * 1024;
const MAX_EXPANDED: u64 = 64 * 1024 * 1024;
const MAX_MEMBER: u64 = 16 * 1024 * 1024;
// Archive resource limits, not the selected sheet's business shape. Two maximally
// populated business sheets fit the cell budget; dense styles still cost nodes.
const MAX_RESOURCE_ROWS: u64 = 250_000;
const MAX_RESOURCE_COLUMNS: u64 = 250_000;
const MAX_RESOURCE_CELLS: u64 = 500_000;
// Raw XML token bytes may exceed decoded UTF-16 units for UTF-8, XML entities
// and SpreadsheetML escapes. Keep a bounded token independent of the Worker limit.
const MAX_XML_TOKEN_BYTES: usize = 256 * 1024;

pub(in crate::desktop) fn open_import_file(path: &Path) -> Result<(File, String), String> {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or("file-name-invalid")?;
    let file = File::open(path).map_err(|_| "file-read-failed")?;
    Ok((file, name.to_owned()))
}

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
        let metadata = file.metadata().map_err(|_| "file-read-failed")?;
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
        let count = file.read(&mut buffer).map_err(|_| "file-read-failed")?;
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

type CellCoordinate = (u64, u64);
type CellRange = (CellCoordinate, CellCoordinate);

fn parse_cell_address(address: &[u8]) -> Result<CellCoordinate, String> {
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

fn physical_index(value: &[u8], max: u64) -> Result<u64, String> {
    if value.is_empty() || !value.iter().all(u8::is_ascii_digit) {
        return Err("xlsx-cell-reference-invalid".into());
    }
    let index = std::str::from_utf8(value)
        .ok()
        .and_then(|text| text.parse::<u64>().ok())
        .ok_or("xlsx-cell-reference-invalid")?;
    if index == 0 || index > max {
        return Err("xlsx-cell-reference-invalid".into());
    }
    Ok(index)
}

fn physical_range(value: &[u8]) -> Result<CellRange, String> {
    let mut endpoints = value.split(|byte| *byte == b':');
    let first = parse_cell_address(endpoints.next().unwrap_or_default())?;
    let last = endpoints
        .next()
        .map(parse_cell_address)
        .transpose()?
        .unwrap_or(first);
    if endpoints.next().is_some() {
        return Err("xlsx-cell-reference-invalid".into());
    }
    Ok((first, last))
}

#[derive(Default)]
struct XmlResources {
    cells: u64,
    rows: u64,
    columns: u64,
    merged_cells: u64,
}

fn inspect_xml(data: &[u8], cancel: &AtomicBool) -> Result<XmlResources, String> {
    // OOXML is normally UTF-8. Reject unknown encodings before passing bytes to a JS parser.
    let text = std::str::from_utf8(data).map_err(|_| "xlsx-encoding-unsupported")?;
    let mut reader = Reader::from_str(text);
    let mut depth = 0usize;
    let mut worksheet = false;
    let mut resources = XmlResources::default();
    let mut row_cells = 0u64;
    let mut events = 0u64;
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
                // Relationship parts and other OOXML resources have distinct roots.
                // Identify worksheet data by structure, not a path prefix which a
                // legitimate relationship may use for a differently named part.
                if depth == 0 {
                    worksheet = local == b"worksheet";
                }
                if worksheet && local == b"row" {
                    resources.rows += 1;
                    row_cells = 0;
                    if resources.rows > MAX_RESOURCE_ROWS {
                        return Err("xlsx-row-limit".into());
                    }
                }
                if worksheet && local == b"c" {
                    resources.cells += 1;
                    row_cells += 1;
                    resources.columns = resources.columns.max(row_cells);
                    if resources.cells + resources.merged_cells > MAX_RESOURCE_CELLS
                        || row_cells > MAX_SHEET_COLS
                    {
                        return Err("xlsx-cell-limit".into());
                    }
                }
                let mut attributes = 0;
                let (mut col_min, mut col_max, mut merge_ref) = (None, None, None);
                for attribute in element.attributes() {
                    attributes += 1;
                    if attributes > 64 {
                        return Err("xlsx-attribute-limit".into());
                    }
                    let attribute = attribute.map_err(|_| "xlsx-xml-invalid")?;
                    if attribute.value.len() > MAX_XML_TOKEN_BYTES {
                        return Err("xlsx-text-limit".into());
                    }
                    if worksheet && attribute.key.as_ref() == b"r" && local == b"c" {
                        let (_, column) = parse_cell_address(&attribute.value)?;
                        resources.columns = resources.columns.max(column);
                    }
                    if worksheet && local == b"row" && attribute.key.as_ref() == b"r" {
                        physical_index(&attribute.value, MAX_SHEET_ROWS)?;
                    }
                    if worksheet && local == b"col" {
                        match attribute.key.as_ref() {
                            b"min" => {
                                col_min = Some(physical_index(&attribute.value, MAX_SHEET_COLS)?)
                            }
                            b"max" => {
                                col_max = Some(physical_index(&attribute.value, MAX_SHEET_COLS)?)
                            }
                            _ => {}
                        }
                    }
                    if worksheet && attribute.key.as_ref() == b"ref" {
                        if local == b"dimension" {
                            physical_range(&attribute.value)?;
                        } else if local == b"mergeCell" {
                            merge_ref = Some(physical_range(&attribute.value)?);
                        }
                    }
                }
                if worksheet && local == b"col" {
                    let (Some(min), Some(max)) = (col_min, col_max) else {
                        return Err("xlsx-cell-reference-invalid".into());
                    };
                    if min > max {
                        return Err("xlsx-cell-reference-invalid".into());
                    }
                    // ExcelJS creates every column up to max, even for pure styles.
                    resources.columns = resources.columns.max(max);
                }
                if worksheet && local == b"mergeCell" {
                    let Some(((r1, c1), (r2, c2))) = merge_ref else {
                        return Err("xlsx-cell-reference-invalid".into());
                    };
                    let area = (r1.abs_diff(r2) + 1) * (c1.abs_diff(c2) + 1);
                    resources.merged_cells += area;
                    resources.columns = resources.columns.max(c1.max(c2));
                    // ExcelJS expands merge ranges before selected-sheet business checks.
                    if resources.cells + resources.merged_cells > MAX_RESOURCE_CELLS {
                        return Err("xlsx-cell-limit".into());
                    }
                }
                if start {
                    depth = depth.saturating_add(1);
                    if depth > 128 {
                        return Err("xlsx-depth-limit".into());
                    }
                }
            }
            Event::End(_) => {
                depth = depth.saturating_sub(1);
            }
            Event::Text(value) => {
                if value.len() > MAX_XML_TOKEN_BYTES {
                    return Err("xlsx-text-limit".into());
                }
            }
            Event::CData(value) => {
                if value.len() > MAX_XML_TOKEN_BYTES {
                    return Err("xlsx-text-limit".into());
                }
            }
            Event::GeneralRef(value) => {
                if value.len() > MAX_XML_TOKEN_BYTES {
                    return Err("xlsx-text-limit".into());
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    check_cancel(cancel)?;
    Ok(resources)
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
    let mut archive_resources = XmlResources::default();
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
            let resources = inspect_xml(&data, cancel)?;
            report.cells += resources.cells;
            archive_resources.merged_cells += resources.merged_cells;
            archive_resources.rows += resources.rows;
            archive_resources.columns += resources.columns;
            if report.cells + archive_resources.merged_cells > MAX_RESOURCE_CELLS {
                return Err("xlsx-cell-limit".into());
            }
            if archive_resources.rows > MAX_RESOURCE_ROWS {
                return Err("xlsx-row-limit".into());
            }
            if archive_resources.columns > MAX_RESOURCE_COLUMNS {
                return Err("xlsx-column-limit".into());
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
    #[test]
    fn exact_public_payload_boundary_and_growth_after_grant() {
        const LIMIT: usize = 25_165_824;
        let path = std::env::temp_dir().join(format!("derate-budget-{}.csv", uuid::Uuid::new_v4()));
        let mut file = File::options()
            .create_new(true)
            .write(true)
            .open(&path)
            .unwrap();
        // Same valid synthetic CSV composition as the TS codec boundary test.
        file.write_all(b"\xef\xbb\xbf\"Notes\"").unwrap();
        let regular = format!("\r\n\"{}\"", "a".repeat(8188));
        let available = LIMIT - 10;
        for _ in 0..available / 8192 {
            file.write_all(regular.as_bytes()).unwrap();
        }
        let last = format!("\r\n\"{}\"", "b".repeat(available % 8192 - 4));
        file.write_all(last.as_bytes()).unwrap();
        assert_eq!(file.metadata().unwrap().len(), LIMIT as u64);
        drop(file);

        let cancel = AtomicBool::new(false);
        let mut grants = FileGrants::default();
        let token = grants
            .grant(File::open(&path).unwrap(), "boundary.csv".into(), "main")
            .unwrap();
        let artifact = grants.consume(&token, "main", &cancel).unwrap();
        assert_eq!(artifact.bytes.len(), LIMIT);
        assert_eq!(artifact.format, "csv");
        assert!(artifact.bytes.starts_with(b"\xef\xbb\xbf\"Notes\""));
        assert!(artifact.bytes.ends_with(last.as_bytes()));
        assert_eq!(
            artifact.sha256,
            "54a1f248fd413bfc17f594ed7fb640841f8fc71f020824964a4736cfcc312e72"
        );

        // Grant checks the length at selection; read still rechecks a file
        // whose size increased by one before consume.
        let token = grants
            .grant(File::open(&path).unwrap(), "boundary.csv".into(), "main")
            .unwrap();
        let file = File::options().write(true).open(&path).unwrap();
        file.set_len((LIMIT + 1) as u64).unwrap();
        drop(file);
        let oversized = grants.grant(File::open(&path).unwrap(), "boundary.csv".into(), "main");
        let grown = grants.consume(&token, "main", &cancel);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(oversized.unwrap_err(), "file-limit");
        assert_eq!(grown.unwrap_err(), "file-limit");
    }

    #[test]
    fn unreadable_body_returns_a_stable_error() {
        let path = std::env::temp_dir().join(format!("{}.csv", uuid::Uuid::new_v4()));
        let write_only = File::options()
            .write(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        let result = read_import(write_only, "parts.csv".into(), &AtomicBool::new(false));
        std::fs::remove_file(path).unwrap();
        assert_eq!(result.unwrap_err(), "file-read-failed");
    }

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
        // Physical coordinates and DTD remain native resource guards; a valid far-out
        // data cell is assessed against the selected rectangle only by the Worker.
        for sheet in [
            "<worksheet><dimension ref=\"A1:ZZZ999999\"/></worksheet>",
            "<!DOCTYPE x [<!ENTITY y SYSTEM 'file:///etc/passwd'>]><worksheet/>",
            "<worksheet><row><c r=\"ZZZ999999\"/></row></worksheet>",
            "<worksheet><row r=\"1048577\"/></worksheet>",
        ] {
            assert!(
                preflight_xlsx(&workbook(sheet), &cancel).is_err(),
                "{sheet}"
            );
        }
        assert!(preflight_xlsx(
            &workbook("<worksheet><row r=\"1\"><c r=\"XFD1\"><v>1</v></c></row></worksheet>"),
            &cancel
        )
        .is_ok());
        assert_eq!(
            preflight_xlsx(&workbook("<worksheet/>"), &AtomicBool::new(true)).unwrap_err(),
            "cancelled"
        );
    }
    #[test]
    fn native_xlsx_resource_preflight_allows_offset_data_and_encoded_business_text() {
        let cancel = AtomicBool::new(false);
        let sheet = format!(
            "<worksheet><dimension ref=\"AA30000:AB30001\"/><row r=\"30000\"><c r=\"AA30000\" t=\"str\"><v>Notes</v></c></row><row r=\"30001\"><c r=\"AA30001\" t=\"str\"><v>{}</v></c><c r=\"AB30001\" t=\"str\"><v>{}</v></c></row></worksheet>",
            "电".repeat(16_384),
            "_x005F_x0041_".repeat(2_340)
        );
        assert_eq!(preflight_xlsx(&workbook(&sheet), &cancel).unwrap().cells, 3);
        // More than 256 actual style nodes are resource-accounted, not business columns.
        let dense_style = format!(
            "<worksheet><row>{}</row></worksheet>",
            "<c s=\"1\"/>".repeat(257)
        );
        assert_eq!(
            preflight_xlsx(&workbook(&dense_style), &cancel)
                .unwrap()
                .cells,
            257
        );
    }

    #[test]
    fn native_xlsx_cumulative_resource_limits_are_not_per_sheet_business_limits() {
        fn sheets(cells: &[usize]) -> Vec<u8> {
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (name, value) in [
                ("[Content_Types].xml", "<Types/>"),
                ("xl/workbook.xml", "<workbook/>"),
            ] {
                zip.start_file(name, options).unwrap();
                zip.write_all(value.as_bytes()).unwrap();
            }
            for (index, count) in cells.iter().enumerate() {
                zip.start_file(format!("xl/custom-sheet-{index}.xml"), options)
                    .unwrap();
                zip.write_all(b"<worksheet>").unwrap();
                // No explicit coordinates: implicit rows/cells still consume native resources.
                let row = format!("<row>{}</row>", "<c s=\"1\"/>".repeat(100));
                for _ in 0..count / 100 {
                    zip.write_all(row.as_bytes()).unwrap();
                }
                zip.write_all(
                    format!(
                        "<row>{}</row></worksheet>",
                        "<c s=\"1\"/>".repeat(count % 100)
                    )
                    .as_bytes(),
                )
                .unwrap();
            }
            zip.finish().unwrap().into_inner()
        }
        let cancel = AtomicBool::new(false);
        assert_eq!(
            preflight_xlsx(&sheets(&[250_000, 250_000]), &cancel)
                .unwrap()
                .cells,
            500_000
        );
        assert_eq!(
            preflight_xlsx(&sheets(&[250_000, 250_001]), &cancel).unwrap_err(),
            "xlsx-cell-limit"
        );
        // Empty/style-only rows do not consume the 20k business data budget,
        // but cumulative physical row-node resources remain bounded.
        let empty_rows = format!("<worksheet>{}</worksheet>", "<row/>".repeat(20_001));
        assert_eq!(
            preflight_xlsx(&workbook(&empty_rows), &cancel)
                .unwrap()
                .cells,
            0
        );
        let excessive_rows = format!(
            "<worksheet>{}</worksheet>",
            "<row/>".repeat(MAX_RESOURCE_ROWS as usize + 1)
        );
        assert_eq!(
            preflight_xlsx(&workbook(&excessive_rows), &cancel).unwrap_err(),
            "xlsx-row-limit"
        );
        let too_wide = format!(
            "<worksheet><row>{}</row></worksheet>",
            "<c/>".repeat(16_385)
        );
        assert_eq!(
            preflight_xlsx(&workbook(&too_wide), &cancel).unwrap_err(),
            "xlsx-cell-limit"
        );
        let large_token = format!(
            "<worksheet><row><c><v>{}</v></c></row></worksheet>",
            "a".repeat(MAX_XML_TOKEN_BYTES + 1)
        );
        assert_eq!(
            preflight_xlsx(&workbook(&large_token), &cancel).unwrap_err(),
            "xlsx-text-limit"
        );
        let long_reference = format!(
            "<worksheet><row><c><v>&{};</v></c></row></worksheet>",
            "a".repeat(MAX_XML_TOKEN_BYTES + 1)
        );
        assert_eq!(
            preflight_xlsx(&workbook(&long_reference), &cancel).unwrap_err(),
            "xlsx-text-limit"
        );
    }

    #[test]
    fn native_xlsx_bounds_predecode_merge_and_column_expansion() {
        let cancel = AtomicBool::new(false);
        let valid = "<worksheet><cols><col min=\"1\" max=\"16384\" style=\"1\"/></cols><row r=\"30000\" spans=\"27:28\"><c r=\"AA30000\"><v>1</v></c></row><mergeCells><mergeCell ref=\"AA30000:AB30001\"/></mergeCells></worksheet>";
        assert_eq!(preflight_xlsx(&workbook(valid), &cancel).unwrap().cells, 1);
        // Stale row spans are only presentation hints; ExcelJS allocates actual cells, not spans.
        assert!(preflight_xlsx(&workbook("<worksheet><row r=\"1\" spans=\"1:17000\"><c r=\"A1\"><v>1</v></c></row></worksheet>"), &cancel).is_ok());
        for invalid in [
            "<worksheet><mergeCells><mergeCell ref=\"A1:XFD1048576\"/></mergeCells></worksheet>",
            "<worksheet><mergeCells><mergeCell ref=\"A1:J30000\"/><mergeCell ref=\"K1:T30000\"/></mergeCells></worksheet>",
        ] { assert_eq!(preflight_xlsx(&workbook(invalid), &cancel).unwrap_err(),"xlsx-cell-limit"); }
        for invalid in [
            "<worksheet><cols><col min=\"1\" max=\"4294967295\"/></cols></worksheet>",
            "<worksheet><cols><col min=\"7\" max=\"1\"/></cols></worksheet>",
            "<worksheet><mergeCell ref=\"A1:XFE1\"/></worksheet>",
        ] {
            assert_eq!(
                preflight_xlsx(&workbook(invalid), &cancel).unwrap_err(),
                "xlsx-cell-reference-invalid"
            );
        }
        fn many_sheets(count: usize, content: &str) -> Vec<u8> {
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            for (name, value) in [
                ("[Content_Types].xml", "<Types/>"),
                ("xl/workbook.xml", "<workbook/>"),
            ] {
                zip.start_file(name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(value.as_bytes()).unwrap();
            }
            for index in 0..count {
                zip.start_file(
                    format!("xl/sheet-{index}.xml"),
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
                zip.write_all(content.as_bytes()).unwrap();
            }
            zip.finish().unwrap().into_inner()
        }
        let cols = "<worksheet><cols><col min=\"1\" max=\"16384\" style=\"1\"/></cols></worksheet>";
        assert!(preflight_xlsx(&many_sheets(15, cols), &cancel).is_ok());
        assert_eq!(
            preflight_xlsx(&many_sheets(16, cols), &cancel).unwrap_err(),
            "xlsx-column-limit"
        );
        let merge =
            "<worksheet><mergeCells><mergeCell ref=\"A1:J30000\"/></mergeCells></worksheet>";
        assert_eq!(
            preflight_xlsx(&many_sheets(2, merge), &cancel).unwrap_err(),
            "xlsx-cell-limit"
        );
    }

    #[test]
    fn native_xlsx_worker_roundtrip_fixtures_preserve_the_exact_input_bytes() {
        use base64::Engine as _;
        let fixtures: [(&str, &[u8], &str); 4] = [
            (
                "xlsx-budget-export.xlsx",
                include_bytes!("../../../../tests/fixtures/materials/xlsx-budget-export.xlsx"),
                "3e941c77f05b703bb2b38f044573b50b808fa59c1bec28b5980a8bef84f6a867",
            ),
            (
                "xlsx-budget-caches.xlsx",
                include_bytes!("../../../../tests/fixtures/materials/xlsx-budget-caches.xlsx"),
                "9868a9bdb86f6eb60d925002bd23d99ce8b7e0b1d8ad57f0c04057b082dee605",
            ),
            (
                "xlsx-budget-over-han.xlsx",
                include_bytes!("../../../../tests/fixtures/materials/xlsx-budget-over-han.xlsx"),
                "ff6a63dc54b6c0ee14dd9ff6d58979a77242d7dbfdfd80e3d3816d24a3f4937e",
            ),
            (
                "xlsx-budget-over-emoji.xlsx",
                include_bytes!("../../../../tests/fixtures/materials/xlsx-budget-over-emoji.xlsx"),
                "8b8ca51b5136142cfebfcb7b5ba7e9ca5f2a259c7cb0990788accb20663939f2",
            ),
        ];
        for (name, bytes, digest) in fixtures {
            let path = std::env::temp_dir()
                .join(format!("derate-xlsx-fixture-{}.xlsx", uuid::Uuid::new_v4()));
            std::fs::write(&path, bytes).unwrap();
            let artifact = read_import(
                File::open(&path).unwrap(),
                name.to_owned(),
                &AtomicBool::new(false),
            );
            std::fs::remove_file(path).unwrap();
            let artifact = artifact.unwrap();
            assert_eq!(artifact.format, "xlsx");
            assert_eq!(artifact.bytes, bytes);
            assert_eq!(artifact.sha256, digest);
            // Captured by default. Explicit --nocapture transports these exact
            // synthetic returned bytes to the separate real Worker probe.
            println!(
                "XLSX_NATIVE_RECEIPT {name} {} {}",
                artifact.sha256,
                base64::engine::general_purpose::STANDARD.encode(&artifact.bytes)
            );
        }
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
