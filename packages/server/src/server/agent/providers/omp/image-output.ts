import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";

export interface OmpImageOutput {
  index: number;
  filePath: string;
  mimeType: string;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};

/** Native details retain bytes; path references also survive replay after native temp cleanup. */
export function persistOmpImageOutputs(
  images: unknown,
  imagePaths: unknown,
  outputDir?: string,
  publicationId?: string,
): OmpImageOutput[] {
  const returnedImages = Array.isArray(images) ? images : [];
  const paths = Array.isArray(imagePaths) ? imagePaths : [];
  const outputs: OmpImageOutput[] = [];
  const directory = outputDir ? join(outputDir, "generated-images") : undefined;
  for (let index = 0; index < Math.max(returnedImages.length, paths.length); index++) {
    const image = returnedImages[index];
    const sourcePath = typeof paths[index] === "string" ? paths[index] : undefined;
    const reference = imageReferencePath(directory, sourcePath, publicationId, index);
    // An ACP publication is immutable, even when the next QR scan overwrites the same file.
    if (publicationId) {
      const cached = readImageReference(directory, reference, index);
      if (cached) {
        outputs.push(cached);
        continue;
      }
    }
    const bytes = readImageBytes(image, sourcePath, outputDir);
    const mimeType = bytes && sniffImageMimeType(bytes);
    if (!bytes || !mimeType) {
      if (!publicationId) {
        const cached = readImageReference(directory, reference, index);
        if (cached) outputs.push(cached);
      }
      continue;
    }
    if (!directory) {
      // Never emit base64 into a tool card; production callers supply the blob directory.
      if (sourcePath && existsSync(sourcePath))
        outputs.push({ index, filePath: sourcePath, mimeType });
      continue;
    }
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const name = `${createHash("sha256").update(bytes).digest("hex")}.${IMAGE_EXTENSIONS[mimeType]}`;
      const filePath = join(directory, name);
      if (!existsSync(filePath)) writePrivateFile(filePath, bytes);
      outputs.push({ index, filePath, mimeType });
      if (reference) writeImageReference(reference, name, mimeType, !!publicationId);
    } catch {
      // Persistence failure must not turn generation into a broken temporary preview.
    }
  }
  return outputs;
}

function readImageBytes(
  image: unknown,
  sourcePath?: string,
  outputDir?: string,
): Buffer | undefined {
  let bytes: Buffer | undefined;
  if (image && typeof image === "object" && "data" in image && typeof image.data === "string") {
    const data = image.data.trim();
    const blob = /^blob:sha256:([a-f0-9]{64})$/.exec(data);
    if (blob && outputDir) {
      bytes = readImageFile(join(outputDir, blob[1]!));
    } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(data) && data.length % 4 !== 1) {
      const decoded = Buffer.from(data, "base64");
      if (decoded.toString("base64").replace(/=+$/, "") === data.replace(/=+$/, "")) {
        bytes = decoded;
      }
    }
  }
  if (sourcePath && (!bytes || !sniffImageMimeType(bytes))) return readImageFile(sourcePath);
  return bytes;
}

function readImageFile(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function imageReferencePath(
  directory: string | undefined,
  sourcePath: string | undefined,
  publicationId: string | undefined,
  index: number,
): string | undefined {
  if (!directory || !sourcePath) return undefined;
  const key = publicationId ? `${publicationId}\0${index}\0${sourcePath}` : sourcePath;
  return join(directory, "references", `${createHash("sha256").update(key).digest("hex")}.json`);
}

function writeImageReference(
  reference: string,
  name: string,
  mimeType: string,
  immutable: boolean,
) {
  const metadata = JSON.stringify({ name, mimeType });
  if (!immutable) {
    try {
      if (readFileSync(reference, "utf8") === metadata) return;
    } catch {
      // The first mapping has no reference yet.
    }
  }
  mkdirSync(dirname(reference), { recursive: true, mode: 0o700 });
  writePrivateFile(reference, metadata);
}

function readImageReference(
  directory: string | undefined,
  reference: string | undefined,
  index: number,
): OmpImageOutput | undefined {
  if (!directory || !reference) return undefined;
  try {
    const saved: unknown = JSON.parse(readFileSync(reference, "utf8"));
    if (
      saved &&
      typeof saved === "object" &&
      "name" in saved &&
      "mimeType" in saved &&
      typeof saved.name === "string" &&
      /^[a-f0-9]{64}\.[a-z]+$/.test(saved.name) &&
      typeof saved.mimeType === "string" &&
      IMAGE_EXTENSIONS[saved.mimeType] === extname(saved.name).slice(1)
    ) {
      const filePath = join(directory, saved.name);
      if (existsSync(filePath)) return { index, filePath, mimeType: saved.mimeType };
    }
  } catch {
    // Missing or invalid cache entries are unavailable images, not successful previews.
  }
  return undefined;
}

function sniffImageMimeType(bytes: Buffer): string | null {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "image/png";
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  const header = bytes.toString("ascii", 0, 6);
  if (bytes.length >= 10 && (header === "GIF87a" || header === "GIF89a")) return "image/gif";
  if (
    bytes.length >= 20 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function writePrivateFile(path: string, content: Buffer | string): void {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, content, { flag: "wx", mode: 0o600 });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}
