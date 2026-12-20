//! Shared Catalog constraints: canonical UTC ordering, parameter definitions and field paths.
use super::error::{CatalogError, Result};
use serde::Deserialize;
use serde_json::Value;
#[cfg(feature = "desktop")]
use sha2::{Digest, Sha256};
use std::collections::HashMap;

#[cfg(feature = "desktop")]
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) fn invalid(message: impl Into<String>) -> CatalogError {
    CatalogError::new("package-invalid", message)
}
/// Canonical UTC ordering without assuming version strings follow SemVer or a naming convention.
pub(crate) fn timestamp_order(value: &str) -> Result<String> {
    let bytes = value.as_bytes();
    if bytes.len() < 20
        || !value.is_ascii()
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || !value.ends_with('Z')
    {
        return Err(invalid("generated_at must be a UTC ISO timestamp"));
    }
    let number = |a, b| {
        value[a..b]
            .parse::<u32>()
            .map_err(|_| invalid("invalid timestamp number"))
    };
    let (y, m, d, h, min, s) = (
        number(0, 4)?,
        number(5, 7)?,
        number(8, 10)?,
        number(11, 13)?,
        number(14, 16)?,
        number(17, 19)?,
    );
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let days = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => 0,
    };
    if y == 0 || d == 0 || d > days || h > 23 || min > 59 || s > 59 {
        return Err(invalid("invalid calendar timestamp"));
    }
    let fraction = &value[19..value.len() - 1];
    let fraction = if fraction.is_empty() {
        ""
    } else {
        let digits = fraction
            .strip_prefix('.')
            .ok_or_else(|| invalid("invalid timestamp fraction"))?;
        if digits.is_empty() || digits.len() > 9 || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return Err(invalid("invalid timestamp fraction"));
        }
        digits
    };
    Ok(format!("{}.{:0<9}Z", &value[..19], fraction))
}

pub(super) fn valid_version(value: &str) -> bool {
    let version = value.as_bytes();
    !version.is_empty()
        && version.len() <= 100
        && version[0].is_ascii_alphanumeric()
        && version
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

#[derive(Deserialize)]
pub(super) struct Parameter {
    pub(super) key: String,
    pub(super) required: bool,
    minimum: f64,
    strictly_positive: bool,
    integer: bool,
    options: Vec<String>,
}

pub(super) fn parameter_definitions() -> Result<HashMap<String, Vec<Parameter>>> {
    Ok(serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/catalog/parameters.json"
    )))?)
}

impl Parameter {
    pub(super) fn validate(&self, value: &Value) -> Result<()> {
        let path = &self.key;
        if !self.options.is_empty() {
            if !value
                .as_str()
                .is_some_and(|s| self.options.iter().any(|o| o == s))
            {
                return Err(invalid(format!("invalid enum {path}")));
            }
        } else {
            let number = value
                .as_f64()
                .ok_or_else(|| invalid(format!("{path} must be a canonical-unit number")))?;
            if !number.is_finite()
                || number < self.minimum
                || (self.strictly_positive && number <= 0.)
                || (self.integer && (number.fract() != 0. || number.abs() > 2_147_483_647.))
                || (path == "specs.tolerancePercent" && number > 100.)
            {
                return Err(invalid(format!("parameter out of range: {path}")));
            }
        }
        Ok(())
    }
}

pub(super) fn check_path(path: &str) -> Result<()> {
    if let Some(key) = path.strip_prefix("specs.customParams.") {
        if !key.trim().is_empty() {
            return Ok(());
        }
    } else if !path.contains('_') && !path.is_empty() && !path.split('.').any(|s| s == "filePath") {
        return Ok(());
    }
    Err(invalid("invalid field path"))
}
