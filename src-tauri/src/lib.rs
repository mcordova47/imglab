//! Native side of imglab: file I/O, image encoding, and anything macOS-specific.
//! The webview does all pixel processing on the GPU; Rust only moves bytes.

use image::{codecs::jpeg::JpegEncoder, DynamicImage, ImageFormat, RgbaImage};
use percent_encoding::percent_decode_str;
use serde::Serialize;
use std::{fs::File, io::BufWriter};
use tauri::{ipc, AppHandle};

/// Read a file and return its raw bytes (arrives as an ArrayBuffer in JS).
#[tauri::command]
async fn read_file(path: String) -> Result<ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(ipc::Response::new(bytes))
}

/// Encode raw RGBA8 pixels (the request body) and write them to disk.
/// Metadata travels in headers: x-path (URI-encoded), x-width, x-height, x-format (png|jpeg), x-quality.
#[tauri::command]
async fn write_image(request: ipc::Request<'_>) -> Result<(), String> {
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("write_image expects a raw byte body".into());
    };
    let headers = request.headers();
    let header = |key: &str| -> Result<String, String> {
        headers
            .get(key)
            .ok_or_else(|| format!("missing header {key}"))?
            .to_str()
            .map(str::to_owned)
            .map_err(|e| e.to_string())
    };
    let path = percent_decode_str(&header("x-path")?)
        .decode_utf8()
        .map_err(|e| e.to_string())?
        .into_owned();
    let width: u32 = header("x-width")?.parse().map_err(|_| "bad x-width")?;
    let height: u32 = header("x-height")?.parse().map_err(|_| "bad x-height")?;
    let format = header("x-format")?;
    let quality: u8 = header("x-quality").ok().and_then(|q| q.parse().ok()).unwrap_or(92);
    let bytes = bytes.clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let img = RgbaImage::from_raw(width, height, bytes)
            .ok_or("pixel buffer does not match width × height")?;
        match format.as_str() {
            "png" => img
                .save_with_format(&path, ImageFormat::Png)
                .map_err(|e| e.to_string()),
            "jpeg" => {
                let rgb = DynamicImage::ImageRgba8(img).to_rgb8();
                let file = File::create(&path).map_err(|e| e.to_string())?;
                JpegEncoder::new_with_quality(BufWriter::new(file), quality)
                    .encode_image(&rgb)
                    .map_err(|e| e.to_string())
            }
            other => Err(format!("unknown format {other}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Print a message from the webview to the terminal (diagnostics and self-test output).
#[tauri::command]
fn log(message: String) {
    println!("[imglab] {message}");
}

#[derive(Serialize)]
struct SelfTest {
    input: String,
    output: String,
}

/// When IMGLAB_SELFTEST_IN / IMGLAB_SELFTEST_OUT are set, the UI runs a scripted
/// load → adjust → export pass, logs timings, and quits.
#[tauri::command]
fn selftest_config() -> Option<SelfTest> {
    Some(SelfTest {
        input: std::env::var("IMGLAB_SELFTEST_IN").ok()?,
        output: std::env::var("IMGLAB_SELFTEST_OUT").ok()?,
    })
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_image,
            log,
            selftest_config,
            quit
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
