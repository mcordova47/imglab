//! Subject cutout ("Remove background"), with Apple's Vision framework
//! (`VNGenerateForegroundInstanceMaskRequest`, on-device, no permission needed).
//!
//! The webview sends a layer's image: its original encoded bytes (HEIC, JPEG,
//! PNG…), or, for pixels made in the app without a file, raw RGBA8 with x-width
//! and x-height headers. The answer is a soft mask of every foreground instance
//! at the image's resolution, as raw bytes: width and height (u32, little-endian)
//! then one 0–255 byte per pixel, row by row. An empty answer means Vision found
//! no subject.

use tauri::ipc;

/// A single-channel mask: 0 hides, 255 keeps.
pub struct Mask {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

/// What to cut out.
pub enum Input {
    /// An encoded image file. Decoded with ImageIO, EXIF orientation applied (as the webview's decode does).
    Encoded(Vec<u8>),
    /// Straight-alpha sRGB RGBA8, row by row.
    Rgba {
        width: usize,
        height: usize,
        data: Vec<u8>,
    },
}

#[tauri::command]
pub async fn subject_mask(request: ipc::Request<'_>) -> Result<ipc::Response, String> {
    let ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("subject_mask expects a raw byte body".into());
    };
    let header = |key: &str| -> Option<usize> {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse().ok())
    };
    let input = match (header("x-width"), header("x-height")) {
        (Some(width), Some(height)) => {
            if bytes.len() != width * height * 4 {
                return Err("pixel buffer does not match width × height".into());
            }
            Input::Rgba {
                width,
                height,
                data: bytes.clone(),
            }
        }
        _ => Input::Encoded(bytes.clone()),
    };
    let mask = tauri::async_runtime::spawn_blocking(move || foreground_mask(&input))
        .await
        .map_err(|e| e.to_string())??;
    Ok(ipc::Response::new(match mask {
        Some(m) => encode(&m),
        None => Vec::new(),
    }))
}

/// Width, height (u32 LE), then the mask bytes.
pub fn encode(mask: &Mask) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + mask.data.len());
    out.extend_from_slice(&(mask.width as u32).to_le_bytes());
    out.extend_from_slice(&(mask.height as u32).to_le_bytes());
    out.extend_from_slice(&mask.data);
    out
}

/// The mask of every foreground instance Vision finds, or None if it finds none.
#[cfg(target_os = "macos")]
pub fn foreground_mask(input: &Input) -> Result<Option<Mask>, String> {
    objc2::rc::autoreleasepool(|_| macos::foreground_mask(input))
}

#[cfg(not(target_os = "macos"))]
pub fn foreground_mask(_input: &Input) -> Result<Option<Mask>, String> {
    Err("Removing backgrounds needs macOS.".into())
}

#[cfg(target_os = "macos")]
mod macos {
    use super::{Input, Mask};
    use objc2::AnyThread;
    use objc2::rc::Retained;
    use objc2_core_foundation::{
        CFBoolean, CFData, CFDictionary, CFNumber, CFRetained, CFString, CFType,
    };
    use objc2_core_graphics::{
        CGBitmapInfo, CGColorRenderingIntent, CGColorSpace, CGDataProvider, CGImage,
        CGImageAlphaInfo, kCGColorSpaceSRGB,
    };
    use objc2_core_video::{
        CVPixelBuffer, CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow,
        CVPixelBufferGetHeight, CVPixelBufferGetPixelFormatType, CVPixelBufferGetWidth,
        CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
        kCVPixelFormatType_OneComponent8, kCVPixelFormatType_OneComponent32Float,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSError};
    use objc2_image_io::{
        CGImageSource, kCGImagePropertyPixelHeight, kCGImagePropertyPixelWidth,
        kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform,
        kCGImageSourceThumbnailMaxPixelSize,
    };
    use objc2_vision::{VNGenerateForegroundInstanceMaskRequest, VNImageRequestHandler, VNRequest};

    fn describe(e: &NSError) -> String {
        e.localizedDescription().to_string()
    }

