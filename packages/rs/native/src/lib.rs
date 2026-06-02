use napi::bindgen_prelude::*;
use napi_derive::napi;

type WriterResult<T> = std::result::Result<T, String>;

#[napi(object)]
pub struct NativeArchiveEntry {
    pub source_kind: String,
    pub source_path: Option<String>,
    pub source_data: Option<Buffer>,
    pub archive_path: String,
    pub size: Option<i64>,
    pub mode: Option<i32>,
    pub modified_at: Option<i64>,
}

#[napi(object)]
pub struct NativeChecksumSpec {
    pub algorithm: String,
}

#[napi(object)]
pub struct NativeManifestSpec {
    pub enabled: bool,
    pub path: String,
    pub include_file_checksums: bool,
}

#[napi(object)]
pub struct NativeArchivePlan {
    pub format: String,
    pub output_path: Option<String>,
    pub entries: Vec<NativeArchiveEntry>,
    pub deterministic: bool,
    pub manifest: Option<NativeManifestSpec>,
    pub checksum: Option<NativeChecksumSpec>,
}

#[napi(object)]
#[derive(Debug)]
pub struct NativeArchiveResult {
    pub format: String,
    pub output_path: String,
    pub entries: i32,
    pub bytes_read: i64,
    pub bytes_written: i64,
    pub duration_ms: i64,
    pub checksum: Option<String>,
    pub manifest_path: Option<String>,
}

struct WriterArchiveEntry {
    source_path: Option<String>,
    source_data: Option<Vec<u8>>,
    archive_path: String,
    size: Option<i64>,
    mode: Option<i32>,
    modified_at: Option<i64>,
}

struct WriterArchivePlan {
    format: String,
    output_path: String,
    entries: Vec<WriterArchiveEntry>,
    deterministic: bool,
    checksum: Option<String>,
}

#[derive(Debug)]
struct WriterArchiveResult {
    format: String,
    output_path: String,
    entries: i32,
    bytes_read: i64,
    bytes_written: i64,
    duration_ms: i64,
    checksum: Option<String>,
}

fn map_err<E: std::fmt::Display>(e: E) -> napi::Error {
    napi::Error::new(Status::GenericFailure, e.to_string())
}

#[napi]
pub fn native_backend_name() -> &'static str {
    "rust"
}

#[napi]
pub fn execute_archive(plan: NativeArchivePlan, overwrite: bool) -> Result<NativeArchiveResult> {
    let output_path = plan
        .output_path
        .as_ref()
        .ok_or_else(|| napi::Error::new(Status::GenericFailure, "output path is required"))?;
    let writer_plan = WriterArchivePlan {
        checksum: plan.checksum.as_ref().map(|checksum| checksum.algorithm.clone()),
        deterministic: plan.deterministic,
        entries: plan.entries.iter().map(native_entry_to_writer_entry).collect(),
        format: plan.format.clone(),
        output_path: output_path.clone(),
    };

    let result = execute_writer_plan(&writer_plan, overwrite).map_err(map_err)?;

    Ok(NativeArchiveResult {
        checksum: result.checksum,
        duration_ms: result.duration_ms,
        entries: result.entries,
        bytes_read: result.bytes_read,
        bytes_written: result.bytes_written,
        format: result.format,
        manifest_path: None,
        output_path: result.output_path,
    })
}

fn native_entry_to_writer_entry(entry: &NativeArchiveEntry) -> WriterArchiveEntry {
    WriterArchiveEntry {
        archive_path: entry.archive_path.clone(),
        mode: entry.mode,
        modified_at: entry.modified_at,
        size: entry.size,
        source_data: entry.source_data.as_ref().map(|data| data.as_ref().to_vec()),
        source_path: entry.source_path.clone(),
    }
}

fn execute_writer_plan(plan: &WriterArchivePlan, overwrite: bool) -> WriterResult<WriterArchiveResult> {
    if !overwrite && std::path::Path::new(&plan.output_path).exists() {
        return Err(format!("output path already exists: {}", plan.output_path));
    }

    Err(format!("unsupported format: {}", plan.format))
}
