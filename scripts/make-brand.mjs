// Makes every icon and picture from the drawings in docs/brand, and puts the apps' copies in place, so they cannot
// drift apart. Needs rsvg-convert (librsvg). Usage: node scripts/make-brand.mjs
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const brand = `${root}docs/brand/`;
const cache = new Map();

/** Small sizes get a drawing with fewer and thicker lines, and large ones get the hour marks. */
const drawing = (shape, size) => `${shape}${size <= 32 ? "-small" : size < 128 ? "" : "-large"}.svg`;

function png(source, size, height = size) {
  const key = `${source} ${size} ${height}`;
  if (!cache.has(key)) cache.set(key, execFileSync("rsvg-convert", ["-w", String(size), "-h", String(height), `${brand}${source}`], { maxBuffer: 64 * 1024 * 1024 }));
  return cache.get(key);
}
const mark = (size) => png(drawing("logo/kavri-mark", size), size);
const shape = (name, size) => png(drawing(`logo/platform/${name}`, size), size);

function save(path, data) {
  mkdirSync(dirname(`${root}${path}`), { recursive: true });
  writeFileSync(`${root}${path}`, data);
}
const copy = (from, to) => copyFileSync(`${brand}${from}`, `${root}${to}`);

/** A Windows icon that holds PNG files. */
function ico(sizes) {
  const images = sizes.map((size) => mark(size));
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach((image, index) => {
    const entry = 6 + 16 * index;
    head[entry] = head[entry + 1] = sizes[index] % 256;
    head.writeUInt16LE(1, entry + 4);
    head.writeUInt16LE(32, entry + 6);
    head.writeUInt32LE(image.length, entry + 8);
    head.writeUInt32LE(at, entry + 12);
    at += image.length;
  });
  return Buffer.concat([head, ...images]);
}

/** A macOS icon. Each part is named for its size, and the "@2x" ones have names of their own. */
function icns() {
  const parts = [["icp4", 16], ["icp5", 32], ["ic07", 128], ["ic08", 256], ["ic09", 512], ["ic10", 1024], ["ic11", 32], ["ic12", 64], ["ic13", 256], ["ic14", 512]].map(([type, size]) => {
    const image = shape("mac", size);
    const head = Buffer.alloc(8);
    head.write(type, "latin1");
    head.writeUInt32BE(image.length + 8, 4);
    return Buffer.concat([head, image]);
  });
  const head = Buffer.alloc(8);
  head.write("icns", "latin1");
  head.writeUInt32BE(8 + parts.reduce((sum, part) => sum + part.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) save(`docs/brand/icons/png/kavri-${size}.png`, mark(size));
for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) save(`docs/brand/icons/linux/kavri-${size}.png`, mark(size));
save("docs/brand/icons/windows/kavri.ico", ico([16, 24, 32, 48, 64, 128, 256]));
for (const size of [16, 32, 128, 256, 512]) {
  save(`docs/brand/icons/mac/icon_${size}x${size}.png`, shape("mac", size));
  save(`docs/brand/icons/mac/icon_${size}x${size}@2x.png`, shape("mac", size * 2));
}
save("docs/brand/icons/mac/Kavri.icns", icns());
for (const size of [20, 29, 40, 58, 60, 76, 80, 87, 120, 152, 167, 180, 1024]) save(`docs/brand/icons/ios/Icon-${size}.png`, shape("square", size));
for (const [name, scale] of [["mdpi", 1], ["hdpi", 1.5], ["xhdpi", 2], ["xxhdpi", 3], ["xxxhdpi", 4]]) {
  save(`docs/brand/icons/android/mipmap-${name}/ic_launcher.png`, mark(48 * scale));
  save(`docs/brand/icons/android/mipmap-${name}/ic_launcher_foreground.png`, png("logo/platform/foreground.svg", 108 * scale));
}
save("docs/brand/icons/vscode/icon.png", mark(128));
save("docs/brand/icons/vscode/icon@2x.png", mark(256));
for (const size of [16, 32, 48, 192, 512]) save(`docs/brand/web/favicons/favicon-${size}x${size}.png`, mark(size));
// A phone cuts the corners itself, and shows black where a picture has none.
save("docs/brand/web/favicons/favicon-180x180.png", shape("square", 180));
save("docs/brand/web/favicons/maskable-512x512.png", png("logo/platform/maskable.svg", 512));
save("docs/brand/web/favicons/favicon.ico", ico([16, 32, 48]));
save("docs/brand/web/og/og-card-1200x630.png", png("web/og/og-card.svg", 1200, 630));
save("docs/brand/web/banners/kavri-banner-1600x400.png", png("web/banners/kavri-banner.svg", 1600, 400));

// The apps' own copies.
// The page shows its logo at 24 to 28 pixels, and a tab shows it smaller still.
copy("logo/kavri-mark-small.svg", "apps/web/public/icon.svg");
for (const [from, to] of [["favicon.ico", "favicon.ico"], ["favicon-180x180.png", "apple-touch-icon.png"], ["favicon-192x192.png", "icon-192.png"], ["favicon-512x512.png", "icon-512.png"], ["maskable-512x512.png", "icon-maskable-512.png"]]) {
  copy(`web/favicons/${from}`, `apps/web/public/${to}`);
}
copy("icons/vscode/icon@2x.png", "apps/vscode/media/icon.png");
copy("logo/kavri-glyph.svg", "apps/vscode/media/icon.svg");
copy("logo/kavri-glyph-gray.svg", "apps/vscode/media/tab.svg");
for (const size of [16, 32, 48, 128]) copy(`icons/png/kavri-${size}.png`, `apps/browser/public/icon-${size}.png`);

const colors = Object.fromEntries([...readFileSync(`${brand}web/tokens.css`, "utf8").matchAll(/--kavri-([\w-]+): (#[0-9A-Fa-f]{6})/g)].map(([, name, color]) => [name, color]));
console.log(`Made ${cache.size} pictures. Colors: ${Object.entries(colors).map(([name, color]) => `${name} ${color}`).join(", ")}`);
