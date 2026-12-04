# Lanova branding

`icon.svg` is the **only** source of the Lanova icon. Everything else is generated from it:

```bash
node branding/generate.mjs   # also run by desktop/scripts/build.*
```

| Output | Used by |
|---|---|
| `web/indigo/public/favicon.svg`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`, `manifest.webmanifest` | Web interface (browser tab, home-screen icon) |
| `desktop/gui/public/favicon.svg` | Desktop window sidebar logo |
| `desktop/packaging/appicon.png` (1024 px) | Wails application icon |
| `desktop/packaging/windows/icon.ico` (16–256 px) | `lanova.exe`, window title bar, taskbar, NSIS installer |
| `desktop/packaging/linux/icons/<size>/lanova.png` | Linux `.desktop` / .deb / AppImage (hicolor theme) |
| `android/app/src/main/res/mipmap-*/ic_launcher.png` | Android launcher icon |

**Rules:**
- To change the icon, edit `icon.svg` and run the generator.
- Never edit the generated files by hand.
- Never let a build tool create its own icon. Wails did this once, which is why the exe had the Wails logo.
