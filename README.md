# imglab

A Mac image editor for making album artwork. See [PLAN.md](PLAN.md) for the roadmap.

## Setup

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
