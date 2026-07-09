import http from "node:http";
import https from "node:https";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import os from "node:os";

export const artifactRoot = resolve(process.env.ARTIFACT_ROOT || "artifacts");

function nowIso() {
  return new Date().toISOString();
}

export function safeSegment(value = "unknown") {
  return String(value).replace(/[^a-z0-9_.-]+/gi, "-").replace(/^-+|-+$/g, "") || "unknown";
}

function localProfile() {
  const platform = os.platform();
  const arch = os.arch();
  const memoryGb = Math.round(os.totalmem() / 1024 / 1024 / 1024);
  const cpuCount = os.cpus()?.length || 0;
  const isAppleSilicon = platform === "darwin" && arch === "arm64";
  return {
    platform,
    arch,
    cpuCount,
    memoryGb,
    gpu: isAppleSilicon ? "Apple Silicon Metal GPU" : "unknown",
    cudaAvailable: false,
    recommendedMode: isAppleSilicon ? "lightweight-local + external GPU/API adapters" : "lightweight-local",
    limits: {
      maxLocalModel: "adapter dry-run unless an external API is configured",
      avoid: ["CUDA training", "large model weight download", "long-running local GPU jobs"],
    },
  };
}

function adapterStatus(adapter) {
  if (adapter.requiresCuda && adapter.endpointEnv && process.env[adapter.endpointEnv]) return "ready";
  if (adapter.requiresCuda && !localProfile().cudaAvailable) return "external-required";
  if (adapter.requiresApiKey && !process.env[adapter.apiKeyEnv]) return "not-configured";
  if (adapter.requiresEndpoint && !process.env[adapter.endpointEnv]) return "not-configured";
  if (Array.isArray(adapter.toolEnvs) && adapter.toolEnvs.length && !adapter.toolEnvs.some((envName) => process.env[envName])) return "not-configured";
  if (adapter.requiresApiKey || adapter.requiresEndpoint) return "ready";
  if (Array.isArray(adapter.toolEnvs) && adapter.toolEnvs.some((envName) => process.env[envName])) return "ready";
  return adapter.safeLocal ? "ready" : "dry-run";
}

function hunyuanApiMode(adapter) {
  const rawMode = String(process.env[adapter.modeEnv] || "platform-json").toLowerCase();
  if (rawMode === "official") return "official-sync";
  if (rawMode === "official-sync" || rawMode === "official-async" || rawMode === "platform-json") return rawMode;
  return "platform-json";
}

function integrationLevel(adapter) {
  if (adapter.id === "graphdeco-3dgs") {
    return process.env[adapter.endpointEnv] ? "external GraphDECO CUDA worker configured" : "external GPU required";
  }
  if (adapter.requiresCuda) return "external GPU required";
  if (adapter.id === "hunyuan3d") {
    if (!process.env[adapter.endpointEnv]) return "stub/protocol";
    const mode = hunyuanApiMode(adapter);
    if (mode === "official-sync") return "official Hunyuan3D /generate configured";
    if (mode === "official-async") return "official Hunyuan3D /send + /status configured";
    return "stub/protocol or external service configured";
  }
  if (adapter.id === "tripo") return "future integration";
  if (Array.isArray(adapter.toolEnvs)) return adapterStatus(adapter) === "ready" ? "ready locally via configured tools" : "future integration";
  if (adapter.safeLocal) return "ready locally";
  return "future integration";
}

const adapters = [
  {
    id: "hunyuan3d",
    label: "Tencent Hunyuan3D",
    method: "image3d",
    worker: "image-to-3d-worker",
    safeLocal: false,
    requiresEndpoint: true,
    endpointEnv: "HUNYUAN3D_API_URL",
    reason: "Hunyuan3D should run as an external or separately started service on this Mac to avoid downloading heavy weights into the platform process.",
    integrationLevel: "stub/protocol",
    generatePathEnv: "HUNYUAN3D_GENERATE_PATH",
    modeEnv: "HUNYUAN3D_API_MODE",
    sendPathEnv: "HUNYUAN3D_SEND_PATH",
    statusPathEnv: "HUNYUAN3D_STATUS_PATH",
    apiKeyEnv: "HUNYUAN3D_API_KEY",
    inputs: ["image", "prompt", "mask"],
    outputs: ["draft_mesh.obj", "textured_model.glb"],
  },
  {
    id: "local-primitive",
    label: "Local primitive OBJ generator",
    method: "image3d",
    worker: "image-to-3d-worker",
    safeLocal: true,
    reason: "Dependency-free fallback that turns a text brief into a simple procedural OBJ mesh. It is real local generation, but not a replacement for Hunyuan3D or Tripo-quality AI generation.",
    integrationLevel: "ready locally",
    inputs: ["prompt", "uploaded asset metadata"],
    outputs: ["local_prompt_model.obj", "local_generation_manifest.json"],
  },
  {
    id: "graphdeco-3dgs",
    label: "GraphDECO gaussian-splatting",
    method: "gaussian",
    worker: "gs-train-worker",
    safeLocal: false,
    requiresCuda: true,
    requiresEndpoint: true,
    endpointEnv: "GRAPHDECO_3DGS_API_URL",
    trainPathEnv: "GRAPHDECO_3DGS_TRAIN_PATH",
    apiKeyEnv: "GRAPHDECO_3DGS_API_KEY",
    repoUrl: "https://github.com/graphdeco-inria/gaussian-splatting",
    reason: "GraphDECO training uses PyTorch plus CUDA extensions; this Apple Silicon machine should dispatch it to an external NVIDIA/CUDA worker.",
    integrationLevel: "external GPU required",
    inputs: ["COLMAP dataset with images/ and sparse/0/*.bin", "posed_dataset/", "raw capture set under input/ for convert.py"],
    outputs: ["graphdeco_model/", "point_cloud/iteration_*/point_cloud.ply", "training_log.json"],
  },
  {
    id: "supersplat",
    label: "PlayCanvas SuperSplat",
    method: "gaussian",
    worker: "splat-package-worker",
    safeLocal: true,
    launchUrl: "https://superspl.at/editor",
    repoUrl: "https://github.com/playcanvas/supersplat",
    docsUrl: "https://developer.playcanvas.com/user-manual/gaussian-splatting/editing/supersplat/",
    reason: "SuperSplat can be bridged safely by preparing a viewer manifest and launch URL without running heavy local compute.",
    integrationLevel: "ready locally",
    inputs: ["point_cloud.ply", "compressed.ply", "scene.splat", "viewer_bundle/"],
    outputs: ["viewer_manifest.json"],
  },
  {
    id: "qa-light",
    label: "Lightweight asset QA",
    method: "optimize",
    worker: "asset-validator-worker",
    safeLocal: true,
    reason: "A dependency-free QA manifest is safe for a personal tool; heavier validators can be added behind this adapter later.",
    integrationLevel: "ready locally",
    inputs: ["glb", "obj", "ply", "splat"],
    outputs: ["validation_report.json"],
  },
  {
    id: "qa-tools",
    label: "Optional glTF/trimesh/meshoptimizer QA",
    method: "optimize",
    worker: "asset-qa-optimize-worker",
    safeLocal: false,
    toolEnvs: ["GLTF_VALIDATOR_CMD", "TRIMESH_PYTHON", "GLTF_TRANSFORM_CMD", "MESHOPTIMIZER_CMD"],
    reason: "Real QA tools can be enabled explicitly through command environment variables; the platform records the plan before any heavy validation integration is added.",
    integrationLevel: "future integration",
    inputs: ["glb", "gltf", "obj", "ply"],
    outputs: ["qa_toolchain_plan.json", "optimized_asset.glb"],
  },
  {
    id: "tripo",
    label: "Tripo external route",
    method: "image3d",
    worker: "image-to-3d-worker",
    safeLocal: false,
    requiresApiKey: true,
    apiKeyEnv: "TRIPO_API_KEY",
    reason: "Tripo-like services require an API key; keep this disabled until the user chooses to use an external paid/service route.",
    integrationLevel: "future integration",
    inputs: ["image", "prompt"],
    outputs: ["draft_mesh.glb"],
  },
];

