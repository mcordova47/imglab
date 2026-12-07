//! Open fonts (Google Fonts' families, all OFL, Apache or UFL licensed), browsed
//! and downloaded inside the app. No API key is involved anywhere.
//!
//! - Catalogue: Fontsource's public API, <https://api.fontsource.org/v1/fonts>: every
//!   family with its category, weights, styles, licence and subsets. Cached on disk
//!   (`<app cache>/open-fonts/catalog.json`) and refreshed after a week.
//! - Previews: one small generic file per family, the default subset (usually
//!   latin) of one weight, from Fontsource's CDN:
//!   <https://cdn.jsdelivr.net/fontsource/fonts/{id}@latest/{subset}-{weight}-{style}.woff2>.
//!   Cached in `<app cache>/open-fonts/previews/`. The user's text is never sent.
//! - Files: Google Fonts' CSS2 API, <https://fonts.googleapis.com/css2?family=…>.
//!   Asked without a browser user agent, it answers with complete (not subset) static
//!   TrueType files, one per weight and style, which both WebKit and Core Text read.
//!   They're kept in `<app data>/fonts/<id>/` with a `font.json` manifest.
//!
//! Everything goes over plain HTTPS GETs from here (Rust), so CORS doesn't apply.

use crate::fonts::FontFace;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager, ipc};

const CATALOG_URL: &str = "https://api.fontsource.org/v1/fonts";
const PREVIEW_BASE: &str = "https://cdn.jsdelivr.net/fontsource/fonts";
const CSS2_URL: &str = "https://fonts.googleapis.com/css2";
/// The catalogue is refreshed when the cached copy is older than this.
const CATALOG_MAX_AGE: Duration = Duration::from_secs(7 * 24 * 3600);

/// A downloaded open font, as stored in its `font.json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct DownloadedFont {
    /// Fontsource id, e.g. "playfair-display".
    pub id: String,
    pub family: String,
    /// SPDX licence id, e.g. "OFL-1.1".
    pub license: String,
    pub faces: Vec<StoredFace>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct StoredFace {
    pub style: String,
    pub weight: u16,
    pub italic: bool,
    /// File name inside the font's folder.
    pub file: String,
}

/// What the webview gets: the family as `font_families` lists it (faces with
/// absolute paths), plus its id and licence.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct OpenFamily {
    pub family: String,
    pub faces: Vec<FontFace>,
    pub open: OpenInfo,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct OpenInfo {
    pub id: String,
    pub license: String,
}

#[derive(Deserialize, Debug, Clone)]
pub struct DownloadRequest {
    pub id: String,
    pub family: String,
    pub license: String,
    pub weights: Vec<u16>,
    /// "normal" and/or "italic".
    pub styles: Vec<String>,
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        // Not a browser: Google's CSS2 API then serves whole TrueType files.
        .user_agent("imglab")
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())
}

fn net_error(host: &str, e: reqwest::Error) -> String {
    if e.is_connect() || e.is_timeout() {
        format!("Couldn't reach {host}. Are you offline?")
    } else {
        format!("Couldn't download from {host}: {e}")
    }
}

async fn get(url: &str) -> Result<Vec<u8>, String> {
    let host = url.split('/').nth(2).unwrap_or(url).to_owned();
    let response = client()?
        .get(url)
        .send()
        .await
        .map_err(|e| net_error(&host, e))?;
    if !response.status().is_success() {
        return Err(format!("{host} answered {}", response.status()));
    }
    let bytes = response.bytes().await.map_err(|e| net_error(&host, e))?;
    Ok(bytes.to_vec())
}

/// During automated test runs (see `test_config` in lib.rs), each run gets its own
/// temporary folders. Parallel runs, one per worktree, then can't delete or
/// overwrite each other's downloaded fonts, and tests never touch the user's real
/// downloads.
fn test_root() -> Option<PathBuf> {
    let testing = ["IMGLAB_SELFTEST_IN", "IMGLAB_TEST"]
        .iter()
        .any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty()));
    testing.then(|| std::env::temp_dir().join(format!("imglab-test-{}", std::process::id())))
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(root) = test_root() {
        return Ok(root.join("open-fonts"));
    }
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("open-fonts"))
}

