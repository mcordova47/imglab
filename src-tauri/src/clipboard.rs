//! The macOS pasteboard, for copy and paste (see src/app/clipboard.ts).
//!
//! Writing: the webview sends raw RGBA8 (x-width, x-height headers); it's encoded
//! as PNG and put on the general pasteboard, so other apps can paste it. A copy of
//! layers also adds `IMGLAB_TYPE`, so the pasteboard says it came from imglab. The
//! answer is the pasteboard's change count after writing: the webview keeps its
//! own, lossless clipboard and uses it while the count still matches.
//!
//! Reading: only on the user's ⌘V (recent macOS asks the user when an app reads
//! the pasteboard by itself). Image files (copied in Finder) come back as paths;
//! image data (PNG, or TIFF and the like converted to PNG) as raw RGBA8.
//! Reading the change count reads no contents.
//!
//! Automated test runs (IMGLAB_SELFTEST_IN or IMGLAB_TEST set) use a private,
//! uniquely named pasteboard instead of the general one, so tests never replace
//! what the user had copied.

use tauri::ipc;

/// True in automated test runs (the self-test or golden tests; see `test_config` in lib.rs).
fn testing() -> bool {
    let set = |k: &str| std::env::var(k).is_ok_and(|v| !v.is_empty());
    set("IMGLAB_SELFTEST_IN") || set("IMGLAB_TEST")
}

/// Free the test runs' private pasteboard (on quit).
pub fn release_test_pasteboard() {
    #[cfg(target_os = "macos")]
    mac::release_test_pasteboard();
}

/// Our own pasteboard type: present when the pasteboard holds layers copied in imglab.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const IMGLAB_TYPE: &str = "app.imglab.layers";

/// Straight-alpha RGBA8 as PNG, compressed for speed (a copy shouldn't make the user wait).
pub fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    use image::ImageEncoder;
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    if rgba.len() != width as usize * height as usize * 4 {
        return Err("pixel buffer does not match width × height".into());
    }
    let mut out = Vec::new();
    PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::Adaptive)
        .write_image(rgba, width, height, image::ExtendedColorType::Rgba8)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

/// A PNG as width and height (u32, little-endian) then RGBA8, the form the webview reads.
pub fn png_to_raw(png: &[u8]) -> Result<Vec<u8>, String> {
    let img = image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?
        .to_rgba8();
    let mut out = Vec::with_capacity(8 + img.as_raw().len());
    out.extend_from_slice(&img.width().to_le_bytes());
    out.extend_from_slice(&img.height().to_le_bytes());
    out.extend_from_slice(img.as_raw());
    Ok(out)
}

#[cfg(target_os = "macos")]
mod mac {
    use super::IMGLAB_TYPE;
    use objc2::rc::Retained;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSPasteboard, NSPasteboardTypeFileURL,
        NSPasteboardTypePNG, NSPasteboardTypeTIFF,
    };
    use objc2_foundation::{NSData, NSDictionary, NSString, NSURL};

    /// Replace the pasteboard's contents with a PNG (and our marker, for layers). Returns the new change count.
    pub fn write_png(pb: &NSPasteboard, png: &[u8], layers: bool) -> Result<isize, String> {
        pb.clearContents();
        let data = NSData::with_bytes(png);
        if !pb.setData_forType(Some(&data), unsafe { NSPasteboardTypePNG }) {
            return Err("Couldn't write the image to the pasteboard.".into());
        }
        if layers {
            pb.setString_forType(&NSString::from_str("1"), &NSString::from_str(IMGLAB_TYPE));
        }
        Ok(pb.changeCount())
    }

    /// The pasteboard's image as PNG bytes: PNG as it is, anything else AppKit reads (TIFF…) converted.
    pub fn read_png(pb: &NSPasteboard) -> Option<Vec<u8>> {
        if let Some(png) = pb.dataForType(unsafe { NSPasteboardTypePNG }) {
            return Some(png.to_vec());
        }
        let tiff = pb.dataForType(unsafe { NSPasteboardTypeTIFF })?;
        let rep: Retained<NSBitmapImageRep> = NSBitmapImageRep::imageRepWithData(&tiff)?;
        let png = unsafe {
            rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
        }?;
        Some(png.to_vec())
    }

    /// Paths of the files on the pasteboard (Finder's copy), resolving file reference URLs.
    pub fn read_file_paths(pb: &NSPasteboard) -> Vec<String> {
        let Some(items) = pb.pasteboardItems() else {
            return Vec::new();
        };
        items
            .iter()
            .filter_map(|item| {
                let s = item.stringForType(unsafe { NSPasteboardTypeFileURL })?;
                let url = NSURL::URLWithString(&s)?;
                let url = url.filePathURL().unwrap_or(url);
                Some(url.path()?.to_string())
            })
            .collect()
    }

    pub fn has_imglab_layers(pb: &NSPasteboard) -> bool {
        pb.types()
            .is_some_and(|t| t.iter().any(|t| t.to_string() == IMGLAB_TYPE))
    }

    /// The private pasteboard automated tests use, by name (made on first use).
    static TEST_PASTEBOARD: std::sync::OnceLock<String> = std::sync::OnceLock::new();

    /// The pasteboard copy and paste use: the general one (the user's), except in
    /// automated test runs, which get a private, uniquely named one, so running
    /// the tests never replaces what the user had copied.
    pub fn general() -> Retained<NSPasteboard> {
        if !super::testing() {
            return NSPasteboard::generalPasteboard();
        }
        let name = TEST_PASTEBOARD
            .get_or_init(|| NSPasteboard::pasteboardWithUniqueName().name().to_string());
        NSPasteboard::pasteboardWithName(&NSString::from_str(name))
    }

    /// Free the tests' private pasteboard, if one was made.
    pub fn release_test_pasteboard() {
        if let Some(name) = TEST_PASTEBOARD.get() {
            let pb = NSPasteboard::pasteboardWithName(&NSString::from_str(name));
            // Not in the bindings: frees the named pasteboard.
            let _: () = unsafe { objc2::msg_send![&*pb, releaseGlobally] };
        }
    }
}