function adapterView(adapter) {
  const view = {
    ...adapter,
    status: adapterStatus(adapter),
    integrationLevel: integrationLevel(adapter),
    endpointConfigured: adapter.endpointEnv ? Boolean(process.env[adapter.endpointEnv]) : undefined,
    apiKeyConfigured: adapter.apiKeyEnv ? Boolean(process.env[adapter.apiKeyEnv]) : undefined,
    configuredTools: Array.isArray(adapter.toolEnvs) ? adapter.toolEnvs.filter((envName) => Boolean(process.env[envName])) : undefined,
  };
  if (adapter.id === "hunyuan3d") {
    view.apiMode = hunyuanApiMode(adapter);
    view.generatePath = process.env[adapter.generatePathEnv] || "/generate";
    view.sendPath = process.env[adapter.sendPathEnv] || "/send";
    view.statusPath = process.env[adapter.statusPathEnv] || "/status";
    view.textureDefault = process.env.HUNYUAN3D_ENABLE_TEXTURE === "1";
    view.textureMode = view.textureDefault ? "all-runs" : "generation-mode";
    view.textureRuntime = "Hunyuan3D-Paint on NVIDIA/CUDA";
    view.textureCapabilityCheck = "service /health when available";
  }
  return view;
}

export function listToolchainAdapters() {
  return {
    profile: localProfile(),
    artifactRoot,
    adapters: adapters.map(adapterView),
  };
}

export function findAdapterByWorker(worker) {
  return adapters.find((adapter) => adapter.worker === worker) || null;
}

async function writeArtifact(projectId, runId, adapterId, name, payload) {
  const dir = join(artifactRoot, safeSegment(projectId), safeSegment(runId), safeSegment(adapterId));
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return path;
}

async function writeTextArtifact(projectId, runId, adapterId, name, text) {
  const dir = join(artifactRoot, safeSegment(projectId), safeSegment(runId), safeSegment(adapterId));
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(path, text, "utf8");
  return path;
}

async function writeBinaryArtifact(projectId, runId, adapterId, name, buffer) {
  const dir = join(artifactRoot, safeSegment(projectId), safeSegment(runId), safeSegment(adapterId));
  await mkdir(dir, { recursive: true });
  const path = join(dir, safeFileName(name));
  await writeFile(path, buffer);
  return path;
}

function baseJob({ adapter, projectId, runId, worker }) {
  return {
    id: `${safeSegment(runId)}-${adapter.id}-${Date.now()}`,
    adapterId: adapter.id,
    tool: adapter.label,
    worker,
    projectId,
    runId,
    startedAt: nowIso(),
    finishedAt: null,
    status: "running",
    progress: 15,
    mode: adapterStatus(adapter),
    logs: [`${adapter.label} adapter selected.`],
    artifacts: [],
  };
}

async function runSuperSplatAdapter(context, job) {
  const manifest = {
    viewer: "PlayCanvas SuperSplat",
    launchUrl: "https://superspl.at/editor",
    repoUrl: "https://github.com/playcanvas/supersplat",
    docsUrl: "https://developer.playcanvas.com/user-manual/gaussian-splatting/editing/supersplat/",
    acceptedInputs: ["point_cloud.ply", "compressed.ply", "scene.splat", "viewer_bundle/"],
    expectedInput: context.expectedOutput || "point_cloud.ply",
    note: "Open the live editor and import the trained GraphDECO PLY or exported splat artifact. Self-hosted URL injection can be added after the viewer bundle exists.",
    generatedAt: nowIso(),
  };
  const artifactPath = await writeArtifact(context.projectId, context.runId, "supersplat", "viewer_manifest.json", manifest);
  job.status = "done";
  job.progress = 100;
  job.finishedAt = nowIso();
  job.logs.push("Viewer manifest created without heavy local compute.");
  job.artifacts.push({
    name: "viewer_manifest.json",
    type: "viewer-manifest",
    path: artifactPath,
    url: manifest.launchUrl,
  });
  return job;
}

async function runQaAdapter(context, job) {
  const inputs = Array.isArray(context.run?.inputArtifacts) ? context.run.inputArtifacts : [];
  const outputs = Array.isArray(context.run?.artifacts) ? context.run.artifacts : [];
  const assets = [...inputs, ...outputs].filter((asset) => asset && asset.name);
  const acceptedExtensions = new Set(["glb", "gltf", "obj", "ply", "splat", "png", "jpg", "jpeg", "webp"]);
  const oversizedAssets = assets.filter((asset) => Number(asset.size || asset.bytes || 0) > 8 * 1024 * 1024);
  const unsupportedAssets = assets.filter((asset) => {
    const extension = String(asset.name).split(".").pop()?.toLowerCase() || "";
    return extension && !acceptedExtensions.has(extension);
  });
  const checks = [
    {
      id: "artifact-presence",
      label: "Artifact presence",
      result: assets.length ? "pass" : "review",
      detail: assets.length ? `${assets.length} asset(s) are available for local QA.` : "Upload or generate at least one asset before QA.",
    },
    {
      id: "format-extension",
      label: "Format extension",
      result: unsupportedAssets.length ? "review" : "pass",
      detail: unsupportedAssets.length
        ? `Review unsupported extension(s): ${unsupportedAssets.map((asset) => asset.name).join(", ")}.`
        : "Known lightweight formats only: GLB, OBJ, PLY, Splat, and common images.",
    },
    {
      id: "local-size-budget",
      label: "Local size budget",
      result: oversizedAssets.length ? "review" : "pass",
      detail: oversizedAssets.length
        ? `Large file(s) should be processed outside the main app: ${oversizedAssets.map((asset) => asset.name).join(", ")}.`
        : "All observed assets fit the lightweight local budget.",
    },
  ];
  const passCount = checks.filter((check) => check.result === "pass").length;
  const score = Math.round((passCount / checks.length) * 100);
  const report = {
    status: score >= 80 ? "ready" : "review",
    score,
    assets: assets.map(({ name, type, size, path, url, source }) => ({ name, type, size, path, url, source })),
    checks,
    generatedAt: nowIso(),
  };
  const artifactPath = await writeArtifact(context.projectId, context.runId, "qa-light", "validation_report.json", report);
  job.status = "done";
  job.progress = 100;
  job.finishedAt = nowIso();
  job.logs.push("Lightweight QA report created.");
  job.report = report;
  job.artifacts.push({
    name: "validation_report.json",
    type: "validation-report",
    path: artifactPath,
  });
  return job;
}