    pub fn foreground_mask(input: &Input) -> Result<Option<Mask>, String> {
        let image = match input {
            Input::Encoded(bytes) => decode(bytes)?,
            Input::Rgba {
                width,
                height,
                data,
            } => rgba_image(*width, *height, data)?,
        };
        let handler = unsafe {
            VNImageRequestHandler::initWithCGImage_options(
                VNImageRequestHandler::alloc(),
                &image,
                &NSDictionary::new(),
            )
        };
        let request = unsafe { VNGenerateForegroundInstanceMaskRequest::new() };
        let as_request: Retained<VNRequest> =
            Retained::into_super(Retained::into_super(request.clone()));
        let requests = NSArray::from_retained_slice(&[as_request]);
        handler
            .performRequests_error(&requests)
            .map_err(|e| format!("Vision couldn't analyse the image: {}", describe(&e)))?;
        let Some(observation) = unsafe { request.results() }.and_then(|r| r.firstObject()) else {
            return Ok(None);
        };
        let instances = unsafe { observation.allInstances() };
        if instances.count() == 0 {
            return Ok(None);
        }
        let buffer = unsafe {
            observation.generateScaledMaskForImageForInstances_fromRequestHandler_error(
                &instances, &handler,
            )
        }
        .map_err(|e| format!("Vision couldn't make the mask: {}", describe(&e)))?;
        read_mask(&buffer).map(Some)
    }

    /// Decode with ImageIO at full size, with the EXIF orientation applied.
    fn decode(bytes: &[u8]) -> Result<CFRetained<CGImage>, String> {
        let data = CFData::from_bytes(bytes);
        let source = unsafe { CGImageSource::with_data(&data, None) }
            .ok_or("ImageIO couldn't read the image")?;
        let properties = unsafe { source.properties_at_index(0, None) }
            .ok_or("ImageIO couldn't read the image's size")?;
        // SAFETY: image properties map CFString keys to CFType values.
        let properties = unsafe { properties.cast_unchecked::<CFString, CFType>() };
        let dimension = |key: &CFString| {
            properties
                .get(key)
                .and_then(|v| v.downcast::<CFNumber>().ok())
                .and_then(|n| n.as_i64())
                .unwrap_or(0)
        };
        let longest = dimension(unsafe { kCGImagePropertyPixelWidth })
            .max(dimension(unsafe { kCGImagePropertyPixelHeight }));
        if longest <= 0 {
            return Err("ImageIO couldn't read the image's size".into());
        }
        let yes = CFBoolean::new(true);
        let size = CFNumber::new_i64(longest);
        let keys: [&CFString; 3] = unsafe {
            [
                kCGImageSourceCreateThumbnailFromImageAlways,
                kCGImageSourceCreateThumbnailWithTransform,
                kCGImageSourceThumbnailMaxPixelSize,
            ]
        };
        let values: [&CFType; 3] = [yes.as_ref(), yes.as_ref(), size.as_ref()];
        let options = CFDictionary::from_slices(&keys, &values);
        unsafe { source.thumbnail_at_index(0, Some(options.as_opaque())) }
            .ok_or_else(|| "ImageIO couldn't decode the image".into())
    }

