//! Host-independent Catalog exchange format; no database or desktop access.
pub(crate) mod error;
pub(crate) mod exchange;
pub(crate) mod package;
pub(crate) mod zip_safety;

pub use error::{CatalogError, Result};
pub use exchange::{
    copy_validated_members, diff, inspect, pack, validate, Changes, Comparison, Inspection,
    Receipt, ARCHIVE_BYTES,
};