async function runQaToolsAdapter(context, job, adapter) {
  const inputs = Array.isArray(context.run?.inputArtifacts) ? context.run.inputArtifacts : [];
  const outputs = Array.isArray(context.run?.artifacts) ? context.run.artifacts : [];
  const assets = [...inputs, ...outputs].filter((asset) => asset && asset.name);
  const tools = (adapter.toolEnvs || []).map((envName) => ({
    env: envName,
    configured: Boolean(process.env[envName]),
    command: process.env[envName] || null,
  }));
  const configuredTools = tools.filter((tool) => tool.configured);
  const plan = {
    adapter: adapter.label,
    mode: configuredTools.length ? "configured-plan" : "not-configured",
    integrationLevel: integrationLevel(adapter),
    tools,
    plannedPipeline: [
      "glTF-Validator for GLB/glTF structure and external resource checks",
      "trimesh or Python geometry checks for watertightness, normals, bounds, and face health",
      "gltf-transform for texture/resource inspection and optional compression",
      "meshoptimizer for future mesh simplification and runtime optimization",
    ],
    assets: assets.map(({ name, type, size, path, url, source }) => ({ name, type, size, path, url, source })),
    nextSetup: "Set one or more tool command environment variables, then replace this plan-only adapter with command execution.",
    generatedAt: nowIso(),
  };
  const artifactPath = await writeArtifact(context.projectId, context.runId, "qa-tools", "qa_toolchain_plan.json", plan);
  job.status = configuredTools.length ? "done" : "review";
  job.progress = configuredTools.length ? 100 : 58;
  job.finishedAt = nowIso();
  job.logs.push(
    configuredTools.length
      ? `QA toolchain plan created with ${configuredTools.length} configured tool(s).`
      : "QA toolchain commands are not configured yet; plan file was created.",
  );
  job.artifacts.push({
    name: "qa_toolchain_plan.json",
    type: "qa-toolchain-plan",
    path: artifactPath,
  });
  return job;
}

function normalizeBrief(value = "") {
  return String(value || "").trim().slice(0, 700);
}

function shapeFromBrief(brief = "") {
  const text = brief.toLowerCase();
  if (/(sphere|ball|orb|圆球|球体|球)/.test(text)) return "sphere";
  if (/(cylinder|can|bottle|vase|cup|mug|teapot|壶|杯|瓶|罐)/.test(text)) return "vessel";
  if (/(cone|pyramid|塔|锥)/.test(text)) return "cone";
  if (/(cube|box|building|house|crate|方块|盒|建筑|房)/.test(text)) return "box";
  return "gem";
}

function boxGeometry({ size = [1, 1, 1], translate = [0, 0, 0] } = {}) {
  const [sx, sy, sz] = size.map((value) => value / 2);
  const [tx, ty, tz] = translate;
  const vertices = [
    [-sx, -sy, -sz],
    [sx, -sy, -sz],
    [sx, sy, -sz],
    [-sx, sy, -sz],
    [-sx, -sy, sz],
    [sx, -sy, sz],
    [sx, sy, sz],
    [-sx, sy, sz],
  ].map(([x, y, z]) => [x + tx, y + ty, z + tz]);
  const faces = [
    [0, 1, 2, 3],
    [4, 7, 6, 5],
    [0, 4, 5, 1],
    [1, 5, 6, 2],
    [2, 6, 7, 3],
    [3, 7, 4, 0],
  ];
  return { vertices, faces };
}

function cylinderGeometry({ radius = 0.55, height = 1.4, segments = 18, translate = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const vertices = [];
  const faces = [];
  const [tx, ty, tz] = translate;
  const [sx, sy, sz] = scale;
  for (let level = 0; level < 2; level += 1) {
    const y = (level ? height / 2 : -height / 2) * sy + ty;
    for (let index = 0; index < segments; index += 1) {
      const angle = (Math.PI * 2 * index) / segments;
      vertices.push([Math.cos(angle) * radius * sx + tx, y, Math.sin(angle) * radius * sz + tz]);
    }
  }
  const bottomCenter = vertices.length;
  vertices.push([tx, -height * sy / 2 + ty, tz]);
  const topCenter = vertices.length;
  vertices.push([tx, height * sy / 2 + ty, tz]);
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    faces.push([index, next, segments + next, segments + index]);
    faces.push([bottomCenter, next, index]);
    faces.push([topCenter, segments + index, segments + next]);
  }
  return { vertices, faces };
}

function coneGeometry({ radius = 0.7, height = 1.45, segments = 18, translate = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const vertices = [];
  const faces = [];
  const [tx, ty, tz] = translate;
  const [sx, sy, sz] = scale;
  for (let index = 0; index < segments; index += 1) {
    const angle = (Math.PI * 2 * index) / segments;
    vertices.push([Math.cos(angle) * radius * sx + tx, -height * sy / 2 + ty, Math.sin(angle) * radius * sz + tz]);
  }
  const tip = vertices.length;
  vertices.push([tx, height * sy / 2 + ty, tz]);
  const center = vertices.length;
  vertices.push([tx, -height * sy / 2 + ty, tz]);
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    faces.push([index, next, tip]);
    faces.push([center, next, index]);
  }
  return { vertices, faces };
}

