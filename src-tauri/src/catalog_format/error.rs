use serde::Serialize;

pub type Result<T> = std::result::Result<T, CatalogError>;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CatalogError {
    pub code: String,
    pub message: String,
}

impl CatalogError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}
impl std::fmt::Display for CatalogError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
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
