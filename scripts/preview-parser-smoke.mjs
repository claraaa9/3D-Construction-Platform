import { readFile } from "node:fs/promises";
import vm from "node:vm";

const appSource = await readFile("app.js", "utf8");
const startMarker = "function faceIndicesFromObj";
const endMarker = "function findRunArtifact";
const start = appSource.indexOf(startMarker);
const end = appSource.indexOf(endMarker);

if (start < 0 || end < 0 || end <= start) {
  throw new Error("Could not locate preview parser functions in app.js.");
}

const parserSource = appSource.slice(start, end);
const reliefStart = appSource.indexOf("function reliefObjFromPixels");
const reliefEnd = appSource.indexOf("function reliefObjFromCanvas");

if (reliefStart < 0 || reliefEnd < 0 || reliefEnd <= reliefStart) {
  throw new Error("Could not locate browser relief generator in app.js.");
}

const reliefSource = appSource.slice(reliefStart, reliefEnd);
const promptStart = appSource.indexOf("function promptShapeFromBrief");
const promptEnd = appSource.indexOf("async function storeGeneratedTextArtifact");

if (promptStart < 0 || promptEnd < 0 || promptEnd <= promptStart) {
  throw new Error("Could not locate browser prompt generator in app.js.");
}

const promptSource = appSource.slice(promptStart, promptEnd);
const context = {
  sampleObj: [
    "# tetra",
    "v 0 0 0",
    "v 1 0 0",
    "v 0 1 0",
    "v 0 0 1",
    "f 1 2 3",
    "f 1 2 4",
    "f 1 3 4",
    "f 2 3 4",
  ].join("\n"),
  samplePly: [
    "ply",
    "format ascii 1.0",
    "element vertex 4",
    "property float x",
    "property float y",
    "property float z",
    "element face 4",
    "property list uchar int vertex_indices",
    "end_header",
    "0 0 0",
    "1 0 0",
    "0 1 0",
    "0 0 1",
    "3 0 1 2",
    "3 0 1 3",
    "3 0 2 3",
    "3 1 2 3",
  ].join("\n"),
  reliefPixels: new Uint8ClampedArray(
    Array.from({ length: 16 * 16 }, (_, index) => {
      const x = index % 16;
      const y = Math.floor(index / 16);
      const value = Math.round(((x + y) / 30) * 255);
      return [value, 80, 255 - value, 255];
    }).flat(),
  ),
};

vm.runInNewContext(
  `${parserSource}
  globalThis.previewSmoke = {
    obj: parseObjGeometry(globalThis.sampleObj),
    ply: parsePlyGeometry(globalThis.samplePly),
  };`,
  context,
);

vm.runInNewContext(
  `${reliefSource}
  globalThis.reliefSmoke = reliefObjFromPixels(
    globalThis.reliefPixels,
    16,
    16,
    { name: "smoke-image.png" },
    { id: "RELIEF-SMOKE", generation: { brief: "blue diagonal relief" } }
  );`,
  context,
);

vm.runInNewContext(
  `${promptSource}
  globalThis.promptSmoke = promptObjFromBrief(
    "round ceramic teapot with wooden handle",
    { id: "PROMPT-SMOKE" }
  );`,
  context,
);

const result = context.previewSmoke;
if (!result?.obj || !result?.ply) throw new Error("Preview parser did not return geometry.");
if (result.obj.rawVertexCount !== 4 || result.obj.rawFaceCount !== 4) throw new Error("OBJ parser smoke failed.");
if (result.ply.rawVertexCount !== 4 || result.ply.rawFaceCount !== 4) throw new Error("PLY parser smoke failed.");
if (!result.obj.edges.length || !result.ply.edges.length) throw new Error("Preview edges were not generated.");
if (!context.reliefSmoke?.text?.includes("browser_image_relief")) throw new Error("Browser relief OBJ was not generated.");
if (!/\nv /.test(context.reliefSmoke.text) || !/\nf /.test(context.reliefSmoke.text)) throw new Error("Browser relief OBJ lacks vertices or faces.");
if (context.reliefSmoke.stats.vertices !== 34 * 34) throw new Error("Browser relief vertex count changed unexpectedly.");
if (!context.promptSmoke?.text?.includes("local_prompt_model")) throw new Error("Browser prompt OBJ was not generated.");
if (context.promptSmoke.stats.shape !== "vessel") throw new Error("Browser prompt shape routing changed unexpectedly.");
if (!/\nv /.test(context.promptSmoke.text) || !/\nf /.test(context.promptSmoke.text)) throw new Error("Browser prompt OBJ lacks vertices or faces.");

console.log("preview-parser-smoke ok");