function sphereGeometry({ radius = 0.82, rings = 8, segments = 18, translate = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const vertices = [];
  const faces = [];
  const [tx, ty, tz] = translate;
  const [sx, sy, sz] = scale;
  for (let ring = 0; ring <= rings; ring += 1) {
    const phi = (Math.PI * ring) / rings;
    for (let index = 0; index < segments; index += 1) {
      const theta = (Math.PI * 2 * index) / segments;
      vertices.push([
        Math.sin(phi) * Math.cos(theta) * radius * sx + tx,
        Math.cos(phi) * radius * sy + ty,
        Math.sin(phi) * Math.sin(theta) * radius * sz + tz,
      ]);
    }
  }
  for (let ring = 0; ring < rings; ring += 1) {
    for (let index = 0; index < segments; index += 1) {
      const next = (index + 1) % segments;
      faces.push([
        ring * segments + index,
        ring * segments + next,
        (ring + 1) * segments + next,
        (ring + 1) * segments + index,
      ]);
    }
  }
  return { vertices, faces };
}

function mergeGeometries(parts) {
  const vertices = [];
  const faces = [];
  for (const part of parts) {
    const offset = vertices.length;
    vertices.push(...part.vertices);
    faces.push(...part.faces.map((face) => face.map((index) => index + offset)));
  }
  return { vertices, faces };
}

function geometryForShape(shape) {
  if (shape === "sphere") return sphereGeometry({ scale: [1, 0.92, 1] });
  if (shape === "cone") return coneGeometry({ radius: 0.72, height: 1.55, segments: 24 });
  if (shape === "box") {
    return mergeGeometries([
      boxGeometry({ size: [1.45, 1.1, 1.15] }),
      boxGeometry({ size: [0.92, 0.24, 0.74], translate: [0, 0.68, 0] }),
    ]);
  }
  if (shape === "vessel") {
    return mergeGeometries([
      cylinderGeometry({ radius: 0.62, height: 1.18, segments: 28, scale: [1, 1, 0.86] }),
      cylinderGeometry({ radius: 0.36, height: 0.22, segments: 24, translate: [0, 0.7, 0], scale: [1, 1, 0.86] }),
      boxGeometry({ size: [0.72, 0.18, 0.22], translate: [0.78, 0.2, 0] }),
      boxGeometry({ size: [0.18, 0.82, 0.22], translate: [-0.76, 0, 0] }),
    ]);
  }
  return mergeGeometries([
    coneGeometry({ radius: 0.72, height: 0.82, segments: 6, translate: [0, 0.42, 0] }),
    coneGeometry({ radius: 0.72, height: 0.82, segments: 6, translate: [0, -0.42, 0], scale: [1, -1, 1] }),
  ]);
}

function meshStats(geometry) {
  return {
    vertices: geometry.vertices.length,
    faces: geometry.faces.length,
    trianglesApprox: geometry.faces.reduce((sum, face) => sum + Math.max(1, face.length - 2), 0),
  };
}

function geometryToObj(geometry, metadata) {
  return [
    "# Generated by 3D Construction Platform local primitive adapter",
    `# shape ${metadata.shape}`,
    `# prompt ${metadata.brief || "not provided"}`,
    "o local_prompt_model",
    ...geometry.vertices.map(([x, y, z]) => `v ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`),
    ...geometry.faces.map((face) => `f ${face.map((index) => index + 1).join(" ")}`),
    "",
  ].join("\n");
}

function artifactExtension(name = "") {
  return String(name).split(".").pop()?.toLowerCase() || "";
}

function safeFileName(name = "artifact.bin") {
  const base = basename(String(name || "artifact.bin")).replace(/[/\\]/g, "");
  return safeSegment(base) || "artifact.bin";
}

function isVisualArtifact(asset = {}) {
  const extension = artifactExtension(asset.name);
  const type = String(asset.type || asset.mime || "").toLowerCase();
  return type.includes("image") || ["png", "jpg", "jpeg", "webp"].includes(extension);
}

async function assetToBase64(asset = {}) {
  if (asset.path) return (await readFile(asset.path)).toString("base64");
  if (asset.data) return String(asset.data);
  if (asset.base64) return String(asset.base64);
  return "";
}

function parseContentDispositionFileName(header = "") {
  const encoded = String(header).match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) return decodeURIComponent(encoded.replace(/["']/g, ""));
  const plain = String(header).match(/filename="?([^";]+)"?/i)?.[1];
  return plain ? plain.replace(/["']/g, "") : "";
}

function responseExtension(contentType = "", fallback = "glb") {
  const type = String(contentType).toLowerCase();
  if (type.includes("model/gltf-binary") || type.includes("glb")) return "glb";
  if (type.includes("obj") || type.includes("text/plain")) return "obj";
  if (type.includes("ply")) return "ply";
  return fallback;
}

function responseHeader(headers = {}, name = "") {
  if (headers && typeof headers.get === "function") return headers.get(name) || "";
  const value = headers[String(name).toLowerCase()];
  if (Array.isArray(value)) return value.join(", ");
  return value ? String(value) : "";
}

const hunyuanQualityProfiles = {
  draft: { num_inference_steps: 5, octree_resolution: 128, guidance_scale: 5.0 },
  balanced: { num_inference_steps: 25, octree_resolution: 256, guidance_scale: 5.0, num_chunks: 12000 },
  detail: { num_inference_steps: 50, octree_resolution: 380, guidance_scale: 5.0, num_chunks: 20000 },
  texture: { num_inference_steps: 50, octree_resolution: 380, guidance_scale: 5.0, num_chunks: 20000, face_count: 40000 },
};

function hunyuanProfileName(value, fallback = "detail") {
  const normalized = String(value || "").toLowerCase();
  if (hunyuanQualityProfiles[normalized]) return normalized;
  return hunyuanQualityProfiles[fallback] ? fallback : "detail";
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positiveInteger(value) {
  const number = finiteNumber(value);
  return number && number > 0 ? Math.round(number) : null;
}

function positiveNumber(value) {
  const number = finiteNumber(value);
  return number && number > 0 ? number : null;
}

function firstPositiveInteger(...values) {
  for (const value of values) {
    const number = positiveInteger(value);
    if (number !== null) return number;
  }
  return null;
}

function firstPositiveNumber(...values) {
  for (const value of values) {
    const number = positiveNumber(value);
    if (number !== null) return number;
  }
  return null;
}

function hunyuanGenerationConfig(context, generation = {}) {
  const runConfig = context.run?.config || {};
  const backendConfig = context.run?.backendPayload?.hunyuan || context.run?.backendPayload?.dispatch?.hunyuan || {};
  const defaultMode = hunyuanProfileName(process.env.HUNYUAN3D_DEFAULT_QUALITY, "detail");
  const forcedMode = process.env.HUNYUAN3D_FORCE_QUALITY ? hunyuanProfileName(process.env.HUNYUAN3D_FORCE_QUALITY, defaultMode) : "";
  const textureRequested = process.env.HUNYUAN3D_ENABLE_TEXTURE === "1" || generation.mode === "texture" || runConfig.generationMode === "texture";
  const requestedMode = textureRequested ? "texture" : hunyuanProfileName(generation.mode || runConfig.generationMode, defaultMode);
  // Texture is a capability choice, not merely a geometry quality preset. A
  // forced "detail" profile must not silently strip the texture face budget.
  const profileName = requestedMode === "texture" ? "texture" : forcedMode || requestedMode;
  const profile = hunyuanQualityProfiles[profileName];
  return {
    profileName,
    qualitySource: textureRequested
      ? process.env.HUNYUAN3D_ENABLE_TEXTURE === "1"
        ? "env:HUNYUAN3D_ENABLE_TEXTURE"
        : "run"
      : forcedMode
        ? "env:HUNYUAN3D_FORCE_QUALITY"
        : requestedMode === defaultMode && !generation.mode && !runConfig.generationMode
          ? "default"
          : "run",
    params: {
      seed: firstPositiveInteger(generation.seed, backendConfig.seed, process.env.HUNYUAN3D_SEED, 1234),
      num_inference_steps: firstPositiveInteger(
        generation.num_inference_steps,
        generation.numInferenceSteps,
        backendConfig.num_inference_steps,
        backendConfig.numInferenceSteps,
        process.env.HUNYUAN3D_NUM_INFERENCE_STEPS,
        profile.num_inference_steps,
      ),
      octree_resolution: firstPositiveInteger(
        generation.octree_resolution,
        generation.octreeResolution,
        backendConfig.octree_resolution,
        backendConfig.octreeResolution,
        process.env.HUNYUAN3D_OCTREE_RESOLUTION,
        profile.octree_resolution,
      ),
      guidance_scale: firstPositiveNumber(
        generation.guidance_scale,
        generation.guidanceScale,
        backendConfig.guidance_scale,
        backendConfig.guidanceScale,
        process.env.HUNYUAN3D_GUIDANCE_SCALE,
        profile.guidance_scale,
      ),
      num_chunks: firstPositiveInteger(
        generation.num_chunks,
        generation.numChunks,
        backendConfig.num_chunks,
        backendConfig.numChunks,
        process.env.HUNYUAN3D_NUM_CHUNKS,
        profile.num_chunks,
      ),
      face_count: firstPositiveInteger(
        generation.face_count,
        generation.faceCount,
        backendConfig.face_count,
        backendConfig.faceCount,
        process.env.HUNYUAN3D_FACE_COUNT,
        profile.face_count,
      ),
    },
  };
}

function compactObject(value = {}) {
  return Object.fromEntries(Object.entries(value).filter(([, entryValue]) => entryValue !== null && entryValue !== undefined && entryValue !== ""));
}

function hunyuanGenerationEvidence(context = {}) {
  const generation = context.run?.generation || context.run?.backendPayload?.dispatch?.generation || {};
  return compactObject({
    mode: generation.mode || context.run?.config?.generationMode || null,
    brief: generation.brief || context.run?.config?.generationBrief || null,
    sourceType: generation.sourceType || context.run?.backendPayload?.sourceType || null,
    targetOutput: generation.targetOutput || context.run?.backendPayload?.targetOutput || null,
  });
}

function hunyuanInputEvidence(context = {}) {
  const inputs = Array.isArray(context.run?.inputArtifacts) ? context.run.inputArtifacts : [];
  return inputs.slice(0, 24).map((asset) =>
    compactObject({
      id: asset.id,
      name: asset.name,
      type: asset.type,
      mime: asset.mime,
      size: asset.size || asset.bytes,
      status: asset.status,
      source: asset.source,
      hasPath: Boolean(asset.path),
      hasUrl: Boolean(asset.url),
    }),
  );
}

function hunyuanRequestSummary(requestBody = {}) {
  const summary = {
    inputName: requestBody.inputName,
    input: requestBody.image ? "image" : requestBody.text ? "text" : requestBody.mesh ? "mesh" : "unknown",
    type: requestBody.type,
    texture: Boolean(requestBody.texture),
    seed: requestBody.seed,
    num_inference_steps: requestBody.num_inference_steps,
    octree_resolution: requestBody.octree_resolution,
    guidance_scale: requestBody.guidance_scale,
    num_chunks: requestBody.num_chunks,
    face_count: requestBody.face_count,
    imageBytesApprox: requestBody.image ? Math.round((String(requestBody.image).length * 3) / 4) : undefined,
    textLength: requestBody.text ? String(requestBody.text).length : undefined,
  };
  return compactObject(summary);
}

function buildHunyuanEvidence(context, requestBody = {}, extra = {}) {
  return {
    provider: "hunyuan3d-official-api",
    projectId: context.projectId,
    runId: context.runId,
    mode: extra.mode || null,
    endpoint: extra.endpoint || null,
    qualityProfile: extra.qualityProfile || null,
    qualitySource: extra.qualitySource || null,
    generation: hunyuanGenerationEvidence(context),
    request: hunyuanRequestSummary(requestBody),
    inputArtifacts: hunyuanInputEvidence(context),
    output: extra.output || null,
    error: extra.error || null,
    nextDiagnosis: extra.error
      ? "Check that the selected image file still exists, inspect the removed-background input, and retry with detail quality before changing models."
      : "If geometry is still flat or block-like, compare this request's seed and quality parameters against the saved input/mask evidence.",
    generatedAt: nowIso(),
  };
}

async function buildOfficialHunyuanRequest(context) {
  const generation = context.run?.generation || context.run?.backendPayload?.dispatch?.generation || {};
  const inputs = Array.isArray(context.run?.inputArtifacts) ? context.run.inputArtifacts : [];
  const visual = inputs.find(isVisualArtifact);
  const outputType = String(process.env.HUNYUAN3D_OUTPUT_TYPE || "glb").replace(/^\./, "").toLowerCase();
  const { profileName, qualitySource, params } = hunyuanGenerationConfig(context, generation);
  const textureRequested =
    process.env.HUNYUAN3D_ENABLE_TEXTURE === "1" ||
    generation.mode === "texture" ||
    context.run?.config?.generationMode === "texture";
  const requestBody = {
    type: outputType,
    texture: textureRequested,
    ...compactObject(params),
  };

  if (textureRequested && !visual) {
    throw new Error("Hunyuan3D texture generation requires a readable image input; the bundled official server does not enable text-to-image.");
  }

  if (visual) {
    const image = await assetToBase64(visual);
    if (!image) throw new Error(`Hunyuan3D image input ${visual.name || "asset"} is not readable by the backend.`);
    requestBody.image = image;
    requestBody.inputName = visual.name || "image";
  } else if (generation.brief) {
    requestBody.text = generation.brief;
  } else {
    throw new Error("Hunyuan3D official mode needs a readable image input or text prompt.");
  }

  return { requestBody, qualityProfile: profileName, qualitySource };
}

function officialArtifactName(response, outputType = "glb") {
  const dispositionName = parseContentDispositionFileName(responseHeader(response.headers, "content-disposition"));
  if (dispositionName) return safeFileName(dispositionName);
  const extension = responseExtension(responseHeader(response.headers, "content-type"), outputType);
  return safeFileName(`hunyuan3d_result.${extension}`);
}

function hunyuanHeaders(adapter) {
  const headers = { "Content-Type": "application/json" };
  const apiKey = adapter.apiKeyEnv ? process.env[adapter.apiKeyEnv] : "";
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers["X-API-Key"] = apiKey;
  }
  return headers;
}

function hunyuanTimeoutMs(mode) {
  const fallback = mode === "platform-json" ? 45_000 : 1_800_000;
  return Number(process.env.HUNYUAN3D_TIMEOUT_MS || fallback);
}

async function assertHunyuanTextureCapability(endpoint, adapter) {
  const capabilityPath = process.env.HUNYUAN3D_CAPABILITIES_PATH || "/health";
  const capabilityUrl = new URL(capabilityPath, endpoint.endsWith("/") ? endpoint : `${endpoint}/`);
  let payload = null;
  try {
    const response = await fetch(capabilityUrl, {
      headers: hunyuanHeaders(adapter),
      signal: AbortSignal.timeout(Math.min(5_000, hunyuanTimeoutMs("official-sync"))),
    });
    if (!response.ok) return;
    payload = await response.json().catch(() => null);
  } catch (error) {
    return;
  }
  if (payload?.capabilities?.texture === false) {
    throw new Error(
      "The configured Hunyuan3D service is shape-only. Start it on an NVIDIA/CUDA host with --enable_tex before requesting texture generation.",
    );
  }
}

async function postJsonBuffer(url, headers, body, timeoutMs) {
  const payload = JSON.stringify(body);
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolveResponse, rejectResponse) => {
    const request = client.request(
      url,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": Buffer.byteLength(payload),
        },
        timeout: timeoutMs,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          resolveResponse({
            ok: response.statusCode >= 200 && response.statusCode < 300,
            status: response.statusCode || 0,
            headers: response.headers,
            buffer: Buffer.concat(chunks),
          });
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error(`Hunyuan3D official service timed out after ${timeoutMs}ms.`)));
    request.on("error", rejectResponse);
    request.write(payload);
    request.end();
  });
}

