# Kavri brand

Kavri's logo, colors, and every icon made from them.

The drawings in `logo/` and the two in `web/` are the originals. Everything else here, and each app's own copy, is made from them by one command, so they cannot drift apart:

```sh
node scripts/make-brand.mjs
```

It needs `rsvg-convert` (the `librsvg` package). Never change a PNG, an icon file, or an app's copy by hand.

## The logo

A clock inside a ring that is three quarters full: time that was recorded, with some still to go.

| File | Use it |
| --- | --- |
| `logo/kavri-mark.svg` | From 48 to 127 pixels |
| `logo/kavri-mark-small.svg` | Up to 32 pixels. One thick ring and thick hands, so it stays clear in a tab |
| `logo/kavri-mark-large.svg` | From 128 pixels. Adds the hour marks |
| `logo/kavri-logo.svg` | The mark with the name, on a light background |
| `logo/kavri-logo-on-dark.svg` | The same on a dark background |
| `logo/kavri-glyph.svg` | One color, taken from the text around it. For toolbars and anywhere that tints its icons |
| `logo/kavri-glyph-gray.svg` | The same in a gray that reads on light and dark |
| `logo/platform/` | The mark in the shape each system wants: a full square for iOS, a smaller tile for macOS, and two with room to be cut for Android |

The name is set in Figtree Bold, the web app's font, and saved as outlines, so it looks the same where the font is missing. The banner and social card are too.

Keep clear space around the logo of at least a quarter of the mark's height. Do not recolor the mark, stretch it, or put the dark-background logo on a light one.

## Colors

`web/tokens.css` has them as CSS variables.

| Color | Value | For |
| --- | --- | --- |
| Mint | `#2CC5A7` | The ring and the accent. The same as the web app's default color |
| Mint ink | `#187060` | The accent on a light background |
| Dim mint | `#1D5A4D` | The part of the ring not filled yet |
| Canvas | `#0E1513` | The tile behind the mark |
| Deep green | `#0D2820` | Large dark areas, such as the banner |
| Text | `#F3F7F5` | Text on dark |
| Muted | `#9FB3AC` | Less important text on dark |
| Border | `#28443B` | Edges on dark |

The web app does not read this file. Each person can choose their own color there, so its colors come from `look.ts`.

## Where each one goes

| Used as | Made from |
| --- | --- |
| Web app logo and tab icon: `apps/web/public/icon.svg` | `logo/kavri-mark-small.svg` |
| Tab icon for browsers without SVG: `apps/web/public/favicon.ico` | `web/favicons/favicon.ico` |
| Icon on an iPhone's home screen: `apps/web/public/apple-touch-icon.png` | `web/favicons/favicon-180x180.png` |
| Icons when the web app is installed: `apps/web/public/icon-192.png`, `icon-512.png`, `icon-maskable-512.png` | `web/favicons/` |
| API docs tab icon | The web app's `icon.svg`, read by the server |
| VS Code extension: `apps/vscode/media/icon.png` | `icons/vscode/icon@2x.png` |
| VS Code side bar: `apps/vscode/media/icon.svg` | `logo/kavri-glyph.svg` |
| VS Code settings tab: `apps/vscode/media/tab.svg` | `logo/kavri-glyph-gray.svg` |
| Browser extension: `apps/browser/public/icon-16.png` to `icon-128.png` | `icons/png/` |
| Top of the main README | `logo/kavri-logo.svg` and `logo/kavri-logo-on-dark.svg` |

Set by hand, since GitHub has no file for it: upload `web/og/og-card-1200x630.png` as the social preview in the repository's settings.

## Not used yet

- `icons/mac`, `icons/windows`, `icons/linux`, `icons/ios`, and `icons/android`, for apps that do not exist. `icons/android` has an adaptive icon: copy its folders into `res/`
- `web/banners/kavri-banner-1600x400.png`, for a profile or a post