/// Put raw RGBA8 (the body; x-width, x-height headers) on the pasteboard as PNG.
/// x-layers: "1" marks a copy of layers. Returns the change count after writing.
#[tauri::command]
pub async fn clipboard_write(request: ipc::Request<'_>) -> Result<i64, String> {
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("clipboard_write expects a raw byte body".into());
    };
    let header = |key: &str| -> Option<String> {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    let width: u32 = header("x-width")
        .and_then(|v| v.parse().ok())
        .ok_or("bad x-width")?;
    let height: u32 = header("x-height")
        .and_then(|v| v.parse().ok())
        .ok_or("bad x-height")?;
    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
    let layers = header("x-layers").as_deref() == Some("1");
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<i64, String> {
        #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
        let png = encode_png(width, height, &bytes)?;
        #[cfg(target_os = "macos")]
        return mac::write_png(&mac::general(), &png, layers).map(|n| n as i64);
        #[cfg(not(target_os = "macos"))]
        Err("The pasteboard is only supported on macOS.".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The pasteboard's change count: it goes up whenever anything is copied, here or in another app.
#[tauri::command]
pub fn clipboard_change_count() -> i64 {
    #[cfg(target_os = "macos")]
    return mac::general().changeCount() as i64;
    #[cfg(not(target_os = "macos"))]
    -1
}

/// What ⌘V should paste from the pasteboard, read on the user's paste only.
/// Image files come first (Finder puts an icon image next to them).
#[derive(serde::Serialize)]
pub struct PasteboardFiles {
    files: Vec<String>,
    /// Layers copied in imglab, whose contents live in the webview that copied them.
    imglab_layers: bool,
}

#[tauri::command]
pub fn clipboard_read_files() -> PasteboardFiles {
    #[cfg(target_os = "macos")]
    {
        let pb = mac::general();
        PasteboardFiles {
            files: mac::read_file_paths(&pb),
            imglab_layers: mac::has_imglab_layers(&pb),
        }
    }
    #[cfg(not(target_os = "macos"))]
    PasteboardFiles {
        files: Vec::new(),
        imglab_layers: false,
    }
}

/// The pasteboard's image as width, height (u32 LE) and RGBA8; empty if it holds none.
#[tauri::command]
pub async fn clipboard_read_image() -> Result<ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(|| -> Result<Vec<u8>, String> {
        #[cfg(target_os = "macos")]
        if let Some(png) = mac::read_png(&mac::general()) {
            return png_to_raw(&png);
        }
        Ok(Vec::new())
    })
    .await
    .map_err(|e| e.to_string())?
    .map(ipc::Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pattern(w: u32, h: u32) -> Vec<u8> {
        (0..w * h)
            .flat_map(|i| {
                [
                    (i % 251) as u8,
                    (i * 7 % 256) as u8,
                    (i / w * 3 % 256) as u8,
                    (i % 4 * 85) as u8,
                ]
            })
            .collect()
    }

    #[test]
    fn png_round_trip_is_lossless() {
        let (w, h) = (37, 21);
        let rgba = pattern(w, h);
        let raw = png_to_raw(&encode_png(w, h, &rgba).unwrap()).unwrap();
        assert_eq!(u32::from_le_bytes(raw[0..4].try_into().unwrap()), w);
        assert_eq!(u32::from_le_bytes(raw[4..8].try_into().unwrap()), h);
        assert_eq!(&raw[8..], &rgba[..]);
    }

    #[test]
    fn rejects_a_mismatched_buffer() {
        assert!(encode_png(4, 4, &[0; 10]).is_err());
    }

    /// Writes to a private, uniquely named pasteboard and reads it back: the
    /// general pasteboard (the user's) is never touched, so no privacy prompt.
    #[cfg(target_os = "macos")]
    #[test]
    fn writes_png_to_a_pasteboard() {
        use objc2_app_kit::NSPasteboard;
        let pb = NSPasteboard::pasteboardWithUniqueName();
        let (w, h) = (16, 9);
        let rgba = pattern(w, h);
        let png = encode_png(w, h, &rgba).unwrap();
        let before = pb.changeCount();
        let after = mac::write_png(&pb, &png, false).unwrap();
        assert!(after > before, "writing should bump the change count");
        assert_eq!(pb.changeCount(), after);
        assert!(!mac::has_imglab_layers(&pb));
        let read = mac::read_png(&pb).expect("a PNG on the pasteboard");
        assert_eq!(&png_to_raw(&read).unwrap()[8..], &rgba[..]);
        assert!(mac::read_file_paths(&pb).is_empty());

        mac::write_png(&pb, &png, true).unwrap();
        assert!(mac::has_imglab_layers(&pb));
        // Not in the bindings: frees the named pasteboard.
        let _: () = unsafe { objc2::msg_send![&*pb, releaseGlobally] };
    }
}
