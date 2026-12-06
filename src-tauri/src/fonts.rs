//! Installed fonts, from Core Text: every family with the faces (weight, italic)
//! actually installed, and each face's file, so the webview can load a font that
//! its canvas can't see by name (fonts the user installed; see src/app/fonts.ts).

use serde::Serialize;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct FontFace {
    /// The face's own style name, such as "Light Italic".
    pub style: String,
    /// CSS weight, 100–900.
    pub weight: u16,
    pub italic: bool,
    /// The font file, if Core Text reports one.
    pub path: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct FontFamily {
    pub family: String,
    /// Sorted: upright before italic, then by weight. One face per (weight, italic).
    pub faces: Vec<FontFace>,
}

/// Installed font families, sorted by name, without hidden system families (names
/// starting with ".").
#[tauri::command]
pub async fn font_families() -> Vec<FontFamily> {
    tauri::async_runtime::spawn_blocking(list)
        .await
        .unwrap_or_default()
}

/// Core Text's weight trait (−1…1) as a CSS weight, with the thresholds WebKit uses.
pub fn css_weight(trait_weight: f64) -> u16 {
    const STEPS: [(f64, u16); 8] = [
        (-0.6, 100),
        (-0.365, 200),
        (-0.115, 300),
        (0.13, 400),
        (0.235, 500),
        (0.35, 600),
        (0.5, 700),
        (0.7, 800),
    ];
    STEPS
        .iter()
        .find(|(limit, _)| trait_weight < *limit)
        .map_or(900, |(_, w)| *w)
}

/// Group faces by family (case-insensitively), sort, and keep one face per (weight, italic).
pub fn group_faces(faces: impl IntoIterator<Item = (String, FontFace)>) -> Vec<FontFamily> {
    use std::collections::BTreeMap;
    let mut by_key: BTreeMap<String, FontFamily> = BTreeMap::new();
    for (family, face) in faces {
        if family.is_empty() || family.starts_with('.') {
            continue;
        }
        by_key
            .entry(family.to_lowercase())
            .or_insert_with(|| FontFamily {
                family: family.clone(),
                faces: Vec::new(),
            })
            .faces
            .push(face);
    }
    by_key
        .into_values()
        .map(|mut f| {
            // A stable sort keeps Core Text's order among equal faces; keep the first.
            f.faces.sort_by_key(|x| (x.italic, x.weight));
            f.faces.dedup_by_key(|x| (x.italic, x.weight));
            f
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn list() -> Vec<FontFamily> {
    use objc2_core_foundation::{CFDictionary, CFNumber, CFString, CFURL};
    use objc2_core_text::{
        CTFontCollection, CTFontDescriptor, kCTFontFamilyNameAttribute, kCTFontStyleNameAttribute,
        kCTFontSymbolicTrait, kCTFontTraitsAttribute, kCTFontURLAttribute, kCTFontWeightTrait,
    };
    /// kCTFontTraitItalic in CTFontSymbolicTraits.
    const ITALIC: i64 = 1 << 0;

    // SAFETY: plain Core Text calls; descriptors from a collection are CTFontDescriptors.
    let collection = unsafe { CTFontCollection::from_available_fonts(None) };
    let Some(descriptors) = (unsafe { collection.matching_font_descriptors() }) else {
        return Vec::new();
    };
    let descriptors = unsafe { descriptors.cast_unchecked::<CTFontDescriptor>() };

    let faces = descriptors.iter().filter_map(|d| {
        let string = |key: &CFString| {
            unsafe { d.attribute(key) }
                .and_then(|v| v.downcast::<CFString>().ok())
                .map(|s| s.to_string())
        };
        let family = string(unsafe { kCTFontFamilyNameAttribute })?;
        let style = string(unsafe { kCTFontStyleNameAttribute }).unwrap_or_default();
        let path = unsafe { d.attribute(kCTFontURLAttribute) }
            .and_then(|v| v.downcast::<CFURL>().ok())
            .and_then(|u| u.to_file_path())
            .map(|p| p.to_string_lossy().into_owned());
        let traits = unsafe { d.attribute(kCTFontTraitsAttribute) }
            .and_then(|v| v.downcast::<CFDictionary>().ok());
        let number = |key: &CFString| {
            let traits = traits.as_ref()?;
            // SAFETY: the traits dictionary maps CFString keys to CFNumbers.
            let traits = unsafe { traits.cast_unchecked::<CFString, CFNumber>() };
            traits.get(key)
        };
        let weight = number(unsafe { kCTFontWeightTrait })
            .and_then(|n| n.as_f64())
            .unwrap_or(0.0);
        let symbolic = number(unsafe { kCTFontSymbolicTrait })
            .and_then(|n| n.as_i64())
            .unwrap_or(0);
        Some((
            family,
            FontFace {
                style,
                weight: css_weight(weight),
                italic: symbolic & ITALIC != 0,
                path,
            },
        ))
    });
    group_faces(faces.collect::<Vec<_>>())
}

#[cfg(not(target_os = "macos"))]
fn list() -> Vec<FontFamily> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn face(weight: u16, italic: bool, style: &str) -> FontFace {
        FontFace {
            style: style.into(),
            weight,
            italic,
            path: None,
        }
    }

    #[test]
    fn weights_follow_webkit() {
        assert_eq!(css_weight(-0.8), 100);
        assert_eq!(css_weight(-0.4), 200);
        assert_eq!(css_weight(0.0), 400);
        assert_eq!(css_weight(0.4), 700);
        assert_eq!(css_weight(0.62), 800);
        assert_eq!(css_weight(1.0), 900);
    }

    #[test]
    fn groups_sorts_and_dedups() {
        let families = group_faces(vec![
            ("Poiret One".into(), face(400, false, "Regular")),
            ("Avenir".into(), face(700, true, "Heavy Oblique")),
            ("Avenir".into(), face(400, false, "Book")),
            ("Avenir".into(), face(400, false, "Roman")),
            (".Hidden".into(), face(400, false, "Regular")),
        ]);
        let names: Vec<_> = families.iter().map(|f| f.family.as_str()).collect();
        assert_eq!(names, ["Avenir", "Poiret One"]);
        assert_eq!(
            families[0].faces,
            vec![face(400, false, "Book"), face(700, true, "Heavy Oblique")]
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn lists_installed_faces() {
        let families = list();
        let times = families
            .iter()
            .find(|f| f.family == "Times New Roman")
            .expect("Times New Roman is installed on every Mac");
        assert!(times.faces.iter().any(|f| f.weight == 400 && !f.italic));
        assert!(times.faces.iter().any(|f| f.weight == 700 && f.italic));
    }
}
