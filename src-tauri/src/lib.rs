//! Native side of imglab: file I/O, image encoding, and anything macOS-specific.
//! The webview does all pixel processing on the GPU; Rust only moves bytes.

use image::{ImageFormat, RgbaImage, codecs::jpeg::JpegEncoder};
use percent_encoding::percent_decode_str;
use serde::Serialize;
use std::{fs::File, io::BufWriter};
use tauri::{
    AppHandle, Manager, ipc,
    menu::{Menu, MenuItem, MenuItemKind},
};

/// Read a file and return its raw bytes (arrives as an ArrayBuffer in JS).
#[tauri::command]
async fn read_file(path: String) -> Result<ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(ipc::Response::new(bytes))
}

/// Write the raw request body to x-path (URI-encoded), via a temporary file and a
/// rename, so a failed save never leaves a half-written project behind.
#[tauri::command]
async fn write_file(request: ipc::Request<'_>) -> Result<(), String> {
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("write_file expects a raw byte body".into());
    };
    let path = request
        .headers()
        .get("x-path")
        .ok_or("missing header x-path")?
        .to_str()
        .map_err(|e| e.to_string())?;
    let path = percent_decode_str(path)
        .decode_utf8()
        .map_err(|e| e.to_string())?
        .into_owned();
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let tmp = format!("{path}.tmp");
        std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &path).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            e.to_string()
        })
    })
    .await
    .map_err(|e| e.to_string())?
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
    let quality: u8 = header("x-quality")
        .ok()
        .and_then(|q| q.parse().ok())
        .unwrap_or(92);
    let bytes = bytes.clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let img = RgbaImage::from_raw(width, height, bytes)
            .ok_or("pixel buffer does not match width × height")?;
        match format.as_str() {
            "png" => img
                .save_with_format(&path, ImageFormat::Png)
                .map_err(|e| e.to_string()),
            "jpeg" => {
                // JPEG has no transparency: flatten over white (in 8-bit sRGB, like other editors).
                let rgb = flatten_over_white(&img);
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

fn flatten_over_white(img: &RgbaImage) -> image::RgbImage {
    let mut out = image::RgbImage::new(img.width(), img.height());
    for (o, p) in out.pixels_mut().zip(img.pixels()) {
        let a = p.0[3] as u32;
        for c in 0..3 {
            o.0[c] = ((p.0[c] as u32 * a + 255 * (255 - a) + 127) / 255) as u8;
        }
    }
    out
}

/// Print a message from the webview to the terminal (diagnostics and self-test output).
#[tauri::command]
fn log(message: String) {
    println!("[imglab] {message}");
}

/// Which automated test (if any) the UI should run on startup. See src/testing/.
#[derive(Serialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
enum TestConfig {
    /// IMGLAB_SELFTEST_IN / IMGLAB_SELFTEST_OUT: load → adjust → export, with timings.
    Selftest { input: String, output: String },
    /// IMGLAB_TEST=golden (IMGLAB_GOLDEN_UPDATE=1 to rewrite references).
    Golden { update: bool },
}

#[tauri::command]
fn test_config() -> Option<TestConfig> {
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    if let (Some(input), Some(output)) = (var("IMGLAB_SELFTEST_IN"), var("IMGLAB_SELFTEST_OUT")) {
        return Some(TestConfig::Selftest { input, output });
    }
    if var("IMGLAB_TEST").as_deref() == Some("golden") {
        return Some(TestConfig::Golden {
            update: var("IMGLAB_GOLDEN_UPDATE").is_some(),
        });
    }
    None
}

fn golden_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/golden")
}

/// Channel differences up to this much (out of 255) count as equal, to absorb GPU rounding.
const GOLDEN_TOLERANCE: u8 = 2;

#[derive(Serialize)]
struct GoldenResult {
    /// "match", "mismatch", or "written" (new or updated reference).
    status: &'static str,
    max_diff: u8,
    diff_pixels: usize,
}

/// Compare raw RGBA8 pixels (request body) with tests/golden/<x-name>.png.
/// Writes the reference if it's missing or x-update is "1"; on mismatch, saves
/// <name>.actual.png next to it for inspection.
#[tauri::command]
async fn golden_compare(request: ipc::Request<'_>) -> Result<GoldenResult, String> {
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("golden_compare expects a raw byte body".into());
    };
    let header = |key: &str| -> Result<String, String> {
        Ok(request
            .headers()
            .get(key)
            .ok_or_else(|| format!("missing header {key}"))?
            .to_str()
            .map_err(|e| e.to_string())?
            .to_owned())
    };
    let name = header("x-name")?;
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("bad golden name {name}"));
    }
    let width: u32 = header("x-width")?.parse().map_err(|_| "bad x-width")?;
    let height: u32 = header("x-height")?.parse().map_err(|_| "bad x-height")?;
    let update = header("x-update").is_ok_and(|v| v == "1");
    let actual = RgbaImage::from_raw(width, height, bytes.clone())
        .ok_or("pixel buffer does not match width × height")?;

    let dir = golden_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let reference_path = dir.join(format!("{name}.png"));
    let actual_path = dir.join(format!("{name}.actual.png"));
    let _ = std::fs::remove_file(&actual_path);

    if update || !reference_path.exists() {
        actual.save(&reference_path).map_err(|e| e.to_string())?;
        return Ok(GoldenResult {
            status: "written",
            max_diff: 0,
            diff_pixels: 0,
        });
    }

    let reference = image::open(&reference_path)
        .map_err(|e| e.to_string())?
        .to_rgba8();
    if reference.dimensions() != actual.dimensions() {
        actual.save(&actual_path).map_err(|e| e.to_string())?;
        return Ok(GoldenResult {
            status: "mismatch",
            max_diff: 255,
            diff_pixels: usize::MAX,
        });
    }
    let mut max_diff = 0u8;
    let mut diff_pixels = 0usize;
    for (a, r) in actual.pixels().zip(reference.pixels()) {
        let d =
            a.0.iter()
                .zip(r.0.iter())
                .map(|(x, y)| x.abs_diff(*y))
                .max()
                .unwrap_or(0);
        max_diff = max_diff.max(d);
        if d > GOLDEN_TOLERANCE {
            diff_pixels += 1;
        }
    }
    if diff_pixels > 0 {
        actual.save(&actual_path).map_err(|e| e.to_string())?;
        return Ok(GoldenResult {
            status: "mismatch",
            max_diff,
            diff_pixels,
        });
    }
    Ok(GoldenResult {
        status: "match",
        max_diff,
        diff_pixels,
    })
}