    /// A CGImage over straight-alpha sRGB RGBA8 pixels.
    fn rgba_image(width: usize, height: usize, rgba: &[u8]) -> Result<CFRetained<CGImage>, String> {
        let data = CFData::from_bytes(rgba);
        let provider = CGDataProvider::with_cf_data(Some(&data)).ok_or("no data provider")?;
        let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))
            .ok_or("no sRGB colour space")?;
        unsafe {
            CGImage::new(
                width,
                height,
                8,
                32,
                width * 4,
                Some(&space),
                CGBitmapInfo(CGImageAlphaInfo::Last.0),
                Some(&provider),
                std::ptr::null(),
                false,
                CGColorRenderingIntent::RenderingIntentDefault,
            )
        }
        .ok_or_else(|| "couldn't make an image from the pixels".into())
    }

    /// Copy a one-channel float (or 8-bit) pixel buffer into bytes.
    fn read_mask(buffer: &CVPixelBuffer) -> Result<Mask, String> {
        let width = CVPixelBufferGetWidth(buffer);
        let height = CVPixelBufferGetHeight(buffer);
        let format = CVPixelBufferGetPixelFormatType(buffer);
        if unsafe { CVPixelBufferLockBaseAddress(buffer, CVPixelBufferLockFlags::ReadOnly) } != 0 {
            return Err("couldn't read the mask".into());
        }
        let base = CVPixelBufferGetBaseAddress(buffer) as *const u8;
        let stride = CVPixelBufferGetBytesPerRow(buffer);
        let mut data = vec![0u8; width * height];
        let result = if base.is_null() {
            Err("couldn't read the mask".to_string())
        } else if format == kCVPixelFormatType_OneComponent32Float {
            for y in 0..height {
                // SAFETY: the buffer is locked and holds `height` rows of `stride` bytes.
                let row = unsafe {
                    std::slice::from_raw_parts(base.add(y * stride) as *const f32, width)
                };
                for (o, v) in data[y * width..(y + 1) * width].iter_mut().zip(row) {
                    *o = (v.clamp(0.0, 1.0) * 255.0).round() as u8;
                }
            }
            Ok(())
        } else if format == kCVPixelFormatType_OneComponent8 {
            for y in 0..height {
                // SAFETY: as above.
                let row = unsafe { std::slice::from_raw_parts(base.add(y * stride), width) };
                data[y * width..(y + 1) * width].copy_from_slice(row);
            }
            Ok(())
        } else {
            Err(format!("unexpected mask format {format:#x}"))
        };
        unsafe { CVPixelBufferUnlockBaseAddress(buffer, CVPixelBufferLockFlags::ReadOnly) };
        result.map(|()| Mask {
            width,
            height,
            data,
        })
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    /// A dark disc on a light, plain background: Vision should find the disc.
    fn disc(size: usize) -> Input {
        let mut data = vec![0u8; size * size * 4];
        for y in 0..size {
            for x in 0..size {
                let d = ((x as f32 - size as f32 / 2.0).hypot(y as f32 - size as f32 / 2.0))
                    / (size as f32 / 2.0);
                let px = if d < 0.5 {
                    [200, 30, 40, 255]
                } else {
                    [235, 235, 230, 255]
                };
                data[(y * size + x) * 4..][..4].copy_from_slice(&px);
            }
        }
        Input::Rgba {
            width: size,
            height: size,
            data,
        }
    }

    #[test]
    fn masks_a_subject_at_full_resolution() {
        let mask = foreground_mask(&disc(512))
            .expect("Vision runs")
            .expect("a subject is found");
        assert_eq!((mask.width, mask.height), (512, 512));
        let at = |x: usize, y: usize| mask.data[y * 512 + x];
        assert!(at(256, 256) > 200, "centre {}", at(256, 256));
        assert!(at(4, 4) < 30, "corner {}", at(4, 4));
    }

    /// A file decodes through ImageIO. A plain flat image has no subject.
    #[test]
    fn encoded_files_and_no_subject() {
        let path = "/Library/User Pictures/Animals/Parrot.heic"; // on every Mac
        if let Ok(bytes) = std::fs::read(path) {
            let mask = foreground_mask(&Input::Encoded(bytes)).unwrap().unwrap();
            assert_eq!((mask.width, mask.height), (512, 512));
        }
        let flat = Input::Rgba {
            width: 256,
            height: 256,
            data: vec![128; 256 * 256 * 4],
        };
        assert!(foreground_mask(&flat).unwrap().is_none());
    }

    #[test]
    fn encodes_size_then_bytes() {
        let m = Mask {
            width: 2,
            height: 1,
            data: vec![0, 255],
        };
        assert_eq!(encode(&m), vec![2, 0, 0, 0, 1, 0, 0, 0, 0, 255]);
    }
}