/// `<app data>/fonts`, where downloaded fonts live.
fn fonts_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(root) = test_root() {
        return Ok(root.join("fonts"));
    }
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("fonts"))
}

/// Write via a temporary file and a rename, so a cache never holds half a file.
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // Unique per process, so two app instances writing the same cache file can't interleave.
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Fontsource ids, subsets: lowercase letters, digits and hyphens only.
fn is_slug(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// The catalogue JSON (Fontsource's list, as is). From the cache when it's fresh;
/// from the cache of any age when the network fails.
#[tauri::command]
pub async fn open_font_catalog(app: AppHandle, refresh: bool) -> Result<ipc::Response, String> {
    let path = cache_dir(&app)?.join("catalog.json");
    let age = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok());
    if !refresh
        && age.is_some_and(|a| a < CATALOG_MAX_AGE)
        && let Ok(bytes) = std::fs::read(&path)
    {
        return Ok(ipc::Response::new(bytes));
    }
    match get(CATALOG_URL).await {
        Ok(bytes) => {
            let _ = write_atomic(&path, &bytes);
            Ok(ipc::Response::new(bytes))
        }
        Err(e) => std::fs::read(&path).map(ipc::Response::new).map_err(|_| e),
    }
}

/// One preview file (a woff2 of one subset of one face), cached on disk.
#[tauri::command]
pub async fn open_font_preview(
    app: AppHandle,
    id: String,
    subset: String,
    weight: u16,
    italic: bool,
) -> Result<ipc::Response, String> {
    if !is_slug(&id) || !is_slug(&subset) {
        return Err("bad font id".into());
    }
    let style = if italic { "italic" } else { "normal" };
    let name = format!("{subset}-{weight}-{style}.woff2");
    let path = cache_dir(&app)?
        .join("previews")
        .join(format!("{id}-{name}"));
    if let Ok(bytes) = std::fs::read(&path) {
        return Ok(ipc::Response::new(bytes));
    }
    let bytes = get(&format!("{PREVIEW_BASE}/{id}@latest/{name}")).await?;
    let _ = write_atomic(&path, &bytes);
    Ok(ipc::Response::new(bytes))
}

/// The CSS2 API URL for every (style, weight) of a family, in the order it requires.
pub fn css2_url(family: &str, weights: &[u16], styles: &[String]) -> String {
    let mut tuples = Vec::new();
    for (ital, style) in [(0, "normal"), (1, "italic")] {
        if styles.iter().any(|s| s == style) {
            let mut ws = weights.to_vec();
            ws.sort_unstable();
            ws.dedup();
            tuples.extend(ws.into_iter().map(|w| format!("{ital},{w}")));
        }
    }
    let name: String = family
        .chars()
        .map(|c| if c == ' ' { '+' } else { c })
        .filter(|c| c.is_ascii_alphanumeric() || *c == '+')
        .collect();
    format!("{CSS2_URL}?family={name}:ital,wght@{}", tuples.join(";"))
}

/// The faces in a CSS2 answer: (weight, italic, url), one per @font-face block.
pub fn parse_css2(css: &str) -> Vec<(u16, bool, String)> {
    css.split("@font-face")
        .skip(1)
        .filter_map(|block| {
            let value = |key: &str| {
                let start = block.find(key)? + key.len();
                let rest = block[start..].trim_start_matches([':', ' ']);
                Some(rest[..rest.find([';', '\n'])?].trim().to_owned())
            };
            let weight = value("font-weight")?.parse().ok()?;
            let italic = value("font-style")? == "italic";
            let src = block.find("url(")? + 4;
            let url = &block[src..src + block[src..].find(')')?];
            let url = url.trim_matches(['\'', '"']).to_owned();
            url.starts_with("https://").then_some((weight, italic, url))
        })
        .collect()
}

