import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getPath7za } from "builder-util";

const [archive, manifest, helper] = process.argv.slice(2);
// Inventory the final archive, including files added by electron-builder after afterPack.
const listing = execFileSync(await getPath7za(), ["l", "-ba", "-slt", "-sccUTF-8", archive], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
const files = [];
for (const entry of listing.trim().split(/\r?\n\r?\n/)) {
  if (/^Attributes = D/m.test(entry)) continue;
  const name = /^Path = (.+)$/m.exec(entry)?.[1].replaceAll("\\", "/");
  const size = Number(/^Size = (\d+)$/m.exec(entry)?.[1]);
  if (!name || !Number.isSafeInteger(size) || (size > 0 && !/^CRC = [0-9A-F]{8}$/m.test(entry))) {
    throw new Error(`Cannot inventory NSIS archive entry: ${entry}`);
  }
  files.push({ name, size });
}
if (!files.some(({ name }) => name === "OMP Desktop.exe")) {
  throw new Error("NSIS archive is missing OMP Desktop.exe");
}
writeFileSync(manifest, JSON.stringify(files));
execFileSync(
  "go",
  ["build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w -H=windowsgui", "-o", helper, "."],
  {
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    env: { ...process.env, GOOS: "windows", GOARCH: "amd64", CGO_ENABLED: "0" },
    stdio: "inherit",
  },
);
