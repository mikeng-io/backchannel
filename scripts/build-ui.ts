// Builds the string modules the hub pages inline under their CSP nonce (src/html/generated/*.js,
// gitignored; the committed .d.ts files type them):
//   styles.js          Tailwind output for the stock shadcn/ui theme (src/html/globals.css), with
//                      its Geist font files inlined as data: URIs.
//   consent-client.js  Minified browser bundle that hydrates the consent page's Radix controls.
//   dashboard-client.js  Minified browser bundle that renders the dashboard's charts (Recharts).
//   wake-script.js     clients/backchannel-wake.sh, served at /clients/backchannel-wake.sh.
// `bun run test`, `bun run dev` and `bun run release` run it first. Run in the dev container.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = "src/html/generated";

function tailwind(): string {
  // Tailwind detects class names in files under --cwd: the shadcn components and the pages.
  const res = spawnSync(
    "bunx",
    ["tailwindcss", "--cwd", "src", "--input", "html/globals.css", "--output", "-", "--minify"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  if (res.status !== 0) throw new Error("tailwindcss failed");
  return res.stdout;
}

// The stylesheet is inlined, so the font files @fontsource ships next to its CSS become data:
// URIs. Only those URLs are expected; anything else would be a request the CSP blocks.
function inlineFonts(css: string): string {
  const fontDir = join(
    dirname(fileURLToPath(import.meta.resolve("@fontsource-variable/geist"))),
    "files",
  );
  return css.replace(/url\(([^)]*)\)/g, (_, url: string) => {
    const name = /^\.\/files\/([\w-]+\.woff2)$/.exec(url)?.[1];
    if (!name) throw new Error(`unexpected url() in compiled CSS: ${url}`);
    const font = readFileSync(join(fontDir, name)).toString("base64");
    return `url(data:font/woff2;base64,${font})`;
  });
}

async function bundle(entry: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  const [output] = result.outputs;
  if (!result.success || !output || result.outputs.length !== 1) {
    throw new AggregateError(result.logs, `${entry} bundle failed`);
  }
  // Inside <script>, "</script" ends the element early. react-dom has it in a string literal,
  // where "<\/" means the same. "<!--" would change how the element is parsed; there is none.
  const code = (await output.text()).replace(/<\/(script)/gi, "<\\/$1");
  if (code.includes("<!--")) throw new Error(`${entry} bundle contains <!--`);
  return code;
}

const styles = inlineFonts(tailwind());
if (/<\/style/i.test(styles)) throw new Error("compiled CSS contains </style");
writeFileSync(`${OUT}/styles.js`, `export const styles = ${JSON.stringify(styles)};\n`);

const client = await bundle("src/pairing/consent-client.tsx");
const dashboard = await bundle("src/owner/dashboard-client.tsx");
writeFileSync(
  `${OUT}/consent-client.js`,
  `export const consentClient = ${JSON.stringify(client)};\n`,
);

writeFileSync(
  `${OUT}/dashboard-client.js`,
  `export const dashboardClient = ${JSON.stringify(dashboard)};\n`,
);

// The wake script bots run locally, served by the hub itself (src/wake/script-route.ts) so a
// hub hands out the script of its own release, never whatever main holds later.
const wakeScript = readFileSync("clients/backchannel-wake.sh", "utf8");
writeFileSync(
  `${OUT}/wake-script.js`,
  `export const wakeScript = ${JSON.stringify(wakeScript)};\n`,
);

console.info(
  `Wrote ${OUT}/wake-script.js and ${OUT}/styles.js (${styles.length} bytes CSS) and ${OUT}/consent-client.js (${client.length} bytes JS) and ${OUT}/dashboard-client.js (${dashboard.length} bytes JS)`,
);
