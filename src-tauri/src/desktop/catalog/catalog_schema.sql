CREATE TABLE catalog_pack (
  package_id TEXT NOT NULL,
  version TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL UNIQUE CHECK(length(archive_sha256)=64),
  generated_at TEXT NOT NULL,
  generated_order TEXT NOT NULL,
  source_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('external','embedded')),
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  part_count INTEGER NOT NULL CHECK(part_count>0),
  PRIMARY KEY(package_id,version)
) STRICT;
CREATE INDEX catalog_pack_high_water ON catalog_pack(package_id,generated_order DESC);

CREATE TABLE catalog_mount (
  package_id TEXT PRIMARY KEY NOT NULL,
  version TEXT NOT NULL,
  source_id TEXT NOT NULL,
  usage TEXT NOT NULL CHECK(usage IN ('reference','selection')),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  priority INTEGER NOT NULL UNIQUE CHECK(priority>=0),
  FOREIGN KEY(package_id,version) REFERENCES catalog_pack(package_id,version)
) STRICT;

CREATE TABLE catalog_document (
  package_id TEXT NOT NULL,
  version TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  mfr TEXT NOT NULL,
  file_sha256 TEXT NOT NULL CHECK(length(file_sha256)=64),
  raw_json TEXT NOT NULL CHECK(json_valid(raw_json)),
  PRIMARY KEY(package_id,version,doc_id),
  FOREIGN KEY(package_id,version) REFERENCES catalog_pack(package_id,version),
  CHECK(json_extract(raw_json,'$.id') IS doc_id AND json_extract(raw_json,'$.mfr') IS mfr
    AND lower(json_extract(raw_json,'$.fileSha256')) IS lower(file_sha256))
) STRICT;
CREATE INDEX catalog_document_owner_hash ON catalog_document(package_id,version,mfr,file_sha256);

CREATE TABLE catalog_pack_part (
  package_id TEXT NOT NULL,
  version TEXT NOT NULL,
  part_key TEXT NOT NULL,
  mfr TEXT NOT NULL,
  mpn TEXT NOT NULL,
  schema_key TEXT NOT NULL CHECK(schema_key IN ('resistor','mlcc','inductor','mcu','dcdc','ldo','charger')),
  status TEXT NOT NULL CHECK(status IN ('draft','verified','tombstone')),
  raw_json TEXT NOT NULL CHECK(json_valid(raw_json)),
  PRIMARY KEY(package_id,version,part_key),
  FOREIGN KEY(package_id,version) REFERENCES catalog_pack(package_id,version),
  CHECK(part_key=mfr||':'||mpn),
  CHECK(json_extract(raw_json,'$.mfr') IS mfr AND json_extract(raw_json,'$.mpn') IS mpn
    AND json_extract(raw_json,'$.schemaKey') IS schema_key AND json_extract(raw_json,'$.status') IS status)
) STRICT;
CREATE INDEX catalog_pack_part_by_identity ON catalog_pack_part(part_key,package_id,version);

CREATE TABLE catalog_effective_part (
  part_key TEXT PRIMARY KEY NOT NULL,
  package_id TEXT NOT NULL,
  version TEXT NOT NULL,
  schema_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','verified','tombstone')),
  FOREIGN KEY(package_id,version,part_key)
    REFERENCES catalog_pack_part(package_id,version,part_key)
) STRICT;
CREATE INDEX catalog_effective_category_status ON catalog_effective_part(schema_key,status,part_key);

CREATE TABLE catalog_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  generation INTEGER NOT NULL CHECK(generation>=0)
) STRICT;

CREATE TABLE catalog_recovery (
  generation INTEGER PRIMARY KEY CHECK(generation>0),
  package_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  last_generated_order TEXT NOT NULL
) STRICT;


CREATE TABLE catalog_source_binding (
  package_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL
) STRICT;


-- Retired arbitration epochs retain original evidence without giving it a mount
-- or occupying any current package/version/digest identity.
CREATE TABLE catalog_recovered_pack (
  recovery_generation INTEGER NOT NULL REFERENCES catalog_recovery(generation),
  version TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL CHECK(length(archive_sha256)=64),
  generated_at TEXT NOT NULL,
  generated_order TEXT NOT NULL,
  source_id TEXT NOT NULL,
  manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
  part_count INTEGER NOT NULL CHECK(part_count>0),
  PRIMARY KEY(recovery_generation,version)
) STRICT;

CREATE TABLE catalog_recovered_document (
  recovery_generation INTEGER NOT NULL,
  version TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  mfr TEXT NOT NULL,
  file_sha256 TEXT NOT NULL CHECK(length(file_sha256)=64),
  raw_json TEXT NOT NULL CHECK(json_valid(raw_json)),
  PRIMARY KEY(recovery_generation,version,doc_id),
  FOREIGN KEY(recovery_generation,version) REFERENCES catalog_recovered_pack(recovery_generation,version)
) STRICT;

CREATE TABLE catalog_recovered_part (
  recovery_generation INTEGER NOT NULL,
  version TEXT NOT NULL,
  part_key TEXT NOT NULL,
  mfr TEXT NOT NULL,
  mpn TEXT NOT NULL,
  schema_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','verified','tombstone')),
  raw_json TEXT NOT NULL CHECK(json_valid(raw_json)),
  PRIMARY KEY(recovery_generation,version,part_key),
  FOREIGN KEY(recovery_generation,version) REFERENCES catalog_recovered_pack(recovery_generation,version),
  CHECK(part_key=mfr||':'||mpn)
) STRICT;

CREATE TABLE catalog_version_switch (
  generation INTEGER PRIMARY KEY CHECK(generation>0),
  package_id TEXT NOT NULL,
  from_version TEXT,
  from_archive_sha256 TEXT CHECK(from_archive_sha256 IS NULL OR length(from_archive_sha256)=64),
  to_version TEXT NOT NULL,
  to_archive_sha256 TEXT NOT NULL CHECK(length(to_archive_sha256)=64),
  used_older_version INTEGER NOT NULL CHECK(used_older_version IN (0,1))
) STRICT;
