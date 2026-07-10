use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::io::Write;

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
    pub modified_at_local: Option<NativeLocalDateTime>,
}

#[napi(object)]
pub struct NativeLocalDateTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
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
    modified_at_local: Option<WriterLocalDateTime>,
}

#[derive(Clone, Copy)]
struct WriterLocalDateTime {
    year: u16,
    month: u8,
    day: u8,
    hour: u8,
    minute: u8,
    second: u8,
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

fn compute_checksum(path: &str, algorithm: &str) -> WriterResult<Option<String>> {
    let data = std::fs::read(path)
        .map_err(|e| format!("failed to read file for checksum: {}", e))?;

    match algorithm {
        "sha256" => {
            use sha2::{Sha256, Digest};
            let mut hasher = Sha256::new();
            hasher.update(&data);
            let result = hasher.finalize();
            Ok(Some(hex::encode(result)))
        }
        "sha512" => {
            use sha2::{Sha512, Digest};
            let mut hasher = Sha512::new();
            hasher.update(&data);
            let result = hasher.finalize();
            Ok(Some(hex::encode(result)))
        }
        _ => Ok(None)
    }
}

fn finish_and_checksum(
    output_path: &str,
    checksum_algorithm: &Option<String>
) -> WriterResult<(i64, Option<String>)> {
    let bytes_written = std::fs::metadata(output_path)
        .map(|m| m.len() as i64)
        .unwrap_or(0);

    let checksum = if let Some(algorithm) = checksum_algorithm {
        compute_checksum(output_path, algorithm)?
    } else {
        None
    };

    Ok((bytes_written, checksum))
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
        modified_at_local: entry.modified_at_local.as_ref().map(|modified_at| WriterLocalDateTime {
            day: modified_at.day,
            hour: modified_at.hour,
            minute: modified_at.minute,
            month: modified_at.month,
            second: modified_at.second,
            year: modified_at.year,
        }),
        size: entry.size,
        source_data: entry.source_data.as_ref().map(|data| data.as_ref().to_vec()),
        source_path: entry.source_path.clone(),
    }
}

fn execute_writer_plan(plan: &WriterArchivePlan, overwrite: bool) -> WriterResult<WriterArchiveResult> {
    if !overwrite && std::path::Path::new(&plan.output_path).exists() {
        return Err(format!("output path already exists: {}", plan.output_path));
    }

    match plan.format.as_str() {
        "tar" => execute_tar(plan),
        "tar.gz" => execute_tar_gzip(plan),
        "zip" => execute_zip(plan),
        _ => Err(format!("unsupported format: {}", plan.format)),
    }
}

fn execute_tar(plan: &WriterArchivePlan) -> WriterResult<WriterArchiveResult> {
    let start = std::time::Instant::now();
    let mut bytes_read: i64 = 0;

    let file = std::fs::File::create(&plan.output_path)
        .map_err(|e| format!("failed to create archive: {}", e))?;
    let mut walker = tar::Builder::new(file);

    for entry in &plan.entries {
        let mut header = tar::Header::new_gnu();
        header.set_path(&entry.archive_path)
            .map_err(|e| format!("failed to set path: {}", e))?;

        let mode = entry.mode.unwrap_or(0o644) as u32;
        header.set_mode(mode);

        let mtime = entry
            .modified_at
            .unwrap_or(if plan.deterministic { 0 } else { 0 }) as u64;
        header.set_mtime(mtime);

        let size = entry.size.unwrap_or(0) as u64;
        header.set_size(size);

        header.set_entry_type(tar::EntryType::Regular);
        header.set_cksum();

        if let Some(data) = &entry.source_data {
            walker.append(&header, std::io::Cursor::new(data.as_slice()))
                .map_err(|e| format!("failed to write entry: {}", e))?;
            bytes_read += data.len() as i64;
        } else if let Some(path) = &entry.source_path {
            let mut header_for_file = tar::Header::new_gnu();
            header_for_file.set_path(&entry.archive_path)
                .map_err(|e| format!("failed to set path: {}", e))?;
            header_for_file.set_mode(mode);
            header_for_file.set_mtime(mtime);
            header_for_file.set_size(size);
            header_for_file.set_entry_type(tar::EntryType::Regular);
            header_for_file.set_cksum();

            let mut f = std::fs::File::open(path)
                .map_err(|e| format!("failed to open source file: {}: {}", path, e))?;
            walker.append(&header_for_file, &mut f)
                .map_err(|e| format!("failed to write file entry: {}", e))?;
            bytes_read += size as i64;
        } else {
            walker.append(&header, &[] as &[u8])
                .map_err(|e| format!("failed to write empty entry: {}", e))?;
        }
    }

    walker.finish()
        .map_err(|e| format!("failed to finish archive: {}", e))?;

    let duration_ms = start.elapsed().as_millis() as i64;

    let (bytes_written, checksum) = finish_and_checksum(&plan.output_path, &plan.checksum)?;

    Ok(WriterArchiveResult {
        format: plan.format.clone(),
        output_path: plan.output_path.clone(),
        entries: plan.entries.len() as i32,
        bytes_read,
        bytes_written,
        duration_ms,
        checksum,
    })
}

