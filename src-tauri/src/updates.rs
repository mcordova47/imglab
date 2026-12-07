//! Whether the UI should look for updates (see src/app/updates.ts). The check and the
//! install themselves go through tauri-plugin-updater, which verifies each download
//! against the public key in tauri.conf.json (written by scripts/setup-updater.mjs).

use tauri::AppHandle;

/// False in development builds, during automated tests, and until the updater's
/// public key is configured.
#[tauri::command]
pub fn updates_enabled(app: AppHandle) -> bool {
    if cfg!(debug_assertions) {
        return false;
    }
    let set = |k: &str| std::env::var(k).is_ok_and(|v| !v.is_empty());
    if set("IMGLAB_SELFTEST_IN") || set("IMGLAB_TEST") {
        return false;
    }
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}
