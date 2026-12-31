# Ainda Estou Aqui Videos - Windows client

Electron wrapper around the hosted web app, plus the ability to share the audio of **one specific application** (like Discord does) instead of the whole system. Requires **Windows 10 version 2004 (build 19041) or newer**, x64.

The app does not bundle the web UI: it loads the hosted site (default `https://ainda-estou-aqui-videos.onrender.com`, override with the `AEA_URL` environment variable). Room links (`/r/<id>`) can be passed as a command-line argument or pasted with `Ctrl+Shift+V` (menu: Sala).

## Run in development

Requires Node.js 20+ and the .NET 10 SDK.

```
cd desktop
npm install
npm run helper          # builds bin/audio-helper.exe
set AEA_URL=http://localhost:3000   (PowerShell: $env:AEA_URL="http://localhost:3000")
npm start
```

Start the web server (`npm start` in the repo root) first when using localhost. Note that `public/desktop.js` is served by the web app, so a hosted deployment must be updated for the desktop picker to work.

## Build the installer

```
cd desktop
npm install
npm run dist            # helper publish + electron-builder -> dist/AindaEstouAqui-Setup.exe
```

CI (`.github/workflows/windows-client.yml`) does the same on `v*` tags and attaches `AindaEstouAqui-Setup.exe` to the GitHub Release. The installer is unsigned, so Windows SmartScreen will warn.

## Release a new version

Installed clients (1.1.0 and newer) update themselves from GitHub Releases using `electron-updater`. They check at startup and every 4 hours, download in the background, and install when the app closes or when the user clicks **Reiniciar agora**. Version 1.0.0 has no updater and needs one manual reinstall.

1. Raise the version: `cd desktop && npm version <x.y.z> --no-git-tag-version`, then commit.
2. Tag that commit `v<x.y.z>` and push the tag. CI fails if the tag and `desktop/package.json` differ.

The release must include `latest.yml`, which is what clients read to find the new version. Changes to the web UI only need a site deployment, not a client release.

## How per-process audio works

1. `audio-helper list` enumerates audio sessions on the default output device (IAudioSessionManager2) to fill the picker.
2. `audio-helper capture <pid>` uses the Windows process loopback API (`ActivateAudioInterfaceAsync` with `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK`, include target process tree) and writes raw 48 kHz stereo float32 PCM to stdout; silence is written as zeros to keep timing continuous. It stops when stdin closes.
3. Electron main spawns the helper and forwards the PCM over IPC (preload with context isolation) to the page.
4. An AudioWorklet (ring buffer, ~80 ms target) feeds a `MediaStreamAudioDestinationNode`; its track is added to the shared stream. It is not connected to the speakers, so the game keeps playing locally as usual.

Video comes from `getDisplayMedia`, answered by `setDisplayMediaRequestHandler` with the source chosen in the in-page picker. "Whole system audio" uses Electron's `loopback` audio.

Helper commands: `list`, `owner <hwnd>...` (window to process lookup, used to pre-select the audio app), `capture <pid>`.