/// A face's style name, as font menus show it: "Light Italic", "Regular".
pub fn style_name(weight: u16, italic: bool) -> String {
    let name = match weight {
        100 => "Thin",
        200 => "Extra Light",
        300 => "Light",
        400 => "Regular",
        500 => "Medium",
        600 => "Semibold",
        700 => "Bold",
        800 => "Extra Bold",
        900 => "Black",
        _ => "",
    };
    match (name, italic) {
        ("Regular", true) => "Italic".into(),
        ("", true) => format!("{weight} Italic"),
        ("", false) => weight.to_string(),
        (n, true) => format!("{n} Italic"),
        (n, false) => n.into(),
    }
}

fn file_name(family: &str, weight: u16, italic: bool) -> String {
    let base: String = family
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let style: String = style_name(weight, italic)
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    format!("{base}-{style}.ttf")
}

fn to_open_family(dir: &Path, font: DownloadedFont) -> OpenFamily {
    OpenFamily {
        family: font.family,
        faces: font
            .faces
            .into_iter()
            .map(|f| FontFace {
                style: f.style,
                weight: f.weight,
                italic: f.italic,
                path: Some(dir.join(f.file).to_string_lossy().into_owned()),
            })
            .collect(),
        open: OpenInfo {
            id: font.id,
            license: font.license,
        },
    }
}

/// Download every face of a family into `<app data>/fonts/<id>/` (replacing an
/// earlier download), and return it as the font list shows it.
#[tauri::command]
pub async fn open_font_download(
    app: AppHandle,
    request: DownloadRequest,
) -> Result<OpenFamily, String> {
    if !is_slug(&request.id) {
        return Err("bad font id".into());
    }
    let css = get(&css2_url(
        &request.family,
        &request.weights,
        &request.styles,
    ))
    .await?;
    let faces = parse_css2(&String::from_utf8_lossy(&css));
    if faces.is_empty() {
        return Err(format!("Google Fonts has no files for {}.", request.family));
    }
    let root = fonts_dir(&app)?;
    // Into a fresh folder first, so a failed download leaves no half a family behind.
    let partial = root.join(format!(".{}.partial", request.id));
    let _ = std::fs::remove_dir_all(&partial);
    std::fs::create_dir_all(&partial).map_err(|e| e.to_string())?;
    let mut stored = Vec::new();
    for (weight, italic, url) in faces {
        let bytes = match get(&url).await {
            Ok(b) => b,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&partial);
                return Err(e);
            }
        };
        let file = file_name(&request.family, weight, italic);
        std::fs::write(partial.join(&file), bytes).map_err(|e| e.to_string())?;
        stored.push(StoredFace {
            style: style_name(weight, italic),
            weight,
            italic,
            file,
        });
    }
    stored.sort_by_key(|f| (f.italic, f.weight));
    let font = DownloadedFont {
        id: request.id.clone(),
        family: request.family,
        license: request.license,
        faces: stored,
    };
    let json = serde_json::to_vec_pretty(&font).map_err(|e| e.to_string())?;
    std::fs::write(partial.join("font.json"), json).map_err(|e| e.to_string())?;
    let dir = root.join(&request.id);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::rename(&partial, &dir).map_err(|e| e.to_string())?;
    Ok(to_open_family(&dir, font))
}

/// Read the downloaded fonts in `root` (one folder each, with a `font.json`).
pub fn read_downloaded(root: &Path) -> Vec<OpenFamily> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out: Vec<OpenFamily> = entries
        .flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|e| {
            let dir = e.path();
            let json = std::fs::read(dir.join("font.json")).ok()?;
            let font: DownloadedFont = serde_json::from_slice(&json).ok()?;
            Some(to_open_family(&dir, font))
        })
        .collect();
    out.sort_by_key(|f| f.family.to_lowercase());
    out
}

/// Every downloaded open font.
#[tauri::command]
pub fn open_fonts_downloaded(app: AppHandle) -> Vec<OpenFamily> {
    fonts_dir(&app)
        .map(|d| read_downloaded(&d))
        .unwrap_or_default()
}

