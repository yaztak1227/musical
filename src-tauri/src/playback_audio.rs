use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::UNIX_EPOCH,
};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{DecoderOptions, CODEC_TYPE_ALAC},
    errors::Error,
    formats::{FormatOptions, FormatReader},
    io::MediaSourceStream,
    meta::MetadataOptions,
    probe::Hint,
};
use tauri::{AppHandle, Manager};

const PLAYBACK_CACHE_DIR: &str = "playback-audio";
const MAX_PLAYBACK_CACHE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_GAPLESS_SOURCE_BYTES: u64 = 24 * 1024 * 1024;
static PLAYBACK_CACHE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

#[tauri::command]
pub async fn read_gapless_playback_source(
    app: AppHandle,
    track_id: String,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let track_path = crate::library::load_track_file_path(&app, &track_id)?;
        let cache_dir = app
            .path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?
            .join(PLAYBACK_CACHE_DIR);
        let source = prepare_playback_file(Path::new(&track_path), &cache_dir)?;
        let file = File::open(source).map_err(|error| error.to_string())?;
        let size = file.metadata().map_err(|error| error.to_string())?.len();
        if size > MAX_GAPLESS_SOURCE_BYTES {
            return Ok(tauri::ipc::Response::new(Vec::new()));
        }
        let mut bytes = Vec::with_capacity(size as usize);
        file.take(MAX_GAPLESS_SOURCE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        if bytes.len() as u64 > MAX_GAPLESS_SOURCE_BYTES {
            bytes.clear();
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|error| error.to_string())?
}

pub fn prepare_playback_source(app: &AppHandle, file_path: &str) -> Result<String, String> {
    let source = Path::new(file_path);
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join(PLAYBACK_CACHE_DIR);
    let prepared = prepare_playback_file(source, &cache_dir)?;
    if prepared != source {
        app.asset_protocol_scope()
            .allow_directory(&cache_dir, true)
            .map_err(|error| error.to_string())?;
        log::info!(
            "decoded ALAC playback source: {} -> {}",
            source.display(),
            prepared.display()
        );
    }
    Ok(prepared.to_string_lossy().into_owned())
}

fn prepare_playback_file(source: &Path, cache_dir: &Path) -> Result<PathBuf, String> {
    // Keep the browser's existing path for codecs it can already play. A probe
    // failure is also left to the browser so its usual source error is retained.
    let Some(mut format) = probe_alac(source)? else {
        return Ok(source.to_owned());
    };

    let _guard = PLAYBACK_CACHE_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(cache_dir).map_err(|error| error.to_string())?;
    let metadata = fs::metadata(source).map_err(|error| error.to_string())?;
    let modified = metadata
        .modified()
        .map_err(|error| error.to_string())?
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos();
    let identity = format!("{}\0{}\0{modified}", source.display(), metadata.len());
    let digest = Sha256::digest(identity.as_bytes());
    let target = cache_dir.join(format!("{digest:x}.wav"));
    if let Ok(metadata) = target.metadata() {
        if metadata.len() > 44 {
            return Ok(target);
        }
        fs::remove_file(&target).map_err(|error| error.to_string())?;
    }

    let temporary = cache_dir.join(format!("{digest:x}.{}.tmp", std::process::id()));
    let result = decode_alac_to_wav(format.as_mut(), &temporary);
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    if let Err(error) = fs::rename(&temporary, &target) {
        let _ = fs::remove_file(&temporary);
        return Err(error.to_string());
    }
    prune_playback_cache(cache_dir, &target);
    Ok(target)
}

fn probe_alac(source: &Path) -> Result<Option<Box<dyn FormatReader>>, String> {
    let file = match File::open(source) {
        Ok(file) => file,
        Err(_) => return Ok(None),
    };
    let mut hint = Hint::new();
    if let Some(extension) = source.extension().and_then(|value| value.to_str()) {
        hint.with_extension(extension);
    }
    let probed = match symphonia::default::get_probe().format(
        &hint,
        MediaSourceStream::new(Box::new(file), Default::default()),
        &FormatOptions::default(),
        &MetadataOptions::default(),
    ) {
        Ok(probed) => probed,
        Err(_) => return Ok(None),
    };
    Ok((probed
        .format
        .default_track()
        .is_some_and(|track| track.codec_params.codec == CODEC_TYPE_ALAC))
    .then_some(probed.format))
}

fn decode_alac_to_wav(format: &mut dyn FormatReader, target: &Path) -> Result<(), String> {
    let track = format
        .default_track()
        .ok_or_else(|| "ALAC track is missing".to_owned())?;
    let track_id = track.id;
    // Symphonia always returns signed 32-bit ALAC samples. The original depth
    // is stored in byte 5 of ALAC's 24/48-byte magic cookie.
    let source_bits = track
        .codec_params
        .extra_data
        .as_deref()
        .filter(|cookie| matches!(cookie.len(), 24 | 48))
        .and_then(|cookie| cookie.get(5).copied())
        .ok_or_else(|| "ALAC bit depth is missing".to_owned())?;
    let bits = match source_bits {
        1..=16 => 16,
        17..=24 => 24,
        25..=32 => 32,
        _ => return Err("ALAC bit depth is invalid".to_owned()),
    };
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|error| error.to_string())?;
    let mut writer = BufWriter::new(File::create(target).map_err(|error| error.to_string())?);
    writer
        .write_all(&[0; 44])
        .map_err(|error| error.to_string())?;
    let mut layout = None;
    let mut data_bytes = 0u64;

    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(Error::IoError(error)) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
                break
            }
            Err(Error::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(error) => return Err(error.to_string()),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = decoder.decode(&packet).map_err(|error| error.to_string())?;
        let channels =
            u16::try_from(decoded.spec().channels.count()).map_err(|error| error.to_string())?;
        let current_layout = (decoded.spec().rate, channels, bits);
        if layout.is_some_and(|previous| previous != current_layout) {
            return Err("ALAC sample layout changed during playback preparation".to_owned());
        }
        layout = Some(current_layout);

        let mut samples = SampleBuffer::<i32>::new(decoded.capacity() as u64, *decoded.spec());
        samples.copy_interleaved_ref(decoded);
        let bytes_per_sample = (bits / 8) as usize;
        let mut bytes = Vec::with_capacity(samples.samples().len() * bytes_per_sample);
        for &sample in samples.samples() {
            match bits {
                16 => bytes.extend_from_slice(&((sample >> 16) as i16).to_le_bytes()),
                24 => bytes.extend_from_slice(&(sample >> 8).to_le_bytes()[..3]),
                32 => bytes.extend_from_slice(&sample.to_le_bytes()),
                _ => unreachable!(),
            }
        }
        data_bytes = data_bytes
            .checked_add(bytes.len() as u64)
            .filter(|size| *size <= u64::from(u32::MAX - 36))
            .ok_or_else(|| "ALAC track exceeds the WAV size limit".to_owned())?;
        writer
            .write_all(&bytes)
            .map_err(|error| error.to_string())?;
    }

    let (sample_rate, channels, bits) = layout.ok_or("ALAC track contains no audio")?;
    writer.flush().map_err(|error| error.to_string())?;
    let mut file = writer.into_inner().map_err(|error| error.to_string())?;
    file.seek(SeekFrom::Start(0))
        .map_err(|error| error.to_string())?;
    write_wav_header(&mut file, sample_rate, channels, bits, data_bytes as u32)
        .map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())?;
    Ok(())
}