function hunyuanPollIntervalMs() {
  return Number(process.env.HUNYUAN3D_POLL_INTERVAL_MS || 1500);
}

function redactHunyuanRequestBody(body, key = "") {
  if (!body || typeof body !== "object") {
    if (/^(data|base64|image|mesh)$/i.test(key) && typeof body === "string") return `[base64 ${key} ${body.length} chars]`;
    return body;
  }
  if (Array.isArray(body)) return body.map((item) => redactHunyuanRequestBody(item));
  return Object.fromEntries(
    Object.entries(body).map(([entryKey, value]) => {
      if (/^(data|base64|image|mesh)$/i.test(entryKey) && typeof value === "string") {
        return [entryKey, `[base64 ${entryKey} ${value.length} chars]`];
      }
      return [entryKey, redactHunyuanRequestBody(value, entryKey)];
    }),
  );
}

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function saveOfficialHunyuanArtifact(context, job, { artifactName, buffer, endpoint, mode, requestBody, qualityProfile, qualitySource }) {
  const safeName = safeFileName(artifactName);
  const modelPath = await writeBinaryArtifact(context.projectId, context.runId, "hunyuan3d", safeName, buffer);
  const artifactType = safeName.endsWith(".glb")
    ? "mesh-glb"
    : safeName.endsWith(".obj")
      ? "mesh-obj"
      : safeName.endsWith(".ply")
        ? "point-cloud"
        : "hunyuan-artifact";
  const manifest = {
    provider: "hunyuan3d-official-api",
    mode,
    endpoint,
    artifactName: safeName,
    artifactBytes: buffer.length,
    input: requestBody.image ? "image" : requestBody.text ? "text" : requestBody.mesh ? "mesh" : "unknown",
    texture: Boolean(requestBody.texture),
    type: requestBody.type || extname(safeName).replace(/^\./, "") || "glb",
    diagnostics: buildHunyuanEvidence(context, requestBody, {
      mode,
      endpoint,
      qualityProfile,
      qualitySource,
      output: { artifactName: safeName, artifactBytes: buffer.length },
    }),
    generatedAt: nowIso(),
  };
  const manifestPath = await writeArtifact(context.projectId, context.runId, "hunyuan3d", "hunyuan_response.json", manifest);
  job.status = "done";
  job.progress = 100;
  job.finishedAt = nowIso();
  job.logs.push(`Hunyuan3D official API returned ${safeName} from ${endpoint}.`);
  job.artifacts.push({
    name: "hunyuan_response.json",
    type: "hunyuan-response",
    path: manifestPath,
  });
  job.artifacts.push({
    name: safeName,
    type: artifactType,
    path: modelPath,
    size: buffer.length,
    texture: Boolean(requestBody.texture),
    materialMode: requestBody.texture ? "hunyuan3d-paint" : "geometry-only",
    qualityProfile,
    generatedAt: nowIso(),
  });
  return job;
}