/// Installed font families, sorted and deduplicated, without hidden system
/// families (names starting with "."). The webview draws text by family name.
#[tauri::command]
async fn font_families() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(list_font_families)
        .await
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn list_font_families() -> Vec<String> {
    use objc2_core_foundation::CFString;
    use objc2_core_text::CTFontManagerCopyAvailableFontFamilyNames;
    // SAFETY: Core Text documents the result as an array of CFStrings.
    let names = unsafe { CTFontManagerCopyAvailableFontFamilyNames() };
    let names = unsafe { names.cast_unchecked::<CFString>() };
    let mut out: Vec<String> = names
        .iter()
        .map(|n| n.to_string())
        .filter(|n| !n.starts_with('.'))
        .collect();
    out.sort_by_key(|n| n.to_lowercase());
    out.dedup();
    out
}

#[cfg(not(target_os = "macos"))]
fn list_font_families() -> Vec<String> {
    Vec::new()
}

#[tauri::command]
fn quit(app: AppHandle, code: Option<i32>) {
    app.exit(code.unwrap_or(0));
}

/// The default menu, except that Quit (⌘Q) closes the window instead of exiting at
/// once, so the UI can ask about unsaved changes first. Closing the last window quits.
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.first() {
        let items = app_menu.items()?;
        if let Some(i) = items.iter().position(|item| {
            matches!(item, MenuItemKind::Predefined(p) if p.text().is_ok_and(|t| t.starts_with("Quit")))
        }) {
            app_menu.remove_at(i)?;
            let quit = MenuItem::with_id(app, QUIT_MENU_ID, "Quit imglab", true, Some("CmdOrCtrl+Q"))?;
            app_menu.insert(&quit, i)?;
        }
    }
    Ok(menu)
}

const QUIT_MENU_ID: &str = "imglab-quit";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .menu(app_menu)
        .on_menu_event(|app, event| {
            if event.id() == QUIT_MENU_ID {
                match app.get_webview_window("main") {
                    Some(window) => {
                        let _ = window.close();
                    }
                    None => app.exit(0),
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            write_image,
            log,
            test_config,
            golden_compare,
            font_families,
            quit
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
