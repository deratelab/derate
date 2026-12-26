//! Windows cooperation barrier. Production admission remains closed until the
//! managed installation/session authority is integrated and jointly qualified.
use super::{
    catalog_readonly::guard_windows_parent,
    catalog_schema,
    error::{CatalogError, Result},
};
use fs2::FileExt;
use std::{
    fs::{File, OpenOptions},
    os::windows::fs::OpenOptionsExt,
    path::Path,
    time::{Duration, Instant},
};
const MAINTENANCE: &str = "catalog-lifecycle.lock";
const SLOTS: [&str; 4] = [
    "catalog-reader-0.lock",
    "catalog-reader-1.lock",
    "catalog-reader-2.lock",
    "catalog-reader-3.lock",
];
fn rejected(code: &str) -> CatalogError {
    CatalogError::new(
        code,
        "Catalog lifecycle authorization unavailable; original profile preserved",
    )
}
fn lock_file(path: &Path, create: bool) -> Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(create)
        .create_new(create)
        .share_mode(3)
        .custom_flags(0x00200000)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || catalog_schema::reparse(&meta) || meta.len() != 0 {
        return Err(rejected("database-recovery-required"));
    }
    catalog_schema::windows_file_id(path)?; // rejects hard links under retained deny-delete handle
    Ok(file)
}
fn contested(error: &std::io::Error) -> bool {
    error.raw_os_error() == Some(33)
}
fn exclusive(file: &File) -> Result<()> {
    file.try_lock_exclusive().map_err(|error| {
        if contested(&error) {
            rejected("catalog-profile-in-use")
        } else {
            rejected("database-unavailable")
        }
    })
}
/// Exclusive maintenance lock must precede SQLite open/recovery. Lock files
/// are not status, permission or authorization; they contain no bytes.
pub(super) struct Lifecycle {
    file: File,
    _guards: Vec<File>,
    // Keep all fixed slot identities present and non-replaceable.
    _slots: Vec<File>,
    exclusive: bool,
    #[cfg(any(test, not(feature = "workbench-validation")))]
    session: Option<String>,
    #[cfg(any(test, not(feature = "workbench-validation")))]
    profile_id: (u32, u64),
    #[cfg(any(test, not(feature = "workbench-validation")))]
    peers: Vec<(usize, super::catalog_permit_transport::Channel)>,
}
impl Lifecycle {
    pub(super) fn has_assets(root: &Path) -> Result<bool> {
        let mut present = catalog_schema::plain_file_exists(&root.join(MAINTENANCE))?;
        for name in SLOTS {
            present |= catalog_schema::plain_file_exists(&root.join(name))?;
        }
        Ok(present)
    }
    pub(super) fn existing(root: &Path) -> Result<Option<Self>> {
        let present = catalog_schema::plain_file_exists(&root.join(MAINTENANCE))?;
        let slots = SLOTS
            .iter()
            .map(|name| catalog_schema::plain_file_exists(&root.join(name)))
            .collect::<Result<Vec<_>>>()?;
        if !present && slots.iter().all(|p| !p) {
            return Ok(None);
        }
        if !present || slots.iter().any(|p| !p) {
            return Err(rejected("database-recovery-required"));
        }
        Self::prepare(root, false).map(Some)
    }
    fn prepare(root: &Path, create: bool) -> Result<Self> {
        let _guards = guard_windows_parent(&root.join(MAINTENANCE))?;
        let file = lock_file(&root.join(MAINTENANCE), create)?;
        exclusive(&file)?;
        let _slots = SLOTS
            .iter()
            .map(|name| lock_file(&root.join(name), create))
            .collect::<Result<Vec<_>>>()?;
        #[cfg(any(test, not(feature = "workbench-validation")))]
        let profile_id = catalog_schema::windows_file_id(&root.join(MAINTENANCE))?;
        Ok(Self {
            file,
            _guards,
            _slots,
            exclusive: true,
            #[cfg(any(test, not(feature = "workbench-validation")))]
            session: None,
            #[cfg(any(test, not(feature = "workbench-validation")))]
            profile_id,
            #[cfg(any(test, not(feature = "workbench-validation")))]
            peers: Vec::new(),
        })
    }
    pub(super) fn drain(&mut self, deadline: Instant) -> Result<()> {
        #[cfg(any(test, not(feature = "workbench-validation")))]
        {
            self.session = None;
            self.peers.clear();
        }
        if self.exclusive {
            return Ok(());
        }
        loop {
            if Instant::now() >= deadline {
                return Err(rejected("database-unavailable"));
            }
            match self.file.try_lock_exclusive() {
                Ok(()) => {
                    self.exclusive = true;
                    return Ok(());
                }
                Err(e) if contested(&e) => std::thread::sleep(Duration::from_millis(10)),
                Err(_) => return Err(rejected("database-unavailable")),
            }
        }
    }
}
#[cfg(any(test, not(feature = "workbench-validation")))]
pub(super) use active_lease::ReadLease;

