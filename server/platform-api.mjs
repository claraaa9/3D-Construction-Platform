import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, extname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactRoot, listToolchainAdapters, runToolchainAdapter, safeSegment } from "./adapters/toolchain-adapters.mjs";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const stores = new Map();
const port = Number(process.env.PORT || process.argv[2] || 8765);
const dataRoot = resolve(process.env.PLATFORM_API_DATA_ROOT || process.env.MOCK_API_DATA_ROOT || "data");
const storeFile = resolve(process.env.PLATFORM_API_STORE_FILE || process.env.MOCK_API_STORE_FILE || join(dataRoot, "platform-api-store.json"));
const legacyStoreFile = resolve(process.env.MOCK_API_STORE_FILE || join(dataRoot, "mock-api-store.json"));
const maxRequestBodyChars = 18_000_000;
const maxUploadBytes = 8 * 1024 * 1024;

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json; charset=utf-8",
  ".bin": "application/octet-stream",
  ".obj": "model/obj",
  ".ply": "application/octet-stream",
};

function baseHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    ...extra,
  };
}

function sendJson(response, status, payload) {
  response.writeHead(status, baseHeaders({ "Content-Type": "application/json; charset=utf-8" }));
  response.end(JSON.stringify(payload, null, 2));
}

function sendError(response, status, error) {
  sendJson(response, status, { error });
}

function artifactUrlForPath(path) {
  if (!path) return null;
  const absolutePath = resolve(path);
  const relativePath = relative(artifactRoot, absolutePath);
  if (relativePath.startsWith("..") || relativePath === "" || resolve(artifactRoot, relativePath) !== absolutePath) return null;
  return `/artifacts/${relativePath.split(sep).map(encodeURIComponent).join("/")}`;
}

function localFileMissing(artifact = {}) {
  if (!artifact.path) return false;
  return !existsSync(resolve(artifact.path));
}

function normalizeArtifactRecord(artifact = {}, source = "artifact") {
  const missingFile = localFileMissing(artifact);
  const url = missingFile ? null : artifact.url || artifactUrlForPath(artifact.path);
  return {
    ...artifact,
    source: artifact.source || source,
    status: missingFile ? "missing" : artifact.status,
    url: missingFile ? null : url || artifact.url || null,
    missingFile: missingFile || undefined,
  };
}

function buildArtifactIndex(project) {
  const index = [];
  for (const upload of Array.isArray(project.uploads) ? project.uploads : []) {
    index.push(normalizeArtifactRecord({ ...upload, status: upload.status || "ready" }, "upload"));
  }
  for (const run of Array.isArray(project.runs) ? project.runs : []) {
    for (const asset of Array.isArray(run.inputArtifacts) ? run.inputArtifacts : []) {
      index.push(normalizeArtifactRecord({ ...asset, runId: run.id, status: asset.status || "input" }, "input"));
    }
    for (const artifact of Array.isArray(run.artifacts) ? run.artifacts : []) {
      index.push(normalizeArtifactRecord({ ...artifact, runId: run.id }, artifact.source || "run"));
    }
  }
  return index
    .filter((artifact) => artifact.name)
    .slice(0, 400)
    .map((artifact, indexId) => ({
      id: artifact.id || `${safeSegment(project.projectId)}-artifact-${indexId + 1}`,
      name: artifact.name,
      type: artifact.type || "artifact",
      status: artifact.status || "ready",
      runId: artifact.runId || null,
      size: artifact.size || 0,
      path: artifact.path || null,
      url: artifact.url || null,
      source: artifact.source || "artifact",
      texture: Boolean(artifact.texture),
      materialMode: artifact.materialMode || null,
      qualityProfile: artifact.qualityProfile || null,
      updatedAt: artifact.updatedAt || artifact.uploadedAt || artifact.generatedAt || project.updatedAt,
    }));
}

function projectAssetsView(project) {
  return {
    uploads: (Array.isArray(project.uploads) ? project.uploads : []).map((upload) => normalizeArtifactRecord(upload, "upload")),
    runs: (Array.isArray(project.runs) ? project.runs : []).map((run) => ({
      ...run,
      inputArtifacts: (Array.isArray(run.inputArtifacts) ? run.inputArtifacts : []).map((asset) =>
        normalizeArtifactRecord(asset, "input"),
      ),
      artifacts: (Array.isArray(run.artifacts) ? run.artifacts : []).map((artifact) =>
        normalizeArtifactRecord(artifact, artifact.source || "run"),
      ),
    })),
  };
}

function projectView(project) {
  const assetView = projectAssetsView(project);
  const view = {
    ...project,
    ...assetView,
  };
  return {
    ...view,
    artifactIndex: buildArtifactIndex(view),
  };
}

async function persistStores() {
  await mkdir(dirname(storeFile), { recursive: true });
  const payload = {
    schemaVersion: "3d-construction-platform.platform-store.v1",
    updatedAt: new Date().toISOString(),
    projects: Object.fromEntries(Array.from(stores.entries()).map(([projectId, project]) => [projectId, projectView(project)])),
  };
  const tmpFile = `${storeFile}.tmp`;
  await writeFile(tmpFile, JSON.stringify(payload, null, 2));
  await rename(tmpFile, storeFile);
}

async function loadStoreFile(filePath) {
  const payload = JSON.parse(await readFile(filePath, "utf8"));
  const projects = payload.projects && typeof payload.projects === "object" ? payload.projects : {};
  for (const [projectId, project] of Object.entries(projects)) {
    stores.set(projectId, normalizeProjectSnapshot(project, projectId));
  }
}

async function loadStores() {
  const candidateFiles = Array.from(new Set([storeFile, legacyStoreFile]));
  for (const filePath of candidateFiles) {
    try {
      await loadStoreFile(filePath);
      return;
    } catch (error) {
      if (error.code !== "ENOENT") console.warn(`Platform API store could not be loaded from ${filePath}: ${error.message}`);
    }
  }
}

