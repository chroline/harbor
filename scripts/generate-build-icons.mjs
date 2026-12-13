import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const tauri = require.resolve("@tauri-apps/cli/tauri.js");
const source = readFileSync(join(root, "assets/icon.svg"), "utf8");

// Build variants use the same wave shapes, highlights, and shadows as Harbor.
const waveColors = {
  "#acd9ef": { dev: "#ffe6a1", preview: "#dccbf5" },
  "#679ac0": { dev: "#dcb85e", preview: "#a58bda" },
  "#3d6786": { dev: "#9a7427", preview: "#6e4fa2" },
  "#233c50": { dev: "#584115", preview: "#432c65" },
  "#a6d9f2": { dev: "#ffe6a1", preview: "#ded0fa" },
  "#d7f0fa": { dev: "#fff2c9", preview: "#eee4ff" },
  "#7196ad": { dev: "#bb9139", preview: "#805da8" },
  "#729db9": { dev: "#c39f52", preview: "#9880bf" },
};

for (const color of Object.keys(waveColors)) {
  if (!source.includes(color)) {
    throw new Error(`The Harbor wave palette no longer contains ${color}.`);
  }
}

const temp = mkdtempSync(join(tmpdir(), "harbor-build-icons-"));
try {
  for (const variant of ["dev", "preview"]) {
    let icon = source;
    for (const [color, variants] of Object.entries(waveColors)) {
      icon = icon.replaceAll(color, variants[variant]);
    }

    const input = join(temp, `${variant}.svg`);
    const output = join(temp, variant);
    writeFileSync(input, icon);
    execFileSync(process.execPath, [tauri, "icon", input, "--output", output], {
      cwd: root,
    });
    copyFileSync(
      join(output, "icon.icns"),
      join(root, `src-tauri/icons/icon-${variant}.icns`),
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