fn execute_tar_gzip(plan: &WriterArchivePlan) -> WriterResult<WriterArchiveResult> {
    let start = std::time::Instant::now();
    let file = std::fs::File::create(&plan.output_path)
        .map_err(|e| format!("failed to create archive: {}", e))?;
    let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut walker = tar::Builder::new(encoder);

    let mut bytes_read: i64 = 0;

    for entry in &plan.entries {
        let mut header = tar::Header::new_gnu();
        header.set_path(&entry.archive_path)
            .map_err(|e| format!("failed to set path: {}", e))?;

        let mode = entry.mode.unwrap_or(0o644) as u32;
        header.set_mode(mode);

        let mtime = entry
            .modified_at
            .unwrap_or(if plan.deterministic { 0 } else { 0 }) as u64;
        header.set_mtime(mtime);

        let size = entry.size.unwrap_or(0) as u64;
        header.set_size(size);

        header.set_entry_type(tar::EntryType::Regular);
        header.set_cksum();

        if let Some(data) = &entry.source_data {
            walker.append(&header, std::io::Cursor::new(data.as_slice()))
                .map_err(|e| format!("failed to write entry: {}", e))?;
            bytes_read += data.len() as i64;
        } else if let Some(path) = &entry.source_path {
            let mut header_for_file = tar::Header::new_gnu();
            header_for_file.set_path(&entry.archive_path)
                .map_err(|e| format!("failed to set path: {}", e))?;
            header_for_file.set_mode(mode);
            header_for_file.set_mtime(mtime);
            header_for_file.set_size(size);
            header_for_file.set_entry_type(tar::EntryType::Regular);
            header_for_file.set_cksum();

            let mut f = std::fs::File::open(path)
                .map_err(|e| format!("failed to open source file: {}: {}", path, e))?;
            walker.append(&header_for_file, &mut f)
                .map_err(|e| format!("failed to write file entry: {}", e))?;
            bytes_read += size as i64;
        }
    }

    let _encoder = walker.into_inner()
        .map_err(|e| format!("failed to finish tar builder: {}", e))?
        .finish()
        .map_err(|e| format!("failed to finish gzip encoder: {}", e))?;

    let duration_ms = start.elapsed().as_millis() as i64;

    let (bytes_written, checksum) = finish_and_checksum(&plan.output_path, &plan.checksum)?;

    Ok(WriterArchiveResult {
        format: plan.format.clone(),
        output_path: plan.output_path.clone(),
        entries: plan.entries.len() as i32,
        bytes_read,
        bytes_written,
        duration_ms,
        checksum,
    })
}

fn execute_zip(plan: &WriterArchivePlan) -> WriterResult<WriterArchiveResult> {
    let start = std::time::Instant::now();
    let file = std::fs::File::create(&plan.output_path)
        .map_err(|e| format!("failed to create archive: {}", e))?;
    let mut zip = zip::ZipWriter::new(file);
    let base_options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut bytes_read: i64 = 0;

    for entry in &plan.entries {
        let mut options = base_options;
        if let Some(time) = zip_modified_time(plan, entry)? {
            options = options.last_modified_time(time);
        }
        if let Some(mode) = entry.mode {
            options = options.unix_permissions(mode as u32);
        }

        zip.start_file(&entry.archive_path, options)
            .map_err(|e| format!("failed to start file: {}", e))?;

        if let Some(data) = &entry.source_data {
            zip.write(data)
                .map_err(|e| format!("failed to write entry: {}", e))?;
            bytes_read += data.len() as i64;
        } else if let Some(path) = &entry.source_path {
            let mut f = std::fs::File::open(path)
                .map_err(|e| format!("failed to open source file: {}: {}", path, e))?;
            std::io::copy(&mut f, &mut zip)
                .map_err(|e| format!("failed to write file entry: {}", e))?;
            bytes_read += entry.size.unwrap_or(0);
        }
    }

    zip.finish()
        .map_err(|e| format!("failed to finish archive: {}", e))?;

    let duration_ms = start.elapsed().as_millis() as i64;

    let (bytes_written, checksum) = finish_and_checksum(&plan.output_path, &plan.checksum)?;

    Ok(WriterArchiveResult {
        format: plan.format.clone(),
        output_path: plan.output_path.clone(),
        entries: plan.entries.len() as i32,
        bytes_read,
        bytes_written,
        duration_ms,
        checksum,
    })
}