async function readJsonBody(request) {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > maxRequestBodyChars) {
      throw new Error("Request body too large.");
    }
  }
  return raw ? JSON.parse(raw) : {};
}

function emptyProject(projectId) {
  return {
    schemaVersion: "3d-construction-platform.project.v2",
    prototypeVersion: "platform-api",
    projectId,
    config: null,
    activeRunId: null,
    runs: [],
    uploads: [],
    assetManifest: null,
    routeAdvisor: null,
    activeDispatch: null,
    updatedAt: new Date().toISOString(),
  };
}

function getProject(projectId) {
  if (!stores.has(projectId)) stores.set(projectId, emptyProject(projectId));
  return stores.get(projectId);
}

function normalizeProjectSnapshot(snapshot, projectId) {
  return {
    schemaVersion: snapshot.schemaVersion || "3d-construction-platform.project.v2",
    prototypeVersion: "platform-api",
    projectId,
    exportedAt: snapshot.exportedAt || null,
    config: snapshot.config || null,
    activeRunId: snapshot.activeRunId || null,
    runs: Array.isArray(snapshot.runs) ? snapshot.runs : [],
    uploads: Array.isArray(snapshot.uploads) ? snapshot.uploads : [],
    assetManifest: snapshot.assetManifest || null,
    toolchain: snapshot.toolchain || null,
    routeAdvisor: snapshot.routeAdvisor || null,
    activeDispatch: snapshot.activeDispatch || null,
    updatedAt: new Date().toISOString(),
  };
}

function findRun(project, runId) {
  return project.runs.find((run) => run && run.id === runId) || null;
}

function upsertRun(project, run) {
  const index = project.runs.findIndex((item) => item && item.id === run.id);
  if (index >= 0) project.runs[index] = run;
  else project.runs.unshift(run);
  project.activeRunId = run.id;
  project.updatedAt = new Date().toISOString();
  return run;
}

function removeRun(project, runId) {
  const runs = Array.isArray(project.runs) ? project.runs : [];
  const index = runs.findIndex((run) => run && run.id === runId);
  if (index < 0) return null;
  const [removedRun] = runs.splice(index, 1);
  project.runs = runs;
  if (project.activeRunId === runId || !runs.some((run) => run && run.id === project.activeRunId)) {
    project.activeRunId = runs[0]?.id || null;
  }
  project.updatedAt = new Date().toISOString();
  return removedRun;
}

function removeAllRuns(project) {
  const removedRuns = Array.isArray(project.runs) ? project.runs.filter((run) => run && run.id) : [];
  project.runs = [];
  project.activeRunId = null;
  project.updatedAt = new Date().toISOString();
  return removedRuns;
}

function uploadExtension(name = "") {
  return String(name).split(".").pop()?.toLowerCase() || "file";
}

function uploadType(name = "", mime = "") {
  const extension = uploadExtension(name);
  if (mime.startsWith("image/") || ["png", "jpg", "jpeg", "webp"].includes(extension)) return "image";
  if (mime.startsWith("video/") || ["mp4", "mov", "webm"].includes(extension)) return "video";
  if (["glb", "gltf", "obj", "stl"].includes(extension)) return "mesh";
  if (["ply", "las"].includes(extension)) return "point-cloud";
  if (extension === "splat") return "splat";
  if (["json", "md", "txt"].includes(extension)) return "metadata";
  return "asset";
}

function graphdecoArtifactType(name = "", mime = "") {
  const lowerName = String(name).toLowerCase();
  const extension = uploadExtension(lowerName);
  if (extension === "ply") return "point-cloud";
  if (lowerName === "training_log.json" || (extension === "json" && lowerName.includes("log"))) return "training-log";
  if (extension === "json") return "training-manifest";
  return uploadType(name, mime);
}

function contentTypeForName(name = "") {
  const extension = extname(name).toLowerCase();
  return contentTypes[extension] || "application/octet-stream";
}

function isPathInsideRoot(root, path) {
  const absoluteRoot = resolve(root);
  const absolutePath = resolve(path);
  const relativePath = relative(absoluteRoot, absolutePath);
  return relativePath === "" || (!relativePath.startsWith("..") && resolve(absoluteRoot, relativePath) === absolutePath);
}

function graphdecoImportRoots() {
  const configuredRoots = String(process.env.GRAPHDECO_IMPORT_ROOTS || "")
    .split(delimiter)
    .map((item) => item.trim())
    .filter(Boolean);
  return Array.from(new Set([artifactRoot, rootDir, ...configuredRoots].map((path) => resolve(path))));
}

function assertGraphdecoLocalPathAllowed(path) {
  const absolutePath = resolve(path);
  const allowedRoots = graphdecoImportRoots();
  if (allowedRoots.some((root) => isPathInsideRoot(root, absolutePath))) return absolutePath;
  throw new Error(
    `Local GraphDECO import path ${absolutePath} is outside allowed roots. Move it under this workspace or set GRAPHDECO_IMPORT_ROOTS to allow that directory.`,
  );
}

function normalizeGraphdecoLocalImportRequests(body = {}) {
  const requests = [];
  const pushOne = (item, kind = "auto") => {
    if (!item) return;
    if (typeof item === "string") {
      const path = item.trim();
      if (path) requests.push({ path, kind });
      return;
    }
    if (typeof item === "object" && typeof item.path === "string" && item.path.trim()) {
      requests.push({ path: item.path.trim(), kind: item.kind || kind, name: item.name ? String(item.name) : "" });
    }
  };
  const pushMany = (value, kind = "auto") => {
    if (Array.isArray(value)) value.forEach((item) => pushOne(item, kind));
    else pushOne(value, kind);
  };

  pushMany(body.localPath);
  pushMany(body.localPaths);
  pushMany(body.graphdecoOutputPath, "directory");
  pushMany(body.graphdecoModelPath, "directory");
  pushMany(body.localDirectory, "directory");
  return requests;
}