/// Delete a downloaded font's files.
#[tauri::command]
pub fn open_font_remove(app: AppHandle, id: String) -> Result<(), String> {
    if !is_slug(&id) {
        return Err("bad font id".into());
    }
    let dir = fonts_dir(&app)?.join(id);
    if dir.exists() {
        std::fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Copy a downloaded font's files into `dest`; returns the paths written.
pub fn copy_font_files(dir: &Path, dest: &Path) -> Result<Vec<PathBuf>, String> {
    let json = std::fs::read(dir.join("font.json")).map_err(|e| e.to_string())?;
    let font: DownloadedFont = serde_json::from_slice(&json).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    font.faces
        .iter()
        .map(|f| {
            let to = dest.join(&f.file);
            std::fs::copy(dir.join(&f.file), &to).map_err(|e| e.to_string())?;
            Ok(to)
        })
        .collect()
}

/// Install a downloaded font for every app: copy its files into ~/Library/Fonts.
#[tauri::command]
pub fn open_font_install_system(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    if !is_slug(&id) {
        return Err("bad font id".into());
    }
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let written = copy_font_files(&fonts_dir(&app)?.join(id), &home.join("Library/Fonts"))?;
    Ok(written
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

/// Open an https link (a font licence) in the default browser.
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.chars().any(char::is_whitespace) {
        return Err("only https links".into());
    }
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_css2_urls_in_order() {
        let url = css2_url(
            "Playfair Display",
            &[700, 400, 400],
            &["italic".into(), "normal".into()],
        );
        assert_eq!(
            url,
            "https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,700;1,400;1,700"
        );
    }

    #[test]
    fn parses_css2_faces() {
        let css = "@font-face {\n  font-family: 'Fraunces';\n  font-style: italic;\n  font-weight: 900;\n  src: url(https://fonts.gstatic.com/s/a.ttf) format('truetype');\n}\n@font-face {\n  font-family: 'Fraunces';\n  font-style: normal;\n  font-weight: 100;\n  src: url(https://fonts.gstatic.com/s/b.ttf) format('truetype');\n}\n";
        assert_eq!(
            parse_css2(css),
            vec![
                (900, true, "https://fonts.gstatic.com/s/a.ttf".into()),
                (100, false, "https://fonts.gstatic.com/s/b.ttf".into()),
            ]
        );
        assert!(parse_css2("<html>400: Missing font family</html>").is_empty());
    }

    #[test]
    fn names_styles() {
        assert_eq!(style_name(400, false), "Regular");
        assert_eq!(style_name(400, true), "Italic");
        assert_eq!(style_name(300, true), "Light Italic");
        assert_eq!(
            file_name("Playfair Display", 700, true),
            "PlayfairDisplay-BoldItalic.ttf"
        );
    }

    #[test]
    fn reads_and_copies_downloads() {
        let tmp = std::env::temp_dir().join(format!("imglab-open-fonts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let dir = tmp.join("fonts/poiret-one");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("PoiretOne-Regular.ttf"), b"ttf").unwrap();
        let font = DownloadedFont {
            id: "poiret-one".into(),
            family: "Poiret One".into(),
            license: "OFL-1.1".into(),
            faces: vec![StoredFace {
                style: "Regular".into(),
                weight: 400,
                italic: false,
                file: "PoiretOne-Regular.ttf".into(),
            }],
        };
        std::fs::write(dir.join("font.json"), serde_json::to_vec(&font).unwrap()).unwrap();
        // A half-finished download is ignored.
        std::fs::create_dir_all(tmp.join("fonts/.x.partial")).unwrap();

        let list = read_downloaded(&tmp.join("fonts"));
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].family, "Poiret One");
        assert_eq!(list[0].open.license, "OFL-1.1");
        assert!(
            list[0].faces[0]
                .path
                .as_deref()
                .unwrap()
                .ends_with("poiret-one/PoiretOne-Regular.ttf")
        );

        let written = copy_font_files(&dir, &tmp.join("Library/Fonts")).unwrap();
        assert_eq!(
            written,
            vec![tmp.join("Library/Fonts/PoiretOne-Regular.ttf")]
        );
        assert_eq!(std::fs::read(&written[0]).unwrap(), b"ttf");
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