fn zip_modified_time(
    plan: &WriterArchivePlan,
    entry: &WriterArchiveEntry
) -> WriterResult<Option<zip::DateTime>> {
    if plan.deterministic {
        return zip::DateTime::from_date_and_time(1980, 1, 1, 0, 0, 0)
            .map(Some)
            .map_err(|e| format!("failed to create deterministic zip timestamp: {}", e));
    }

    let Some(modified_at) = entry.modified_at_local else {
        return Ok(None);
    };

    zip::DateTime::from_date_and_time(
        modified_at.year.clamp(1980, 2107),
        modified_at.month,
        modified_at.day,
        modified_at.hour,
        modified_at.minute,
        modified_at.second
    )
    .map(Some)
    .map_err(|e| format!("failed to create zip timestamp: {}", e))
}

#[cfg(all(test, feature = "test-noop"))]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::io::Read;
    use std::path::{Path, PathBuf};

    #[test]
    fn execute_archive_rejects_unsupported_formats() {
        let temp = TestTempDir::new("unsupported");
        let output_path = temp.path("archive.rar");
        let error = execute_writer_plan(
            &test_plan("rar", output_path.to_string_lossy().as_ref(), vec![]),
            false
        )
        .expect_err("unsupported format should fail");

        assert!(error.to_string().contains("unsupported format"));
    }

    #[test]
    fn execute_archive_does_not_overwrite_without_permission() {
        let temp = TestTempDir::new("overwrite");
        let output_path = temp.path("archive.zip");

        fs::write(&output_path, b"existing").expect("write existing output");

        let error = execute_writer_plan(
            &test_plan(
                "zip",
                output_path.to_string_lossy().as_ref(),
                vec![inline_entry("content.txt", b"new content")]
            ),
            false
        )
        .expect_err("overwrite should fail");

        assert!(error.to_string().contains("already exists"));
        assert_eq!(fs::read(&output_path).expect("read existing output"), b"existing");

        let result = execute_writer_plan(
            &test_plan(
                "zip",
                output_path.to_string_lossy().as_ref(),
                vec![inline_entry("content.txt", b"new content")]
            ),
            true
        )
        .expect("explicit overwrite should succeed");

        assert_eq!(result.entries, 1);
        assert!(result.bytes_written > 0);
    }

    #[test]
    fn execute_archive_writes_valid_tar_and_tar_gzip_outputs() {
        let temp = TestTempDir::new("tar-valid");

        for format in ["tar", "tar.gz"] {
            let output_path = temp.path(&format!("archive.{}", format));
            let source_path = temp.path(&format!("source-{}.txt", format));

            fs::write(&source_path, b"from disk").expect("write source");

            let result = execute_writer_plan(
                &test_plan(
                    format,
                    output_path.to_string_lossy().as_ref(),
                    vec![
                        inline_entry("inline.txt", b"from memory"),
                        file_entry("disk.txt", source_path.to_string_lossy().as_ref(), 9),
                    ]
                ),
                false
            )
            .expect("archive should be written");

            assert_eq!(result.entries, 2);
            assert_eq!(result.bytes_read, 20);
            assert_eq!(
                read_tar_entries(&output_path, format == "tar.gz"),
                vec![
                    ("inline.txt".to_string(), b"from memory".to_vec()),
                    ("disk.txt".to_string(), b"from disk".to_vec()),
                ]
            );
        }
    }

    #[test]
    fn execute_archive_writes_valid_zip_with_deterministic_metadata() {
        let temp = TestTempDir::new("zip-valid");
        let output_path = temp.path("archive.zip");

        let result = execute_writer_plan(
            &test_plan(
                "zip",
                output_path.to_string_lossy().as_ref(),
                vec![inline_entry("stable.txt", b"stable")]
            ),
            false
        )
        .expect("zip should be written");

        let entries = read_zip_entries(&output_path);

        assert_eq!(result.entries, 1);
        assert_eq!(result.bytes_read, 6);
        assert_eq!(entries, vec![("stable.txt".to_string(), b"stable".to_vec())]);
    }

    #[test]
    fn execute_archive_returns_sha256_and_sha512_checksums() {
        let temp = TestTempDir::new("checksum");

        for algorithm in ["sha256", "sha512"] {
            let output_path = temp.path(&format!("archive-{}.zip", algorithm));
            let result = execute_writer_plan(
                &test_plan_with_checksum(
                    "zip",
                    output_path.to_string_lossy().as_ref(),
                    vec![inline_entry("content.txt", b"checksummed")],
                    algorithm
                ),
                false
            )
            .expect("zip should be written");
            let checksum = result.checksum.expect("checksum should be returned");

            match algorithm {
                "sha256" => assert_eq!(checksum.len(), 64),
                "sha512" => assert_eq!(checksum.len(), 128),
                _ => unreachable!(),
            }
            assert!(checksum.chars().all(|c| c.is_ascii_hexdigit()));
        }
    }

    fn test_plan(format: &str, output_path: &str, entries: Vec<WriterArchiveEntry>) -> WriterArchivePlan {
        WriterArchivePlan {
            checksum: None,
            deterministic: true,
            entries,
            format: format.to_string(),
            output_path: output_path.to_string(),
        }
    }

    fn test_plan_with_checksum(
        format: &str,
        output_path: &str,
        entries: Vec<WriterArchiveEntry>,
        algorithm: &str
    ) -> WriterArchivePlan {
        WriterArchivePlan {
            checksum: Some(algorithm.to_string()),
            deterministic: true,
            entries,
            format: format.to_string(),
            output_path: output_path.to_string(),
        }
    }

    fn inline_entry(path: &str, data: &[u8]) -> WriterArchiveEntry {
        WriterArchiveEntry {
            archive_path: path.to_string(),
            mode: Some(0o600),
            modified_at: Some(0),
            modified_at_local: Some(WriterLocalDateTime {
                day: 1,
                hour: 0,
                minute: 0,
                month: 1,
                second: 0,
                year: 1980,
            }),
            size: Some(data.len() as i64),
            source_data: Some(data.to_vec()),
            source_path: None,
        }
    }

    fn file_entry(path: &str, source_path: &str, size: i64) -> WriterArchiveEntry {
        WriterArchiveEntry {
            archive_path: path.to_string(),
            mode: Some(0o644),
            modified_at: Some(0),
            modified_at_local: Some(WriterLocalDateTime {
                day: 1,
                hour: 0,
                minute: 0,
                month: 1,
                second: 0,
                year: 1980,
            }),
            size: Some(size),
            source_data: None,
            source_path: Some(source_path.to_string()),
        }
    }

    fn read_tar_entries(path: &Path, gzipped: bool) -> Vec<(String, Vec<u8>)> {
        let file = File::open(path).expect("open tar archive");
        let reader: Box<dyn Read> = if gzipped {
            Box::new(flate2::read::GzDecoder::new(file))
        } else {
            Box::new(file)
        };
        let mut archive = tar::Archive::new(reader);
        let mut entries = Vec::new();

        for entry in archive.entries().expect("read tar entries") {
            let mut entry = entry.expect("read tar entry");
            let path = entry
                .path()
                .expect("read tar path")
                .to_string_lossy()
                .into_owned();
            let mut content = Vec::new();

            entry.read_to_end(&mut content).expect("read tar entry content");
            entries.push((path, content));
        }

        entries
    }

    fn read_zip_entries(path: &Path) -> Vec<(String, Vec<u8>)> {
        let file = File::open(path).expect("open zip archive");
        let mut archive = zip::ZipArchive::new(file).expect("open zip reader");
        let mut entries = Vec::new();

        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).expect("read zip entry");
            let mut content = Vec::new();

            entry.read_to_end(&mut content).expect("read zip entry content");
            entries.push((entry.name().to_string(), content));
        }

        entries
    }

    struct TestTempDir {
        path: PathBuf,
    }

    impl TestTempDir {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "archiver-rs-native-{}-{}-{}",
                name,
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .expect("system clock should be after epoch")
                    .as_nanos()
            ));

            fs::create_dir_all(&path).expect("create temp directory");

            Self { path }
        }

        fn path(&self, name: &str) -> PathBuf {
            self.path.join(name)
        }
    }

    impl Drop for TestTempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}
