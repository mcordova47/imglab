# imglab

A Mac image editor for making album artwork. New to it? Start with **[How imglab works](docs/guide.md)**. The roadmap is in [PLAN.md](PLAN.md).

## Download and install

You need a Mac with **macOS 26 Tahoe or later** (Apple Silicon or Intel). To check, choose Apple menu → About This Mac.

1. Go to the [latest release](https://github.com/mcordova47/imglab/releases/latest) and download the `.dmg` file (`imglab_…_universal.dmg`).
2. Open the downloaded file and drag **imglab** onto the **Applications** folder.
3. Open imglab from Applications. The first time, macOS stops it with a message like *"imglab" Not Opened: Apple could not verify "imglab" is free of malware*. Click **Done**.
4. Within the next hour, open **System Settings → Privacy & Security** and scroll down to the **Security** section. Next to *"imglab" was blocked to protect your Mac*, click **Open Anyway**. Confirm with **Open Anyway** again and your Mac's password.

From then on imglab opens normally, like any other app.

Why the extra step: Apple charges developers $99 a year to register their apps, and imglab isn't registered. That's all the warning means. (On macOS 15 and later, right-clicking the app and choosing Open no longer gets past it. Use System Settings as above.)

**Updates install themselves.** When there's a new version, a small "Update available, restart to install" button appears at the right of the toolbar. Click it; if you have unsaved changes, imglab asks about them first, then installs the update and reopens.

**What imglab sends over the internet:** only these.
- A check for updates, at most once a day (it downloads a small file from this GitHub page).
- When you use the open fonts browser: the list of fonts (from Fontsource), their previews (from jsDelivr), and the fonts you download (from Google Fonts).

Nothing else: no accounts, no tracking, and your images never leave your Mac.

## Setup (for development)

You need a Mac with [Homebrew](https://brew.sh). From the repo folder:

```sh
brew bundle     # installs Node and Rust (see Brewfile)
npm install
```

If you manage Node another way (nvm, for example), that works too. The Brewfile's Node is only a fallback.

## Run

```sh
npm run tauri dev
```

The first run compiles the Rust side, which takes a minute or two. Later runs start in seconds.

## Shortcuts

| Keys | Action |
|---|---|
| ⌘O | Open an image (or drop one on the window) |
| ⌘E | Export as JPEG or PNG |
| ⌘0 | Fit image to window |
| ⌘1 | Actual size (100%) |
| Pinch or ⌘-scroll | Zoom |
| Two-finger scroll or drag | Pan |
| Double-click a slider | Reset it |