async function runOfficialSyncHunyuan(context, job, adapter, url, requestBody, qualityProfile, qualitySource) {
  const response = await postJsonBuffer(url, hunyuanHeaders(adapter), requestBody, hunyuanTimeoutMs("official-sync"));
  const contentType = responseHeader(response.headers, "content-type");
  if (response.ok && !contentType.includes("application/json")) {
    return saveOfficialHunyuanArtifact(context, job, {
      artifactName: officialArtifactName(response, requestBody.type || "glb"),
      buffer: response.buffer,
      endpoint: url.href,
      mode: "official-sync",
      requestBody,
      qualityProfile,
      qualitySource,
    });
  }

  const payload = JSON.parse(response.buffer.toString("utf8") || "{}");
  if (!response.ok || payload.error_code || payload.error || payload.text) {
    throw new Error(payload.error || payload.text || `Hunyuan3D official service returned ${response.status}.`);
  }
  if (payload.model_base64) {
    const artifactName = payload.name || `hunyuan3d_result.${requestBody.type || "glb"}`;
    return saveOfficialHunyuanArtifact(context, job, {
      artifactName,
      buffer: Buffer.from(payload.model_base64, "base64"),
      endpoint: url.href,
      mode: "official-sync",
      requestBody,
      qualityProfile,
      qualitySource,
    });
  }

  throw new Error("Hunyuan3D official service returned JSON without a model file.");
}

function statusUrlFor(endpoint, statusPath, uid) {
  const base = endpoint.endsWith("/") ? endpoint : `${endpoint}/`;
  const cleanPath = String(statusPath || "/status").replace(/\/+$/, "");
  return new URL(`${cleanPath}/${encodeURIComponent(uid)}`.replace(/^\/?/, "/"), base);
}

function isOfficialAsyncComplete(payload = {}) {
  if (!payload.model_base64) return false;
  return !payload.status || payload.status === "completed" || payload.status === "done";
}

async function runOfficialAsyncHunyuan(context, job, adapter, endpoint, requestBody, qualityProfile, qualitySource) {
  const sendPath = process.env[adapter.sendPathEnv] || "/send";
  const sendUrl = new URL(sendPath, endpoint.endsWith("/") ? endpoint : `${endpoint}/`);
  const sendResponse = await fetch(sendUrl, {
    method: "POST",
    headers: hunyuanHeaders(adapter),
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(hunyuanTimeoutMs("official-async")),
  });
  const sendPayload = await sendResponse.json().catch(() => ({}));
  if (!sendResponse.ok || !sendPayload.uid) {
    throw new Error(sendPayload.error || sendPayload.text || `Hunyuan3D async send returned ${sendResponse.status}.`);
  }

  const deadline = Date.now() + hunyuanTimeoutMs("official-async");
  const statusPath = process.env[adapter.statusPathEnv] || "/status";
  while (Date.now() < deadline) {
    const statusUrl = statusUrlFor(endpoint, statusPath, sendPayload.uid);
    const statusResponse = await fetch(statusUrl, {
      headers: hunyuanHeaders(adapter),
      signal: AbortSignal.timeout(Math.min(30_000, hunyuanTimeoutMs("official-async"))),
    });
    const statusPayload = await statusResponse.json().catch(() => ({}));
    if (!statusResponse.ok || statusPayload.error_code || statusPayload.error) {
      throw new Error(statusPayload.error || statusPayload.text || `Hunyuan3D async status returned ${statusResponse.status}.`);
    }
    if (isOfficialAsyncComplete(statusPayload)) {
      return saveOfficialHunyuanArtifact(context, job, {
        artifactName: safeFileName(statusPayload.name || `hunyuan3d_result.${requestBody.type || "glb"}`),
        buffer: Buffer.from(statusPayload.model_base64, "base64"),
        endpoint: statusUrl.href,
        mode: "official-async",
        requestBody,
        qualityProfile,
        qualitySource,
      });
    }
    if (statusPayload.status && statusPayload.status !== "processing") {
      throw new Error(statusPayload.text || `Hunyuan3D async status was ${statusPayload.status}.`);
    }
    await wait(hunyuanPollIntervalMs());
  }

  throw new Error("Timed out waiting for Hunyuan3D async result.");
}

function graphdecoHeaders(adapter) {
  const headers = { "Content-Type": "application/json" };
  const apiKey = adapter.apiKeyEnv ? process.env[adapter.apiKeyEnv] : "";
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers["X-API-Key"] = apiKey;
  }
  return headers;
}

function graphdecoTimeoutMs() {
  return Number(process.env.GRAPHDECO_3DGS_TIMEOUT_MS || 900_000);
}

function graphdecoTrainUrl(adapter) {
  const endpoint = process.env[adapter.endpointEnv];
  if (!endpoint) return null;
  const trainPath = process.env[adapter.trainPathEnv] || "/train";
  return new URL(trainPath, endpoint.endsWith("/") ? endpoint : `${endpoint}/`);
}

function graphdecoInputArtifact(asset = {}) {
  return {
    id: asset.id,
    name: asset.name,
    type: asset.type,
    size: asset.size || asset.bytes,
    status: asset.status,
    source: asset.source,
    url: asset.url,
  };
}

function buildGraphdecoRequest(context) {
  const generation = context.run?.generation || {};
  const inputArtifacts = Array.isArray(context.run?.inputArtifacts) ? context.run.inputArtifacts.map(graphdecoInputArtifact) : [];
  return {
    projectId: context.projectId,
    runId: context.runId,
    method: "gaussian",
    source: {
      inputArtifacts,
      datasetUrl: context.run?.backendPayload?.graphdeco?.datasetUrl || context.run?.datasetUrl || "",
    },
    generation: {
      sourceType: generation.sourceType || "capture-set",
      targetOutput: generation.targetOutput || "splat",
      brief: generation.brief || "",
    },
    graphdeco: {
      repo: "https://github.com/graphdeco-inria/gaussian-splatting",
      datasetShape: "images/ plus sparse/0/cameras.bin, images.bin, points3D.bin",
      convertCommand: "python convert.py -s <dataset> [--resize]",
      trainCommand: "python train.py -s <dataset> -m <model_path>",
      output: "graphdeco_model/point_cloud/iteration_*/point_cloud.ply",
      localPolicy: "External CUDA worker only; do not run GraphDECO training inside the local Apple Silicon Platform API process.",
    },
  };
}

function graphdecoArtifactType(artifact = {}) {
  const name = String(artifact.name || "").toLowerCase();
  const type = String(artifact.type || "").toLowerCase();
  if (type) return artifact.type;
  if (name.endsWith(".ply")) return "point-cloud";
  if (name.endsWith(".json") && name.includes("log")) return "training-log";
  if (name.endsWith(".json")) return "training-manifest";
  if (name.endsWith(".zip")) return "model-archive";
  return "graphdeco-artifact";
}

function graphdecoShouldDownloadArtifact(artifact = {}) {
  return artifact.download === true || artifact.download === "true" || process.env.GRAPHDECO_3DGS_DOWNLOAD_ARTIFACTS === "true";
}

function graphdecoMaxDownloadBytes() {
  return Number(process.env.GRAPHDECO_3DGS_MAX_DOWNLOAD_BYTES || 256 * 1024 * 1024);
}