#[cfg(any(test, not(feature = "workbench-validation")))]
mod active_lease {
    use super::super::catalog_permit_transport::Channel;
    use super::*;
    use serde::{Deserialize, Serialize};
    use uuid::Uuid;
    #[derive(Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Offer {
        session: String,
        nonce: String,
        profile_id: (u32, u64),
        slot: usize,
    }
    #[derive(Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Claim {
        session: String,
        nonce: String,
        slot: usize,
    }
    #[derive(Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Ack {
        session: String,
        nonce: String,
    }
    impl Lifecycle {
        pub(in crate::desktop::catalog) fn initialize(root: &Path) -> Result<Self> {
            if Self::existing(root)?.is_some() {
                return Err(rejected("database-unavailable"));
            }
            Self::prepare(root, true)
        }
        pub(in crate::desktop::catalog) fn publish(&mut self) -> Result<()> {
            if !self.exclusive || self.session.is_some() {
                return Err(rejected("database-unavailable"));
            }
            for slot in &self._slots {
                exclusive(slot)?;
                FileExt::unlock(slot)?;
            }
            FileExt::unlock(&self.file)?;
            self.exclusive = false;
            self.session = Some(Uuid::new_v4().to_string());
            Ok(())
        }
        pub(in crate::desktop::catalog) fn authorize(
            &mut self,
            mut channel: Channel,
            deadline: Instant,
        ) -> Result<()> {
            let session = self
                .session
                .clone()
                .ok_or_else(|| rejected("query-unavailable"))?;
            // Reuse a slot only after the kernel proves its former owner
            // released the lock, never because observation/TTL expired.
            let mut i = 0;
            while i < self.peers.len() {
                match self._slots[self.peers[i].0].try_lock_exclusive() {
                    Ok(()) => {
                        FileExt::unlock(&self._slots[self.peers[i].0])?;
                        self.peers.swap_remove(i);
                    }
                    Err(error) if contested(&error) => i += 1,
                    Err(_) => return Err(rejected("database-unavailable")),
                }
            }
            if self.peers.len() >= SLOTS.len()
                || self.peers.iter().any(|(_, existing)| {
                    existing.peer().process_identity() == channel.peer().process_identity()
                })
            {
                return Err(rejected("database-unavailable"));
            }
            if !channel.peer().is_alive() {
                return Err(rejected("query-unavailable"));
            }
            // Reserve a free slot in this serialized admission before offering
            // it. The reader must acquire that exact slot, not pick an occupied
            // one and borrow another process's existing contention proof.
            let mut reserved = None;
            for (slot, file) in self._slots.iter().enumerate() {
                if self.peers.iter().any(|(active, _)| *active == slot) {
                    continue;
                }
                match file.try_lock_exclusive() {
                    Ok(()) => {
                        FileExt::unlock(file)?;
                        reserved = Some(slot);
                        break;
                    }
                    Err(error) if contested(&error) => {}
                    Err(_) => return Err(rejected("database-unavailable")),
                }
            }
            let reserved = reserved.ok_or_else(|| rejected("database-unavailable"))?;
            let nonce = Uuid::new_v4().to_string();
            channel.send(
                &Offer {
                    session: session.clone(),
                    nonce: nonce.clone(),
                    profile_id: self.profile_id,
                    slot: reserved,
                },
                deadline,
            )?;
            let claim: Claim = channel.receive(deadline)?;
            if claim.session != session
                || claim.nonce != nonce
                || claim.slot != reserved
                || self.peers.iter().any(|(slot, _)| *slot == claim.slot)
                || !channel.is_live()
            {
                return Err(rejected("query-unavailable"));
            }
            // The pinned peer's protocol holds both actual kernel locks before
            // acknowledging. A freely claimable slot is not a reader lease.
            match self.file.try_lock_exclusive() {
                Ok(()) => {
                    FileExt::unlock(&self.file)?;
                    return Err(rejected("query-unavailable"));
                }
                Err(error) if contested(&error) => {}
                Err(_) => return Err(rejected("database-unavailable")),
            }
            match self._slots[claim.slot].try_lock_exclusive() {
                Ok(()) => {
                    FileExt::unlock(&self._slots[claim.slot])?;
                    return Err(rejected("query-unavailable"));
                }
                Err(error) if contested(&error) => {}
                Err(_) => return Err(rejected("database-unavailable")),
            }
            channel.send(&Ack { session, nonce }, deadline)?;
            self.peers.push((claim.slot, channel));
            Ok(())
        }
    }
    /// This object owns locks in the actual reader process, never a host-side
    /// surrogate. It also retains its authenticated live channel for the lease.
    pub(in crate::desktop::catalog) struct ReadLease {
        _maintenance: File,
        _slot: File,
        _guards: Vec<File>,
        channel: Channel,
        root: std::path::PathBuf,
        profile_id: (u32, u64),
    }
    impl ReadLease {
        pub(in crate::desktop::catalog) fn acquire(
            root: &Path,
            mut channel: Channel,
            deadline: Instant,
        ) -> Result<Self> {
            let offer: Offer = channel.receive(deadline)?;
            if !channel.peer().is_alive()
                || channel.peer().process_identity().0 == std::process::id()
            {
                return Err(rejected("query-unavailable"));
            }
            let _guards = guard_windows_parent(&root.join(MAINTENANCE))?;
            let _maintenance = lock_file(&root.join(MAINTENANCE), false)?;
            if catalog_schema::windows_file_id(&root.join(MAINTENANCE))? != offer.profile_id {
                return Err(rejected("query-unavailable"));
            }
            FileExt::try_lock_shared(&_maintenance)
                .map_err(|_| rejected("catalog-profile-in-use"))?;
            let slot = offer.slot;
            let name = SLOTS
                .get(slot)
                .ok_or_else(|| rejected("query-unavailable"))?;
            let _slot = lock_file(&root.join(name), false)?;
            exclusive(&_slot)?;
            channel.send(
                &Claim {
                    session: offer.session.clone(),
                    nonce: offer.nonce.clone(),
                    slot,
                },
                deadline,
            )?;
            let ack: Ack = channel.receive(deadline)?;
            if ack.session != offer.session
                || ack.nonce != offer.nonce
                || !channel.peer().is_alive()
            {
                return Err(rejected("query-unavailable"));
            }
            Ok(Self {
                _maintenance,
                _slot,
                _guards,
                channel,
                root: root.to_owned(),
                profile_id: offer.profile_id,
            })
        }
        pub(in crate::desktop::catalog) fn is_live(&self) -> bool {
            self.channel.is_live()
        }
        /// Bind all subsequent file access to the exact authenticated profile.
        pub(in crate::desktop::catalog) fn check_profile(&self, root: &Path) -> Result<()> {
            if !self.is_live()
                || root != self.root
                || catalog_schema::windows_file_id(&root.join(MAINTENANCE))? != self.profile_id
            {
                return Err(rejected("query-unavailable"));
            }
            Ok(())
        }
    }
}