async function fileStatIfExists(path) {
  try {
    const info = await stat(path);
    return info.isFile() ? info : null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function graphdecoLocalFileRecord(absolutePath, stats, name = "") {
  const originalName = name || basename(absolutePath);
  return {
    absolutePath,
    name: originalName,
    mime: contentTypeForName(originalName),
    size: stats.size,
  };
}

async function findLatestGraphdecoPointCloud(directoryPath) {
  const pointCloudRoot = join(directoryPath, "point_cloud");
  let entries = [];
  try {
    entries = await readdir(pointCloudRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }

  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const plyPath = join(pointCloudRoot, entry.name, "point_cloud.ply");
    const stats = await fileStatIfExists(plyPath);
    if (!stats) continue;
    const iteration = Number(entry.name.match(/iteration_(\d+)/)?.[1] || -1);
    candidates.push({ absolutePath: plyPath, stats, iteration });
  }

  candidates.sort((left, right) => right.iteration - left.iteration || right.stats.mtimeMs - left.stats.mtimeMs);
  return candidates[0] || null;
}

async function collectGraphdecoDirectoryFiles(directoryPath) {
  const directPlyPath = join(directoryPath, "point_cloud.ply");
  const directPlyStats = await fileStatIfExists(directPlyPath);
  const latestNestedPly = directPlyStats ? null : await findLatestGraphdecoPointCloud(directoryPath);
  const logPath = join(directoryPath, "training_log.json");
  const logStats = await fileStatIfExists(logPath);
  return [
    directPlyStats ? graphdecoLocalFileRecord(directPlyPath, directPlyStats, "point_cloud.ply") : null,
    latestNestedPly ? graphdecoLocalFileRecord(latestNestedPly.absolutePath, latestNestedPly.stats, "point_cloud.ply") : null,
    logStats ? graphdecoLocalFileRecord(logPath, logStats, "training_log.json") : null,
  ].filter(Boolean);
}

async function collectGraphdecoLocalImportFiles(requests) {
  const files = [];
  for (const request of requests) {
    const absolutePath = assertGraphdecoLocalPathAllowed(request.path);
    const info = await stat(absolutePath);
    if (request.kind === "directory" && !info.isDirectory()) {
      throw new Error(`GraphDECO import path ${absolutePath} is not a directory.`);
    }
    if (info.isDirectory()) {
      files.push(...(await collectGraphdecoDirectoryFiles(absolutePath)));
    } else if (info.isFile()) {
      files.push(graphdecoLocalFileRecord(absolutePath, info, request.name));
    } else {
      throw new Error(`GraphDECO import path ${absolutePath} is not a file or directory.`);
    }
  }

  const seen = new Set();
  return files.filter((file) => {
    if (seen.has(file.absolutePath)) return false;
    seen.add(file.absolutePath);
    return true;
  });
}

function decodeUpload(file) {
  const raw = String(file.data || file.base64 || "");
  const base64 = raw.includes(",") ? raw.split(",").pop() : raw;
  if (!base64) throw new Error(`Upload ${file.name || "file"} has no data.`);
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length > maxUploadBytes) {
    throw new Error(`Upload ${file.name || "file"} exceeds the ${Math.round(maxUploadBytes / 1024 / 1024)}MB local limit.`);
  }
  return buffer;
}

async function storeUploadedFiles(project, body) {
  const files = Array.isArray(body.files) ? body.files : [];
  if (!files.length) throw new Error("No files were provided.");
  const runId = body.runId ? safeSegment(body.runId) : null;
  const targetRoot = runId
    ? join(artifactRoot, safeSegment(project.projectId), runId, "inputs")
    : join(artifactRoot, safeSegment(project.projectId), "_uploads");
  await mkdir(targetRoot, { recursive: true });

  const stored = [];
  for (const [index, file] of files.entries()) {
    const buffer = decodeUpload(file);
    const originalName = String(file.name || `upload-${index + 1}.bin`);
    const storedName = `${Date.now()}-${index + 1}-${safeSegment(originalName)}`;
    const path = join(targetRoot, storedName);
    await writeFile(path, buffer);
    stored.push({
      id: `${safeSegment(project.projectId)}-${Date.now()}-${index + 1}`,
      name: originalName,
      storedName,
      type: uploadType(originalName, file.type || ""),
      mime: file.type || "application/octet-stream",
      size: buffer.length,
      path,
      url: artifactUrlForPath(path),
      status: "ready",
      source: "upload",
      runId: body.runId || null,
      uploadedAt: new Date().toISOString(),
    });
  }

  project.uploads = [...stored, ...(Array.isArray(project.uploads) ? project.uploads : [])].slice(0, 40);
  if (body.runId) {
    const run = findRun(project, body.runId);
    if (run) {
      run.inputArtifacts = [...stored, ...(Array.isArray(run.inputArtifacts) ? run.inputArtifacts : [])].slice(0, 40);
      run.updatedAt = new Date().toISOString();
    }
  }
  project.updatedAt = new Date().toISOString();
  return stored;
}

function sameUploadedAsset(asset = {}, target = {}) {
  if (asset.id && target.id && asset.id === target.id) return true;
  if (asset.storedName && target.storedName && asset.storedName === target.storedName) return true;
  if (asset.path && target.path && resolve(asset.path) === resolve(target.path)) return true;
  return false;
}

async function removeFileInsideArtifactRoot(path) {
  if (!path) return false;
  const absolutePath = resolve(path);
  const relativePath = relative(artifactRoot, absolutePath);
  if (relativePath.startsWith("..") || relativePath === "" || resolve(artifactRoot, relativePath) !== absolutePath) return false;
  try {
    await unlink(absolutePath);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function removeUploadedAsset(project, uploadId) {
  const uploads = Array.isArray(project.uploads) ? project.uploads : [];
  const target = uploads.find((asset) => asset.id === uploadId || asset.storedName === uploadId);
  if (!target) return null;

  const deletedFile = await removeFileInsideArtifactRoot(target.path);
  project.uploads = uploads.filter((asset) => !sameUploadedAsset(asset, target));

  for (const run of Array.isArray(project.runs) ? project.runs : []) {
    const inputArtifacts = Array.isArray(run.inputArtifacts) ? run.inputArtifacts : [];
    const nextInputs = inputArtifacts.filter((asset) => !sameUploadedAsset(asset, target));
    if (nextInputs.length !== inputArtifacts.length) {
      run.inputArtifacts = nextInputs;
      run.updatedAt = new Date().toISOString();
    }
  }

  project.updatedAt = new Date().toISOString();
  return { upload: target, deletedFile };
}

async function storeGeneratedFiles(project, run, body) {
  const files = Array.isArray(body.files) ? body.files : [];
  const uploadIds = Array.isArray(body.uploadIds) ? body.uploadIds.map((id) => String(id)) : [];
  const requestedSource = String(body.source || "browser-generated");
  const graphdecoImport = requestedSource === "graphdeco-3dgs-import" || requestedSource === "graphdeco-3dgs";
  const localImportRequests = normalizeGraphdecoLocalImportRequests(body);
  if (localImportRequests.length && !graphdecoImport) {
    throw new Error("Local path import is only supported for GraphDECO 3DGS artifacts.");
  }
  if (!files.length && !uploadIds.length && !localImportRequests.length) throw new Error("No generated files were provided.");
  const source = graphdecoImport ? "graphdeco-3dgs" : safeSegment(requestedSource);
  const isLocalFallback = /browser-relief|browser-prompt|local-primitive/i.test(source);
  const uploads = Array.isArray(project.uploads) ? project.uploads : [];
  const selectedUploads = uploadIds.map((uploadId) => {
    const upload = uploads.find((asset) => asset.id === uploadId || asset.storedName === uploadId || asset.name === uploadId);
    if (!upload?.path) throw new Error(`Uploaded asset ${uploadId} is not available for import.`);
    const absolutePath = resolve(upload.path);
    const relativePath = relative(artifactRoot, absolutePath);
    if (relativePath.startsWith("..") || relativePath === "" || resolve(artifactRoot, relativePath) !== absolutePath) {
      throw new Error(`Uploaded asset ${upload.name || uploadId} is outside the artifact root.`);
    }
    return { upload, absolutePath };
  });
  const selectedLocalFiles = localImportRequests.length ? await collectGraphdecoLocalImportFiles(localImportRequests) : [];
  if (localImportRequests.length && !selectedLocalFiles.length) {
    throw new Error("No GraphDECO point_cloud.ply or training_log.json files were found at the provided local path.");
  }
  const candidateNames = [
    ...files.map((file, index) => String(file.name || `generated-${index + 1}.bin`)),
    ...selectedUploads.map(({ upload }, index) => String(upload.name || `imported-${index + 1}.bin`)),
    ...selectedLocalFiles.map((file, index) => String(file.name || `local-import-${index + 1}.bin`)),
  ];
  if (graphdecoImport && !candidateNames.some((name) => name.toLowerCase().endsWith(".ply"))) {
    throw new Error("GraphDECO import requires a point_cloud.ply or another .ply artifact.");
  }
  const targetRoot = join(artifactRoot, safeSegment(project.projectId), safeSegment(run.id), source);
  await mkdir(targetRoot, { recursive: true });

  const stored = [];

  const storeBuffer = async (file, index, buffer) => {
    const originalName = String(file.name || `generated-${index + 1}.bin`);
    const storedName = `${Date.now()}-${index + 1}-${safeSegment(originalName)}`;
    const path = join(targetRoot, storedName);
    await writeFile(path, buffer);
    const artifact = {
      id: `${safeSegment(run.id)}-${Date.now()}-${index + 1}`,
      name: originalName,
      storedName,
      type: isLocalFallback
        ? "local-fallback-mesh"
        : graphdecoImport
          ? graphdecoArtifactType(originalName, file.type || "")
          : uploadType(originalName, file.type || ""),
      mime: file.type || "application/octet-stream",
      size: buffer.length,
      path,
      url: artifactUrlForPath(path),
      status: isLocalFallback ? "review" : "ready",
      source,
      provenance: isLocalFallback
        ? "Local lightweight fallback for preview and workflow validation; not a real Hunyuan3D, Tripo, photo scan, or 3DGS output."
        : graphdecoImport
          ? "Imported GraphDECO gaussian-splatting output; training happened outside the local Apple Silicon Platform API process."
        : "",
      runId: run.id,
      generatedAt: new Date().toISOString(),
      importedAt: graphdecoImport ? new Date().toISOString() : undefined,
    };
    stored.push(artifact);
    return artifact;
  };

  for (const [index, file] of files.entries()) {
    const buffer = decodeUpload(file);
    await storeBuffer(file, index, buffer);
  }

  for (const [uploadIndex, { upload, absolutePath }] of selectedUploads.entries()) {
    const originalName = String(upload.name || `imported-${uploadIndex + 1}.bin`);
    const storedName = `${Date.now()}-${files.length + uploadIndex + 1}-${safeSegment(originalName)}`;
    const path = join(targetRoot, storedName);
    await copyFile(absolutePath, path);
    stored.push({
      id: `${safeSegment(run.id)}-${Date.now()}-${files.length + uploadIndex + 1}`,
      name: originalName,
      storedName,
      type: graphdecoImport ? graphdecoArtifactType(originalName, upload.mime || "") : uploadType(originalName, upload.mime || ""),
      mime: upload.mime || "application/octet-stream",
      size: upload.size || 0,
      path,
      url: artifactUrlForPath(path),
      status: "ready",
      source,
      provenance: graphdecoImport
        ? "Imported GraphDECO gaussian-splatting output; training happened outside the local Apple Silicon Platform API process."
        : upload.provenance || "",
      runId: run.id,
      generatedAt: new Date().toISOString(),
      importedAt: graphdecoImport ? new Date().toISOString() : undefined,
      importedFromUploadId: upload.id || upload.storedName || upload.name,
    });
  }

  const localBaseIndex = files.length + selectedUploads.length;
  for (const [localIndex, file] of selectedLocalFiles.entries()) {
    const originalName = String(file.name || `local-import-${localIndex + 1}.bin`);
    const storedName = `${Date.now()}-${localBaseIndex + localIndex + 1}-${safeSegment(originalName)}`;
    const path = join(targetRoot, storedName);
    await copyFile(file.absolutePath, path);
    stored.push({
      id: `${safeSegment(run.id)}-${Date.now()}-${localBaseIndex + localIndex + 1}`,
      name: originalName,
      storedName,
      type: graphdecoArtifactType(originalName, file.mime || ""),
      mime: file.mime || "application/octet-stream",
      size: file.size || 0,
      path,
      url: artifactUrlForPath(path),
      status: "ready",
      source,
      provenance: "Imported GraphDECO gaussian-splatting output from a server-side local path; training happened outside the local Apple Silicon Platform API process.",
      runId: run.id,
      generatedAt: new Date().toISOString(),
      importedAt: new Date().toISOString(),
      importedFromLocalPath: file.absolutePath,
    });
  }

  run.artifacts = [...stored, ...(Array.isArray(run.artifacts) ? run.artifacts : [])].slice(0, 80);
  if (graphdecoImport) {
    addRunEvent(
      run,
      "graphdeco.imported",
      "GraphDECO outputs imported",
      `${stored.map((artifact) => artifact.name).join(", ")} copied into the generated artifact contract.`,
    );
  }
  run.updatedAt = new Date().toISOString();
  project.updatedAt = new Date().toISOString();
  return stored;
}

function clamp(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Math.round(Number(value) || 0)));
}

function readinessLabel(score) {
  if (score >= 82) return "Ready";
  if (score >= 66) return "Review";
  if (score >= 52) return "Draft";
  return "Blocked";
}

function gateState(score, threshold) {
  if (score >= threshold) return "pass";
  if (score >= threshold - 10) return "review";
  return "blocked";
}

function timestampLabel() {
  return new Date().toLocaleString("zh-CN", { hour12: false });
}

function addRunEvent(run, type, title, detail) {
  run.eventLog = [
    {
      time: timestampLabel(),
      type,
      title,
      detail,
    },
    ...(Array.isArray(run.eventLog) ? run.eventLog : []),
  ].slice(0, 16);
}

function stripWorkerFailureDetail(detail = "") {
  return String(detail).replace(/\s*Worker [^.]+ failed and needs retry\./g, "").trim();
}

function syncRunFromWorkerJobs(run) {
  const jobs = Array.isArray(run.workerJobs) ? run.workerJobs : [];
  const stages = Array.isArray(run.stages) ? run.stages : [];
  const doneJobs = jobs.filter((job) => job.status === "done").length;
  const runningJob = jobs.find((job) => job.status === "running" || job.status === "review" || job.status === "failed");
  const failedJob = jobs.find((job) => job.status === "failed");
  const completion = jobs.length ? Math.round((doneJobs / jobs.length) * 100) : 0;
  const stageOffset = stages.length > jobs.length ? 1 : 0;
  const activeJobIndex = runningJob ? jobs.indexOf(runningJob) : -1;
  const activeStageIndex = activeJobIndex >= 0 ? Math.min(activeJobIndex + stageOffset, stages.length - 1) : -1;
  const doneStageLimit = completion >= 100 ? stages.length : Math.min(doneJobs + stageOffset, stages.length);

  run.stages = stages.map((stage, index) => {
    if (index < doneStageLimit) return { ...stage, status: "done", progress: 100 };
    if (index === activeStageIndex && runningJob) return { ...stage, status: runningJob.status, progress: runningJob.progress };
    return stage.status === "done" ? stage : { ...stage, status: "queued", progress: 0 };
  });

  run.artifacts = (Array.isArray(run.artifacts) ? run.artifacts : []).map((artifact, index) => {
    const localFallback = isLocalFallbackArtifact({ adapterId: artifact.source }, artifact);
      const explicitStatus = ["ready", "review", "blocked", "draft", "missing"].includes(artifact.status) ? artifact.status : null;
    return {
      ...artifact,
      status: localFallback ? "review" : explicitStatus || (index < doneJobs ? "ready" : completion >= 67 ? "draft" : "pending"),
      type: localFallback ? "local-fallback-mesh" : artifact.type,
      provenance: localFallback ? artifact.provenance || localFallbackProvenance({ adapterId: artifact.source }, artifact) : artifact.provenance || "",
    };
  });

  run.validationReport = (Array.isArray(run.validationReport) ? run.validationReport : []).map((item) => {
    const nextScore = clamp((Number(item.score) || 0) + (completion >= 100 ? 8 : doneJobs * 2), 0, 100);
    return {
      ...item,
      score: nextScore,
      result: readinessLabel(nextScore),
    };
  });

  if (completion >= 100) {
    run.readiness = clamp(Math.max(Number(run.readiness) || 0, 92), 0, 100);
  }

  const gateMetrics = run.validationReport.map((item) => Number(item.score) || Number(run.readiness) || 0);
  const workerCompleteBonus = jobs.length && jobs.every((job) => job.status === "done") ? 8 : 0;
  run.validationGates = (Array.isArray(run.validationGates) ? run.validationGates : []).map((gate, index) => {
    const threshold = Number(gate.threshold) || 0;
    const score = clamp((gateMetrics[index] ?? Number(run.readiness) ?? Number(gate.score) ?? 0) + workerCompleteBonus, 0, 100);
    return {
      ...gate,
      threshold,
      score,
      state: gateState(score, threshold),
      detail: stripWorkerFailureDetail(gate.detail),
    };
  });

  if (failedJob && run.validationGates.length) {
    const failedGateIndex = Math.min(Math.max(jobs.indexOf(failedJob), 0), run.validationGates.length - 1);
    const failedGate = run.validationGates[failedGateIndex];
    const baseDetail = stripWorkerFailureDetail(failedGate.detail);
    run.validationGates[failedGateIndex] = {
      ...failedGate,
      score: clamp(Math.min(failedGate.score, failedGate.threshold - 12), 0, 100),
      state: "blocked",
      detail: `${baseDetail} Worker ${failedJob.worker} failed and needs retry.`.trim(),
    };
  }

  run.exportReadiness = failedJob
    ? "blocked"
    : run.validationGates.every((gate) => gate.state === "pass")
    ? "ready"
    : run.validationGates.some((gate) => gate.state === "blocked")
      ? "blocked"
      : "review";
}

function advanceRunQueue(run) {
  const jobs = Array.isArray(run.workerJobs) ? run.workerJobs : [];
  const nextJob = jobs.find((job) => job.status === "running") || jobs.find((job) => job.status === "review") || jobs.find((job) => job.status === "queued");

  if (!nextJob) {
    addRunEvent(run, "run.idle", `${run.id} already complete`, "All worker jobs are done and artifacts are ready for review.");
    run.updatedAt = new Date().toISOString();
    return run;
  }

  if (nextJob.status === "queued") {
    nextJob.status = "running";
    nextJob.progress = 35;
    addRunEvent(run, "worker.started", `${nextJob.worker} started`, `${nextJob.endpoint} -> ${nextJob.output}`);
  } else if (nextJob.status === "running") {
    nextJob.progress = clamp((Number(nextJob.progress) || 0) + 36, 0, 100);
    if (nextJob.progress >= 100) {
      nextJob.status = "done";
      addRunEvent(run, "worker.completed", `${nextJob.worker} completed`, `${nextJob.output} is available for downstream jobs.`);
    } else {
      addRunEvent(run, "worker.progress", `${nextJob.worker} progressed`, `${nextJob.progress}% complete.`);
    }
  } else if (nextJob.status === "review") {
    nextJob.status = "done";
    nextJob.progress = 100;
    addRunEvent(run, "worker.reviewed", `${nextJob.worker} reviewed`, "Manual review gate accepted by platform API queue.");
  }

  syncRunFromWorkerJobs(run);
  if (jobs.every((job) => job.status === "done") && !(run.eventLog || []).some((event) => event.type === "run.completed")) {
    addRunEvent(run, "run.completed", `${run.id} completed`, "All worker jobs finished; validation report and artifacts are ready.");
  }
  run.updatedAt = new Date().toISOString();
  return run;
}

function failRunWorker(run) {
  const jobs = Array.isArray(run.workerJobs) ? run.workerJobs : [];
  const failedJob = jobs.find((job) => job.status === "running") || jobs.find((job) => job.status === "review") || jobs.find((job) => job.status === "queued");

  if (!failedJob) {
    addRunEvent(run, "worker.fail.skipped", `${run.id} has no active worker`, "All workers are already done or no retryable worker exists.");
    run.updatedAt = new Date().toISOString();
    return run;
  }

  failedJob.status = "failed";
  failedJob.progress = clamp(failedJob.progress || 35, 5, 99);
  failedJob.error = {
    code: "PLATFORM_WORKER_FAILURE",
    message: `${failedJob.worker} failed during platform API execution.`,
    retryable: true,
  };
  addRunEvent(run, "worker.failed", `${failedJob.worker} failed`, `${failedJob.error.message} Retry is available.`);
  syncRunFromWorkerJobs(run);
  run.updatedAt = new Date().toISOString();
  return run;
}

function retryRunWorker(run) {
  const failedJob = (Array.isArray(run.workerJobs) ? run.workerJobs : []).find((job) => job.status === "failed");

  if (!failedJob) {
    addRunEvent(run, "worker.retry.skipped", `${run.id} has no failed worker`, "Retry was requested but no failed worker exists.");
    run.updatedAt = new Date().toISOString();
    return run;
  }

  failedJob.status = "running";
  failedJob.progress = clamp(Math.min(failedJob.progress || 35, 65), 20, 80);
  failedJob.retryCount = (failedJob.retryCount || 0) + 1;
  failedJob.error = null;
  addRunEvent(run, "worker.retrying", `${failedJob.worker} retrying`, `Platform API retry #${failedJob.retryCount} started.`);
  syncRunFromWorkerJobs(run);
  run.updatedAt = new Date().toISOString();
  return run;
}

function findWorkerJob(run, worker) {
  return (Array.isArray(run.workerJobs) ? run.workerJobs : []).find((job) => job.worker === worker) || null;
}

function isLocalFallbackArtifact(adapterJob = {}, artifact = {}) {
  const name = String(artifact.name || "").toLowerCase();
  const type = String(artifact.type || "").toLowerCase();
  return (
    adapterJob.adapterId === "local-primitive" ||
    /browser-relief|browser-prompt|local-primitive/i.test(artifact.source || "") ||
    name === "local_prompt_model.obj" ||
    name === "image_relief_model.obj" ||
    name.includes("hunyuan_stub") ||
    type.includes("stub")
  );
}

function localFallbackProvenance(adapterJob = {}, artifact = {}) {
  const name = String(artifact.name || "").toLowerCase();
  const type = String(artifact.type || "").toLowerCase();
  if (name.includes("hunyuan_stub") || type.includes("stub")) {
    return "Protocol stub for adapter testing; not a real Hunyuan3D generation result.";
  }
  return "Local lightweight fallback for preview and workflow validation; not a real Hunyuan3D, Tripo, photo scan, or 3DGS output.";
}

function attachAdapterArtifacts(run, adapterJob) {
  const nextArtifacts = Array.isArray(run.artifacts) ? run.artifacts : [];
  for (const artifact of adapterJob.artifacts || []) {
    const index = nextArtifacts.findIndex((item) => item.name === artifact.name);
    const localFallback = isLocalFallbackArtifact(adapterJob, artifact);
    const nextArtifact = {
      name: artifact.name,
      status: localFallback ? "review" : adapterJob.status === "done" ? "ready" : "draft",
      type: localFallback ? "local-fallback-mesh" : artifact.type,
      path: artifact.path,
      url: artifact.url || artifactUrlForPath(artifact.path),
      source: adapterJob.adapterId,
      provenance: localFallback ? localFallbackProvenance(adapterJob, artifact) : "",
      texture: Boolean(artifact.texture),
      materialMode: artifact.materialMode || null,
      qualityProfile: artifact.qualityProfile || null,
      updatedAt: new Date().toISOString(),
    };
    if (index >= 0) nextArtifacts[index] = { ...nextArtifacts[index], ...nextArtifact };
    else nextArtifacts.push(nextArtifact);
  }
  run.artifacts = nextArtifacts;
}

function attachAdapterReport(run, adapterJob) {
  if (!adapterJob.report) return;
  const reportRows = (adapterJob.report.checks || []).map((check) => ({
    label: check.label,
    score: check.result === "pass" ? 100 : 64,
    result: check.result === "pass" ? "Ready" : "Review",
    detail: check.detail,
  }));
  run.validationReport = [
    {
      label: `${adapterJob.tool} score`,
      score: adapterJob.report.score,
      result: adapterJob.report.status === "ready" ? "Ready" : "Review",
    },
    ...reportRows,
  ];
  run.readiness = clamp(Math.max(Number(run.readiness) || 0, adapterJob.report.score), 0, 100);
}

async function executeWorkerAdapter(project, run, worker, options = {}) {
  let workerJob = findWorkerJob(run, worker);
  if (!workerJob && options.adapterId) {
    workerJob = {
      endpoint: `POST /api/projects/:projectId/runs/:runId/jobs/${safeSegment(worker)}/execute`,
      worker,
      resource: "backend adapter",
      output: "adapter artifact",
      contract: "Dynamic adapter execution requested from the toolchain console.",
      status: "queued",
      progress: 0,
    };
    run.workerJobs = [...(Array.isArray(run.workerJobs) ? run.workerJobs : []), workerJob];
  }
  if (!workerJob) {
    throw new Error(`Worker ${worker} does not exist on run ${run.id}.`);
  }

  workerJob.status = "running";
  workerJob.progress = Math.max(Number(workerJob.progress) || 0, 20);
  addRunEvent(run, "toolchain.adapter.started", `${worker} adapter started`, options.adapterId ? `${options.adapterId} was requested.` : "Backend adapter execution was requested.");

  const adapterJob = await runToolchainAdapter({
    projectId: project.projectId,
    runId: run.id,
    worker,
    adapterId: options.adapterId,
    method: run.method,
    expectedOutput: workerJob.output,
    run,
  });

  workerJob.status = adapterJob.status === "done" ? "done" : "review";
  workerJob.progress = adapterJob.progress;
  workerJob.adapterJob = adapterJob;
  workerJob.logs = adapterJob.logs;
  attachAdapterArtifacts(run, adapterJob);
  attachAdapterReport(run, adapterJob);
  addRunEvent(run, "toolchain.adapter.completed", `${worker} adapter ${adapterJob.status}`, `${adapterJob.tool}: ${adapterJob.mode}.`);
  syncRunFromWorkerJobs(run);
  run.updatedAt = new Date().toISOString();
  upsertRun(project, run);
  return { run, project: projectView(project), adapterJob };
}

async function serveStatic(request, response, url) {
  const requestPath = url.pathname === "/" ? "/index.html" : url.pathname;
  if (requestPath.startsWith("/data/")) {
    response.writeHead(403, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    response.end("Forbidden");
    return;
  }
  const safePath = normalize(decodeURIComponent(requestPath)).replace(/^(\.\.[/\\])+/, "");
  const filePath = resolve(join(rootDir, safePath));

  if (!filePath.startsWith(rootDir)) {
    response.writeHead(403, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    response.end("Forbidden");
    return;
  }

  try {
    const data = await readFile(filePath);
    response.writeHead(200, baseHeaders({ "Content-Type": contentTypes[extname(filePath)] || "application/octet-stream" }));
    response.end(data);
  } catch (error) {
    response.writeHead(404, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    response.end("Not found");
  }
}

async function serveArtifact(response, url) {
  const relativeArtifactPath = normalize(decodeURIComponent(url.pathname.slice("/artifacts/".length))).replace(/^(\.\.[/\\])+/, "");
  const filePath = resolve(join(artifactRoot, relativeArtifactPath));
  const relativePath = relative(artifactRoot, filePath);

  if (relativePath.startsWith("..") || relativePath === "" || resolve(artifactRoot, relativePath) !== filePath) {
    response.writeHead(403, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    response.end("Forbidden");
    return;
  }

  try {
    const data = await readFile(filePath);
    response.writeHead(200, baseHeaders({ "Content-Type": contentTypes[extname(filePath)] || "application/octet-stream" }));
    response.end(data);
  } catch (error) {
    response.writeHead(404, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    response.end("Not found");
  }
}

async function handleProjectRoute(request, response, parts) {
  const projectId = parts[2];
  if (!projectId) {
    sendError(response, 400, "Missing project id.");
    return;
  }

  const project = getProject(projectId);
  const tail = parts.slice(3);

  if (tail.length === 0 && request.method === "GET") {
    sendJson(response, 200, projectView(project));
    return;
  }

  if (tail.length === 0 && request.method === "PUT") {
    const body = await readJsonBody(request);
    project.config = body.config || body;
    project.updatedAt = new Date().toISOString();
    await persistStores();
    sendJson(response, 200, projectView(project));
    return;
  }

  if (tail[0] === "config" && request.method === "PUT") {
    const body = await readJsonBody(request);
    project.config = body.config || body;
    project.updatedAt = new Date().toISOString();
    await persistStores();
    sendJson(response, 200, projectView(project));
    return;
  }

  if ((tail[0] === "sync" || tail[0] === "import") && request.method === "POST") {
    const body = await readJsonBody(request);
    const nextProject = normalizeProjectSnapshot(body, projectId);
    stores.set(projectId, nextProject);
    await persistStores();
    sendJson(response, 200, projectView(nextProject));
    return;
  }

  if (tail[0] === "export" && request.method === "GET") {
    sendJson(response, 200, projectView(project));
    return;
  }

  if (tail[0] === "manifest" && request.method === "GET") {
    sendJson(response, 200, project.assetManifest || { score: 0, items: [] });
    return;
  }

  if (tail[0] === "uploads" && request.method === "GET") {
    sendJson(response, 200, { uploads: project.uploads || [] });
    return;
  }

  if (tail[0] === "uploads" && tail[1] && request.method === "DELETE") {
    const result = await removeUploadedAsset(project, tail[1]);
    if (!result) {
      sendError(response, 404, "Upload not found.");
      return;
    }
    await persistStores();
    sendJson(response, 200, { removedUpload: result.upload, deletedFile: result.deletedFile, project: projectView(project) });
    return;
  }

  if (tail[0] === "uploads" && request.method === "POST") {
    const body = await readJsonBody(request);
    const uploads = await storeUploadedFiles(project, body);
    await persistStores();
    sendJson(response, 200, { uploads, project: projectView(project) });
    return;
  }

  if (tail[0] === "runs") {
    await handleRunsRoute(request, response, project, tail.slice(1));
    return;
  }

  sendError(response, 404, "Project route not found.");
}

async function handleRunsRoute(request, response, project, tail) {
  if (tail.length === 0 && request.method === "POST") {
    const body = await readJsonBody(request);
    const run = body.run || body;
    if (!run || !run.id) {
      sendError(response, 400, "Run payload must include id.");
      return;
    }
    const savedRun = upsertRun(project, run);
    await persistStores();
    sendJson(response, 200, savedRun);
    return;
  }

  if (tail.length === 0 && request.method === "DELETE") {
    const removedRuns = removeAllRuns(project);
    await persistStores();
    sendJson(response, 200, { removedRuns, project: projectView(project) });
    return;
  }

  const runId = tail[0];
  let requestBody;
  const readBody = async () => {
    if (requestBody === undefined) requestBody = await readJsonBody(request);
    return requestBody;
  };
  let run = findRun(project, runId);
  if (!run && request.method === "POST" && ["advance", "fail", "retry", "jobs"].includes(tail[1])) {
    const body = await readBody();
    if (body.run && body.run.id) run = upsertRun(project, body.run);
  }
  if (!run) {
    sendError(response, 404, "Run not found.");
    return;
  }

  if (tail.length === 1 && request.method === "GET") {
    sendJson(response, 200, run);
    return;
  }

  if (tail.length === 1 && request.method === "DELETE") {
    const removedRun = removeRun(project, runId);
    await persistStores();
    sendJson(response, 200, { removedRun, project: projectView(project) });
    return;
  }

  if (tail[1] === "advance" && request.method === "POST") {
    const body = await readBody();
    const workingRun = body.run && body.run.id ? upsertRun(project, body.run) : run;
    const advancedRun = advanceRunQueue(workingRun);
    upsertRun(project, advancedRun);
    await persistStores();
    sendJson(response, 200, { run: advancedRun, project: projectView(project) });
    return;
  }

  if (tail[1] === "fail" && request.method === "POST") {
    const body = await readBody();
    const workingRun = body.run && body.run.id ? upsertRun(project, body.run) : run;
    const failedRun = failRunWorker(workingRun);
    upsertRun(project, failedRun);
    await persistStores();
    sendJson(response, 200, { run: failedRun, project: projectView(project) });
    return;
  }

  if (tail[1] === "retry" && request.method === "POST") {
    const body = await readBody();
    const workingRun = body.run && body.run.id ? upsertRun(project, body.run) : run;
    const retryRun = retryRunWorker(workingRun);
    upsertRun(project, retryRun);
    await persistStores();
    sendJson(response, 200, { run: retryRun, project: projectView(project) });
    return;
  }

  if (tail[1] === "jobs" && tail[3] === "execute" && request.method === "POST") {
    const body = await readBody();
    const workingRun = body.run && body.run.id ? upsertRun(project, body.run) : run;
    const result = await executeWorkerAdapter(project, workingRun, tail[2], { adapterId: body.adapterId });
    await persistStores();
    sendJson(response, 200, result);
    return;
  }

  if (tail[1] === "reports" && request.method === "GET") {
    sendJson(response, 200, { runId, validationReport: run.validationReport || [] });
    return;
  }

  if (tail[1] === "gates" && request.method === "GET") {
    sendJson(response, 200, { runId, validationGates: run.validationGates || [] });
    return;
  }

  if (tail[1] === "artifacts" && request.method === "GET") {
    sendJson(response, 200, { runId, artifacts: run.artifacts || [] });
    return;
  }

  if (tail[1] === "artifacts" && request.method === "POST") {
    const body = await readBody();
    const artifacts = await storeGeneratedFiles(project, run, body);
    upsertRun(project, run);
    await persistStores();
    sendJson(response, 200, { run, artifacts, project: projectView(project) });
    return;
  }

  sendError(response, 404, "Run route not found.");
}

async function handleApi(request, response, url) {
  if (request.method === "OPTIONS") {
    response.writeHead(204, baseHeaders());
    response.end();
    return;
  }

  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[1] === "health" && request.method === "GET") {
    sendJson(response, 200, { status: "ok", projects: stores.size, storeFile, updatedAt: new Date().toISOString() });
    return;
  }

  if (parts[1] === "toolchains" && request.method === "GET") {
    sendJson(response, 200, listToolchainAdapters());
    return;
  }

  if (parts[1] === "projects") {
    await handleProjectRoute(request, response, parts);
    return;
  }

  sendError(response, 404, "API route not found.");
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || "127.0.0.1"}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }
    if (url.pathname.startsWith("/artifacts/")) {
      await serveArtifact(response, url);
      return;
    }
    await serveStatic(request, response, url);
  } catch (error) {
    sendError(response, 500, error.message || "Platform API error.");
  }
});

await loadStores();

server.listen(port, "127.0.0.1", () => {
  console.log(`3D Construction platform API running at http://127.0.0.1:${port}/`);
});
