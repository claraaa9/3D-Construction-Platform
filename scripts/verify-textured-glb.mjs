import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const path = process.argv[2];
if (!path) {
  console.error("Usage: node scripts/verify-textured-glb.mjs /path/to/model.glb");
  process.exit(2);
}

const buffer = await readFile(resolve(path));
if (buffer.length < 20 || buffer.readUInt32LE(0) !== 0x46546c67 || buffer.readUInt32LE(4) !== 2) {
  throw new Error("Input is not a valid GLB 2.0 file.");
}
if (buffer.readUInt32LE(8) !== buffer.length) {
  throw new Error("GLB header length does not match the file size.");
}

let offset = 12;
let document = null;
while (offset + 8 <= buffer.length) {
  const chunkLength = buffer.readUInt32LE(offset);
  const chunkType = buffer.readUInt32LE(offset + 4);
  const chunkStart = offset + 8;
  const chunkEnd = chunkStart + chunkLength;
  if (chunkEnd > buffer.length) throw new Error("GLB chunk extends beyond the file.");
  if (chunkType === 0x4e4f534a) {
    const json = buffer.subarray(chunkStart, chunkEnd).toString("utf8").replace(/[\u0000 ]+$/g, "");
    document = JSON.parse(json);
    break;
  }
  offset = chunkEnd;
}

if (!document) throw new Error("GLB JSON chunk is missing.");

const materials = Array.isArray(document.materials) ? document.materials : [];
const textures = Array.isArray(document.textures) ? document.textures : [];
const images = Array.isArray(document.images) ? document.images : [];
const embeddedImages = images.filter((image) => Number.isInteger(image.bufferView) || String(image.uri || "").startsWith("data:"));
const summary = {
  path: resolve(path),
  materials: materials.length,
  textures: textures.length,
  images: images.length,
  embeddedImages: embeddedImages.length,
};

console.log(JSON.stringify(summary, null, 2));

if (!materials.length || !textures.length || !images.length || embeddedImages.length !== images.length) {
  throw new Error("GLB is not a self-contained textured asset with embedded materials, textures, and images.");
}

console.log("textured-glb verification ok");
