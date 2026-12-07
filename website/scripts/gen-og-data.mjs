/**
 * Generate the per-profile Open Graph data and the public profile images.
 *
 * The site is a client-rendered SPA, so a share crawler (WhatsApp, Facebook,
 * X) sees only the static index.html. This script emits, from the same data the
 * app uses:
 *   - public/images/politicians/<asset>.jpg  (stable, crawlable image URLs), and
 *   - api/politician-og.json                 (slug -> name/office/party/image).
 * The Vercel function in api/og.js reads the JSON and returns HTML with the
 * right og: tags.
 *
 * Politician modules use Vite's import.meta.glob, so the data is bundled here
 * with esbuild and a plugin that shims the glob to a static map of public paths.
 *
 * Run: node scripts/gen-og-data.mjs
 */
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const assetsDir = path.join(root, "src", "assets", "politicians");
const publicImgDir = path.join(root, "public", "images", "politicians");
const apiDir = path.join(root, "api");

// Copy every portrait to a stable public path.
fs.mkdirSync(publicImgDir, { recursive: true });
const images = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".jpg"));
for (const file of images) {
  fs.copyFileSync(path.join(assetsDir, file), path.join(publicImgDir, file));
}

const globShim = {
  name: "glob-shim",
  setup(build) {
    build.onLoad({ filter: /data[\\/]photos\.js$/ }, (args) => {
      let src = fs.readFileSync(args.path, "utf8");
      const entries = images
        .map((f) => `"../assets/politicians/${f}": "/images/politicians/${f}"`)
        .join(",\n  ");
      src = src.replace(/import\.meta\.glob\([^)]*\)/, `({${entries}})`);
      return { contents: src, loader: "js" };
    });
  },
};

const result = await esbuild.build({
  entryPoints: [path.join(root, "src", "data", "politicians.js")],
  bundle: true,
  format: "esm",
  write: false,
  plugins: [globShim],
  logLevel: "silent",
});

const code = result.outputFiles[0].text;
const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const people = mod.UNIQUE_POLITICIANS;

const og = {};
for (const person of people) {
  og[person.id] = {
    name: person.name,
    office: person.office,
    party: person.party,
    partyName: person.partyName,
    state: person.state,
    photo: person.photoId ? `/images/politicians/${person.photoId}.jpg` : null,
    description: `${person.office}. ${person.partyName} (${person.party}). CivicSense 2027 election profile.`,
  };
}

fs.mkdirSync(apiDir, { recursive: true });
fs.writeFileSync(path.join(apiDir, "politician-og.json"), `${JSON.stringify(og, null, 2)}\n`);
console.log(`OG data written for ${Object.keys(og).length} profiles; ${images.length} images copied.`);
