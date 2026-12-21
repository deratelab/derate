use serde::Serialize;

pub type Result<T> = std::result::Result<T, CatalogError>;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CatalogError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub member: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_id: Option<Box<str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part_key: Option<Box<str>>,
}

impl CatalogError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            member: None,
            row: None,
            package_id: None,
            part_key: None,
        }
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn for_part(mut self, package: &str, key: &str) -> Self {
        self.package_id = Some(package.into());
        self.part_key = Some(key.into());
        self
    }

    pub(crate) fn located(mut self, member: &'static str, row: Option<usize>) -> Self {
        self.member = Some(member);
        self.row = row;
        self
    }
}
impl std::fmt::Display for CatalogError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: ", self.code)?;
        if let Some(member) = self.member {
            write!(f, "{member}:")?;
            if let Some(row) = self.row {
                write!(f, "{row}:")?;
            }
            write!(f, " ")?;
        }
        write!(f, "{}", self.message)
    }
}
impl std::error::Error for CatalogError {}
#[cfg(feature = "desktop")]
impl From<rusqlite::Error> for CatalogError {
    fn from(error: rusqlite::Error) -> Self {
        let corrupt = matches!(
            error.sqlite_error_code(),
            Some(
                rusqlite::ErrorCode::DatabaseCorrupt
                    | rusqlite::ErrorCode::NotADatabase
                    | rusqlite::ErrorCode::SchemaChanged
            )
        );
        Self::new(
            if corrupt {
                "database-recovery-required"
            } else {
                "database-unavailable"
            },
            error.to_string(),
        )
    }
}
impl From<std::io::Error> for CatalogError {
    fn from(error: std::io::Error) -> Self {
        Self::new("file-unavailable", error.to_string())
    }
}
impl From<serde_json::Error> for CatalogError {
    fn from(error: serde_json::Error) -> Self {
        Self::new("json-invalid", error.to_string())
    }
}
