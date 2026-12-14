import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Preserve the notices shipped with the UI packages, including the two font
// families' separate copyright statements. Group only identical license texts.
const packages = [
  "@carbon/type", "@carbon/layout", "@carbon/grid", "@carbon/icons-react", "@carbon/icon-helpers",
  "@fontsource-variable/ibm-plex-sans", "@fontsource/ibm-plex-mono",
  "d3-scale", "d3-shape", "d3-array", "d3-color", "d3-format", "d3-interpolate", "d3-path", "d3-time", "d3-time-format", "internmap",
  "@base-ui/react", "@base-ui/utils", "@floating-ui/core", "@floating-ui/dom", "@floating-ui/react-dom", "@floating-ui/utils",
  "shadcn", "cn", "class-variance-authority", "clsx", "tailwindcss", "tw-animate-css",
];

const root = join(import.meta.dirname, "..");
const notices = new Map();
for (const name of packages) {
  const folder = join(root, "node_modules", name);
  const { version, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const files = readdirSync(folder).filter((file) => /^(license|notice)(\.(md|txt))?$/i.test(file)).sort();
  if (!files.length) throw new Error(`Missing license for ${name}`);
  const text = files.map((file) => readFileSync(join(folder, file), "utf8").trimEnd()).join("\n\n").replace(/[ \t]+$/gm, "");
  if (!notices.has(text)) notices.set(text, []);
  notices.get(text).push(`${name} ${version} (${license})`);
}

const sections = [
  "NAVRIFT | SOL Treasury Risk Tracker\nOpen-source design licenses and notices",
  ...Array.from(notices, ([text, names]) => `${names.join("\n")}\n\n${text}`),
];
mkdirSync(join(root, "public"), { recursive: true });
writeFileSync(join(root, "public/design-licenses.txt"), sections.join(`\n\n${"=".repeat(72)}\n\n`) + "\n");
