/**
 * Build the favicon set and the Open Graph image from one source logo.
 *
 * Run: node scripts/build-brand-assets.mjs /path/to/logo.jpg
 *
 * Source is the owner's brand mark. Outputs land in public/:
 *   favicon.ico, favicon-32.png, favicon-16.png, apple-touch-icon.png,
 *   images/opengraph-image.png (1200x630 on the brand background).
 *
 * Uses sharp when available (it ships with Vite's image tooling), otherwise
 * falls back to a system tool. Kept as a script rather than a build step so the
 * binary assets can be committed and never depend on the build machine.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, "..", "public");
const src = process.argv[2];
if (!src) {
  console.error("Usage: node scripts/build-brand-assets.mjs <logo.jpg>");
  process.exit(1);
}

const script = `
from PIL import Image
import os
src = ${JSON.stringify(src)}
out = ${JSON.stringify(publicDir)}
logo = Image.open(src).convert("RGBA")

def square(img, size, pad_ratio=0.12):
    pad = int(size * pad_ratio)
    inner = size - pad * 2
    w, h = img.size
    scale = min(inner / w, inner / h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    resized = img.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(resized, ((size - nw) // 2, (size - nh) // 2), resized)
    return canvas

# Favicons
square(logo, 16).save(os.path.join(out, "favicon-16.png"))
square(logo, 32).save(os.path.join(out, "favicon-32.png"))
square(logo, 180, 0.14).save(os.path.join(out, "apple-touch-icon.png"))
square(logo, 48).save(os.path.join(out, "favicon-48.png"))

# Multi-size .ico
ico_sizes = [(16,16),(32,32),(48,48)]
square(logo, 48).save(os.path.join(out, "favicon.ico"), sizes=ico_sizes)

# Open Graph 1200x630 on brand background
OG_W, OG_H = 1200, 630
bg = Image.new("RGB", (OG_W, OG_H), (10, 10, 10))
mark = logo.copy()
max_h = int(OG_H * 0.62)
scale = max_h / mark.size[1]
mark = mark.resize((round(mark.size[0] * scale), max_h), Image.LANCZOS)
bg.paste(mark, ((OG_W - mark.size[0]) // 2, (OG_H - mark.size[1]) // 2), mark)
og_path = os.path.join(out, "images", "opengraph-image.png")
os.makedirs(os.path.dirname(og_path), exist_ok=True)
bg.save(og_path, "PNG", optimize=True)
print("brand assets written to", out)
`;

const res = spawnSync("python3", ["-c", script], { stdio: "inherit" });
process.exit(res.status ?? 1);