fn write_wav_header(
    writer: &mut impl Write,
    sample_rate: u32,
    channels: u16,
    bits: u16,
    data_bytes: u32,
) -> std::io::Result<()> {
    let block_align = channels * (bits / 8);
    let byte_rate = sample_rate * u32::from(block_align);
    writer.write_all(b"RIFF")?;
    writer.write_all(&(data_bytes + 36).to_le_bytes())?;
    writer.write_all(b"WAVEfmt ")?;
    writer.write_all(&16u32.to_le_bytes())?;
    writer.write_all(&1u16.to_le_bytes())?;
    writer.write_all(&channels.to_le_bytes())?;
    writer.write_all(&sample_rate.to_le_bytes())?;
    writer.write_all(&byte_rate.to_le_bytes())?;
    writer.write_all(&block_align.to_le_bytes())?;
    writer.write_all(&bits.to_le_bytes())?;
    writer.write_all(b"data")?;
    writer.write_all(&data_bytes.to_le_bytes())
}

fn prune_playback_cache(cache_dir: &Path, protected: &Path) {
    let mut files = match fs::read_dir(cache_dir) {
        Ok(entries) => entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if path.extension().is_none_or(|extension| extension != "wav") {
                    return None;
                }
                let metadata = entry.metadata().ok()?;
                Some((path, metadata.len(), metadata.modified().ok()?))
            })
            .collect::<Vec<_>>(),
        Err(_) => return,
    };
    let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
    files.sort_by_key(|(_, _, modified)| *modified);
    for (path, size, _) in files {
        if total <= MAX_PLAYBACK_CACHE_BYTES {
            break;
        }
        if path != protected && fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::prepare_playback_file;
    use std::{fs, path::Path, time::SystemTime};

    #[test]
    fn prepares_alac_as_seekable_pcm_and_preserves_other_sources() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/audio");
        let cache = std::env::temp_dir().join(format!(
            "musical-alac-playback-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        for (name, rate, bits, frames) in [
            ("alac-stereo-16.m4a", 44_100u32, 16u16, 11_025usize),
            ("alac-stereo-24.m4a", 48_000u32, 24u16, 12_000usize),
        ] {
            let source = root.join(name);
            let prepared = prepare_playback_file(&source, &cache).expect("decode ALAC");
            assert_ne!(prepared, source);
            assert_eq!(
                prepare_playback_file(&source, &cache).expect("reuse cache"),
                prepared
            );
            let bytes = fs::read(prepared).expect("read PCM");
            assert_eq!(&bytes[..4], b"RIFF");
            assert_eq!(&bytes[8..16], b"WAVEfmt ");
            assert_eq!(u16::from_le_bytes(bytes[20..22].try_into().unwrap()), 1);
            assert_eq!(u16::from_le_bytes(bytes[22..24].try_into().unwrap()), 2);
            assert_eq!(u32::from_le_bytes(bytes[24..28].try_into().unwrap()), rate);
            assert_eq!(u16::from_le_bytes(bytes[34..36].try_into().unwrap()), bits);
            assert_eq!(
                u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize,
                bytes.len() - 44
            );
            assert_eq!((bytes.len() - 44) / (2 * usize::from(bits / 8)), frames);
            assert!(bytes[44..].iter().any(|byte| *byte != 0));
            for index in 0..100usize {
                let amplitude = if bits == 16 { 12_000.0 } else { 3_000_000.0 };
                let expected = (amplitude
                    * (2.0 * std::f64::consts::PI * 440.0 * index as f64 / rate as f64).sin())
                .round() as i32;
                let offset = 44 + index * 2 * usize::from(bits / 8);
                let actual = if bits == 16 {
                    i16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap()) as i32
                } else {
                    let sign = if bytes[offset + 2] & 0x80 != 0 {
                        0xff
                    } else {
                        0
                    };
                    i32::from_le_bytes([bytes[offset], bytes[offset + 1], bytes[offset + 2], sign])
                };
                assert_eq!(actual, expected, "{name} frame {index}");
            }
        }
        let wav_source = Path::new("already-playable.wav");
        assert_eq!(
            prepare_playback_file(wav_source, &cache).expect("leave native source alone"),
            wav_source
        );
        fs::remove_dir_all(cache).expect("remove cache");
    }
}