async function downloadGraphdecoArtifact(artifact = {}, trainUrl) {
  if (!artifact.url || !trainUrl) return null;
  const artifactUrl = new URL(artifact.url, trainUrl);
  if (artifactUrl.origin !== trainUrl.origin) {
    throw new Error(`Refusing to download GraphDECO artifact from non-worker origin: ${artifactUrl.origin}`);
  }
  const response = await fetch(artifactUrl, { signal: AbortSignal.timeout(graphdecoTimeoutMs()) });
  if (!response.ok) throw new Error(`GraphDECO artifact download returned ${response.status}.`);
  const contentLength = Number(response.headers.get("content-length") || 0);
  const maxBytes = graphdecoMaxDownloadBytes();
  if (contentLength && contentLength > maxBytes) {
    throw new Error(`GraphDECO artifact exceeds GRAPHDECO_3DGS_MAX_DOWNLOAD_BYTES (${contentLength} > ${maxBytes}).`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) {
    throw new Error(`GraphDECO artifact exceeds GRAPHDECO_3DGS_MAX_DOWNLOAD_BYTES (${buffer.length} > ${maxBytes}).`);
  }
  return { buffer, url: artifactUrl.href };
}

async function saveGraphdecoReturnedArtifact(context, artifact = {}, index = 0, trainUrl = null) {
  const nameFromUrl = artifact.url ? basename(new URL(artifact.url, trainUrl || "http://graphdeco.local/").pathname) : "";
  const safeName = safeFileName(artifact.name || nameFromUrl || `graphdeco_artifact_${index}.bin`);
  const type = graphdecoArtifactType({ ...artifact, name: safeName });
  if (artifact.content && typeof artifact.content === "object") {
    const path = await writeArtifact(context.projectId, context.runId, "graphdeco-3dgs", safeName, artifact.content);
    return { name: safeName, type, path };
  }
  if (typeof artifact.content === "string" || typeof artifact.text === "string") {
    const path = await writeTextArtifact(context.projectId, context.runId, "graphdeco-3dgs", safeName, artifact.content || artifact.text);
    return { name: safeName, type, path };
  }
  const base64 = artifact.data || artifact.base64 || artifact.model_base64;
  if (base64) {
    const buffer = Buffer.from(String(base64), "base64");
    const path = await writeBinaryArtifact(context.projectId, context.runId, "graphdeco-3dgs", safeName, buffer);
    return { name: safeName, type, path, size: buffer.length };
  }
  if (artifact.url) {
    if (graphdecoShouldDownloadArtifact(artifact)) {
      const downloaded = await downloadGraphdecoArtifact(artifact, trainUrl);
      const path = await writeBinaryArtifact(context.projectId, context.runId, "graphdeco-3dgs", safeName, downloaded.buffer);
      return { name: safeName, type, path, size: downloaded.buffer.length, sourceUrl: downloaded.url };
    }
    return { name: safeName, type, url: artifact.url };
  }
  return null;
}

function isGraphdecoDoneStatus(status) {
  const normalized = String(status || "done").toLowerCase();
  return ["done", "completed", "complete", "ready", "success"].includes(normalized);
}

async function runGraphdecoAdapter(context, job, adapter) {
  const requestBody = buildGraphdecoRequest(context);
  const endpoint = process.env[adapter.endpointEnv];
  if (!endpoint) return runDryAdapter(context, job, adapter);

  let trainUrl = null;
  try {
    trainUrl = graphdecoTrainUrl(adapter);
    const response = await fetch(trainUrl, {
      method: "POST",
      headers: graphdecoHeaders(adapter),
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(graphdecoTimeoutMs()),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.error) {
      throw new Error(payload.error || payload.message || `GraphDECO worker returned ${response.status}.`);
    }

    const returnedArtifacts = Array.isArray(payload.artifacts) ? payload.artifacts : [];
    const savedArtifacts = (await Promise.all(returnedArtifacts.map((artifact, index) => saveGraphdecoReturnedArtifact(context, artifact, index, trainUrl)))).filter(Boolean);
    const responseManifest = {
      provider: "graphdeco-3dgs-external-worker",
      endpoint: trainUrl.href,
      status: payload.status || "done",
      officialReference: "https://github.com/graphdeco-inria/gaussian-splatting",
      request: requestBody,
      worker: {
        runtime: payload.runtime,
        gpu: payload.gpu,
        iterations: payload.iterations,
        warnings: payload.warnings || [],
      },
      metrics: payload.metrics || {},
      artifacts: savedArtifacts.map((artifact) => ({ name: artifact.name, type: artifact.type, size: artifact.size, url: artifact.url })),
      generatedAt: nowIso(),
    };
    const manifestPath = await writeArtifact(context.projectId, context.runId, "graphdeco-3dgs", "graphdeco_response.json", responseManifest);
    job.artifacts.push({
      name: "graphdeco_response.json",
      type: "training-manifest",
      path: manifestPath,
    });
    job.artifacts.push(...savedArtifacts);
    const hasPointCloud = savedArtifacts.some((artifact) => String(artifact.name).toLowerCase().endsWith(".ply") && artifact.path);
    job.status = isGraphdecoDoneStatus(payload.status) && hasPointCloud ? "done" : "review";
    job.progress = job.status === "done" ? 100 : 70;
    job.finishedAt = nowIso();
    job.logs.push(`GraphDECO external worker responded from ${trainUrl.href}.`);
    if (!hasPointCloud) job.logs.push("GraphDECO worker response did not include a point_cloud.ply artifact.");
    for (const log of payload.logs || []) job.logs.push(String(log));
    return job;
  } catch (error) {
    job.status = "review";
    job.progress = 45;
    job.finishedAt = nowIso();
    job.logs.push(`GraphDECO external worker call failed: ${error.message}`);
    const plan = {
      adapter: adapter.label,
      mode: "endpoint-error",
      endpoint: trainUrl?.href || endpoint,
      error: error.message,
      requestBody,
      nextSetup: "Confirm GRAPHDECO_3DGS_API_URL points to a running CUDA worker that wraps graphdeco-inria/gaussian-splatting and returns point_cloud.ply.",
      generatedAt: nowIso(),
    };
    const artifactPath = await writeArtifact(context.projectId, context.runId, "graphdeco-3dgs", "adapter_plan.json", plan);
    job.artifacts.push({
      name: "adapter_plan.json",
      type: "adapter-plan",
      path: artifactPath,
    });
    return job;
  }
}

async function runLocalPrimitiveAdapter(context, job, adapter) {
  const generation = context.run?.generation || context.run?.backendPayload?.dispatch?.generation || {};
  const brief = normalizeBrief(generation.brief || context.run?.config?.generationBrief || "");
  const shape = shapeFromBrief(brief);
  const geometry = geometryForShape(shape);
  const stats = meshStats(geometry);
  const objText = geometryToObj(geometry, { brief, shape });
  const objPath = await writeTextArtifact(context.projectId, context.runId, adapter.id, "local_prompt_model.obj", objText);
  const manifest = {
    adapter: adapter.label,
    mode: "local-procedural",
    note: "This is a lightweight local fallback for personal use. It creates a real OBJ mesh from prompt keywords, but it is not Hunyuan3D/Tripo-quality AI generation.",
    prompt: brief,
    shape,
    stats,
    sourceType: generation.sourceType || null,
    targetOutput: generation.targetOutput || null,
    generatedAt: nowIso(),
  };
  const manifestPath = await writeArtifact(context.projectId, context.runId, adapter.id, "local_generation_manifest.json", manifest);
  job.status = "done";
  job.progress = 100;
  job.finishedAt = nowIso();
  job.logs.push(`Generated ${shape} OBJ from local prompt fallback.`);
  job.artifacts.push({
    name: "local_prompt_model.obj",
    type: "mesh",
    path: objPath,
    size: Buffer.byteLength(objText, "utf8"),
    generatedAt: nowIso(),
  });
  job.artifacts.push({
    name: "local_generation_manifest.json",
    type: "generation-manifest",
    path: manifestPath,
  });
  return job;
}

async function runHunyuanAdapter(context, job, adapter) {
  const endpoint = process.env[adapter.endpointEnv];
  if (!endpoint) return runDryAdapter(context, job, adapter);

  const generatePath = process.env[adapter.generatePathEnv] || "/generate";
  const url = new URL(generatePath, endpoint.endsWith("/") ? endpoint : `${endpoint}/`);
  const mode = hunyuanApiMode(adapter);
  let requestBody = null;
  let qualityProfile = null;
  let qualitySource = null;
  let activeEndpoint = url.href;

  try {
    if (mode === "official-sync" || mode === "official-async") {
      const officialRequest = await buildOfficialHunyuanRequest(context);
      requestBody = officialRequest.requestBody;
      qualityProfile = officialRequest.qualityProfile;
      qualitySource = officialRequest.qualitySource;
    } else {
      requestBody = {
        projectId: context.projectId,
        runId: context.runId,
        method: context.method,
        inputs: context.run?.inputArtifacts || [],
        generation: context.run?.generation || context.run?.backendPayload?.dispatch?.generation || null,
        expectedOutput: context.expectedOutput || adapter.outputs[0],
        requestedAt: nowIso(),
      };
    }

    if (mode === "official-sync") {
      if (requestBody.texture) await assertHunyuanTextureCapability(endpoint, adapter);
      return await runOfficialSyncHunyuan(context, job, adapter, url, requestBody, qualityProfile, qualitySource);
    }

    if (mode === "official-async") {
      if (requestBody.texture) await assertHunyuanTextureCapability(endpoint, adapter);
      const sendPath = process.env[adapter.sendPathEnv] || "/send";
      activeEndpoint = new URL(sendPath, endpoint.endsWith("/") ? endpoint : `${endpoint}/`).href;
      return await runOfficialAsyncHunyuan(context, job, adapter, endpoint, requestBody, qualityProfile, qualitySource);
    }

    const response = await fetch(url, {
      method: "POST",
      headers: hunyuanHeaders(adapter),
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(hunyuanTimeoutMs("platform-json")),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.error || `Hunyuan3D service returned ${response.status}.`);
    }
    const artifactPath = await writeArtifact(context.projectId, context.runId, "hunyuan3d", "hunyuan_response.json", payload);
    job.status = "done";
    job.progress = 100;
    job.finishedAt = nowIso();
    job.logs.push(`Hunyuan3D service responded from ${url.href}.`);
    if (Array.isArray(payload.logs)) job.logs.push(...payload.logs.slice(0, 8));
    job.artifacts.push({
      name: "hunyuan_response.json",
      type: "hunyuan-response",
      path: artifactPath,
    });
    const serviceArtifacts = Array.isArray(payload.artifacts)
      ? payload.artifacts
      : payload.artifactName
        ? [{ name: payload.artifactName, type: payload.artifactType, url: payload.artifactUrl }]
        : [];
    for (const artifact of serviceArtifacts.slice(0, 12)) {
      if (!artifact?.name) continue;
      job.artifacts.push({
        name: artifact.name,
        type: artifact.type || "hunyuan-artifact",
        url: artifact.url,
        path: artifact.path,
      });
    }
    return job;
  } catch (error) {
    job.status = "review";
    job.progress = 55;
    job.finishedAt = nowIso();
    job.logs.push(`Hunyuan3D service call failed: ${error.message}`);
    const plan = {
      adapter: adapter.label,
      mode: "endpoint-error",
      apiMode: mode,
      endpoint: activeEndpoint,
      error: error.message,
      nextSetup:
        mode === "official-sync" || mode === "official-async"
          ? "Confirm that HUNYUAN3D_API_URL points to the official Hunyuan3D api_server.py and that a readable image/text input is attached."
          : "Confirm that HUNYUAN3D_API_URL points to a running lightweight wrapper service.",
      requestBody: redactHunyuanRequestBody(requestBody),
      diagnostics: buildHunyuanEvidence(context, requestBody, {
        mode,
        endpoint: activeEndpoint,
        qualityProfile,
        qualitySource,
        error: error.message,
      }),
      generatedAt: nowIso(),
    };
    const artifactPath = await writeArtifact(context.projectId, context.runId, "hunyuan3d", "adapter_plan.json", plan);
    const evidencePath = await writeArtifact(context.projectId, context.runId, "hunyuan3d", "hunyuan_failure_evidence.json", plan.diagnostics);
    job.artifacts.push({
      name: "adapter_plan.json",
      type: "adapter-plan",
      path: artifactPath,
    });
    job.artifacts.push({
      name: "hunyuan_failure_evidence.json",
      type: "hunyuan-failure-evidence",
      path: evidencePath,
    });
    return job;
  }
}

async function runDryAdapter(context, job, adapter) {
  const plan = {
    adapter: adapter.label,
    mode: adapterStatus(adapter),
    reason: adapter.reason,
    repoUrl: adapter.repoUrl,
    projectId: context.projectId,
    runId: context.runId,
    worker: context.worker,
    inputs: adapter.inputs,
    outputs: adapter.outputs,
    ...(adapter.id === "graphdeco-3dgs"
      ? {
          officialReference: "https://github.com/graphdeco-inria/gaussian-splatting",
          expectedDataset: {
            images: "images/<image files>",
            sparse: "sparse/0/cameras.bin, images.bin, points3D.bin",
            rawInput: "input/<image files> can be converted with convert.py before training",
          },
          officialCommands: [
            "python convert.py -s <dataset> [--resize]",
            "python train.py -s <dataset> -m <model_path>",
          ],
          localPolicy: "Do not run GraphDECO training inside this Apple Silicon platform process; use an external CUDA worker or import completed artifacts.",
          viewerHandoff: "Hand the trained point_cloud.ply to the SuperSplat packaging/viewer lane; .splat is a viewer/export artifact, not the native GraphDECO training output.",
        }
      : {}),
    nextSetup: adapter.endpointEnv
      ? `Set ${adapter.endpointEnv} to a separately hosted service URL.`
      : adapter.apiKeyEnv
        ? `Set ${adapter.apiKeyEnv} only if you decide to use this external service.`
        : "Dispatch this adapter to an external GPU worker.",
    generatedAt: nowIso(),
  };
  const artifactPath = await writeArtifact(context.projectId, context.runId, adapter.id, "adapter_plan.json", plan);
  job.status = adapterStatus(adapter) === "not-configured" || adapterStatus(adapter) === "external-required" ? "review" : "done";
  job.progress = job.status === "done" ? 100 : 55;
  job.finishedAt = nowIso();
  job.logs.push(plan.reason);
  job.logs.push(plan.nextSetup);
  job.artifacts.push({
    name: "adapter_plan.json",
    type: "adapter-plan",
    path: artifactPath,
  });
  return job;
}

export async function runToolchainAdapter(context) {
  const adapter = context.adapterId
    ? adapters.find((item) => item.id === context.adapterId)
    : findAdapterByWorker(context.worker);

  if (!adapter) {
    throw new Error(`No adapter is registered for worker ${context.worker || context.adapterId}.`);
  }

  const job = baseJob({ adapter, projectId: context.projectId, runId: context.runId, worker: context.worker || adapter.worker });

  if (adapter.id === "hunyuan3d") return runHunyuanAdapter(context, job, adapter);
  if (adapter.id === "local-primitive") return runLocalPrimitiveAdapter(context, job, adapter);
  if (adapter.id === "graphdeco-3dgs") return runGraphdecoAdapter(context, job, adapter);
  if (adapter.id === "supersplat") return runSuperSplatAdapter(context, job);
  if (adapter.id === "qa-light") return runQaAdapter(context, job);
  if (adapter.id === "qa-tools") return runQaToolsAdapter(context, job, adapter);
  return runDryAdapter(context, job, adapter);
}
