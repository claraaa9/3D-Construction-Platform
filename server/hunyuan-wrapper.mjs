import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const port = Number(process.argv[2] || process.env.HUNYUAN_WRAPPER_PORT || 8771);
const host = process.env.HUNYUAN_WRAPPER_HOST || "127.0.0.1";
const outputRoot = resolve(process.env.HUNYUAN_WRAPPER_OUTPUT_ROOT || "artifacts/_hunyuan-wrapper");
const maxBodyChars = 2_000_000;

const contentTypes = {
  ".json": "application/json; charset=utf-8",
  ".obj": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function nowIso() {
  return new Date().toISOString();
}

function safeSegment(value = "unknown") {
  return String(value).replace(/[^a-z0-9_.-]+/gi, "-").replace(/^-+|-+$/g, "") || "unknown";
}

function headers(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    ...extra,
  };
}

function sendJson(response, status, payload) {
  response.writeHead(status, headers({ "Content-Type": "application/json; charset=utf-8" }));
  response.end(JSON.stringify(payload, null, 2));
}

function sendError(response, status, error) {
  sendJson(response, status, { error });
}

async function readJsonBody(request) {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > maxBodyChars) throw new Error("Request body is too large for the lightweight wrapper.");
  }
  return raw ? JSON.parse(raw) : {};
}

function publicArtifactUrl(request, projectId, runId, name) {
  const protocol = request.headers["x-forwarded-proto"] || "http";
  const requestHost = request.headers.host || `${host}:${port}`;
  return `${protocol}://${requestHost}/artifacts/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}/${encodeURIComponent(name)}`;
}

function buildStubObj({ projectId, runId, inputCount, generation }) {
  const brief = generation?.brief ? String(generation.brief).split("\n")[0].slice(0, 120) : "not set";
  const mode = generation?.mode || "stub";
  return [
    "# Hunyuan wrapper stub mesh",
    `# project ${projectId}`,
    `# run ${runId}`,
    `# input assets ${inputCount}`,
    `# generation mode ${mode}`,
    `# brief ${brief}`,
    "o hunyuan_stub",
    "v -0.5 0 0",
    "v 0.5 0 0",
    "v 0 0.85 0",
    "v 0 0.3 0.65",
    "f 1 2 3",
    "f 1 2 4",
    "f 2 3 4",
    "f 3 1 4",
    "",
  ].join("\n");
}

async function handleGenerate(request, response) {
  const body = await readJsonBody(request);
  const projectId = safeSegment(body.projectId || "project");
  const runId = safeSegment(body.runId || `run-${Date.now()}`);
  const inputs = Array.isArray(body.inputs) ? body.inputs : [];
  const generation = body.generation && typeof body.generation === "object" ? body.generation : {};
  const outputDir = join(outputRoot, projectId, runId);
  const objName = "hunyuan_stub_mesh.obj";
  const manifestName = "hunyuan_generation_manifest.json";
  const requestName = "generation_request.json";

  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, requestName), JSON.stringify(body, null, 2));

  const manifest = {
    provider: "hunyuan-wrapper",
    mode: "stub",
    projectId,
    runId,
    inputCount: inputs.length,
    generation: {
      mode: generation.mode || "stub",
      brief: generation.brief || "",
      sourceType: generation.sourceType || body.method || "image3d",
      targetOutput: generation.targetOutput || body.expectedOutput || "draft_mesh.obj",
    },
    expectedOutput: body.expectedOutput || "draft_mesh.obj",
    inputSummary: inputs.slice(0, 24).map((asset) => ({
      name: asset.name || "unnamed",
      type: asset.type || "asset",
      size: asset.size || 0,
      source: asset.path || asset.url || asset.source || "request",
    })),
    nextSetup: "Replace this stub with a real Hunyuan3D inference call when a GPU service is available.",
    generatedAt: nowIso(),
  };

  await writeFile(join(outputDir, manifestName), JSON.stringify(manifest, null, 2));
  await writeFile(join(outputDir, objName), buildStubObj({ projectId, runId, inputCount: inputs.length, generation }));

  const artifacts = [
    {
      name: objName,
      type: "mesh-stub",
      url: publicArtifactUrl(request, projectId, runId, objName),
    },
    {
      name: manifestName,
      type: "generation-manifest",
      url: publicArtifactUrl(request, projectId, runId, manifestName),
    },
  ];

  sendJson(response, 200, {
    status: "done",
    provider: "hunyuan-wrapper",
    mode: "stub",
    projectId,
    runId,
    artifactName: objName,
    artifactType: "mesh-stub",
    artifactUrl: artifacts[0].url,
    artifacts,
    logs: [
      "Lightweight Hunyuan wrapper received a generation request.",
      "Stub OBJ and generation manifest were written without loading model weights.",
    ],
    manifest,
    generatedAt: nowIso(),
  });
}

async function serveArtifact(request, response, parts) {
  const projectId = safeSegment(parts[1]);
  const runId = safeSegment(parts[2]);
  const fileName = safeSegment(parts[3]);
  if (!projectId || !runId || !fileName) {
    sendError(response, 404, "Artifact not found.");
    return;
  }

  const safePath = normalize(join(outputRoot, projectId, runId, fileName));
  const filePath = resolve(safePath);
  if (!filePath.startsWith(outputRoot)) {
    sendError(response, 403, "Forbidden.");
    return;
  }

  try {
    const data = await readFile(filePath);
    response.writeHead(200, headers({ "Content-Type": contentTypes[extname(filePath)] || "application/octet-stream" }));
    response.end(data);
  } catch (error) {
    sendError(response, 404, "Artifact not found.");
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || `${host}:${port}`}`);
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

  try {
    if (request.method === "OPTIONS") {
      response.writeHead(204, headers());
      response.end();
      return;
    }

    if (url.pathname === "/health" && request.method === "GET") {
      sendJson(response, 200, {
        status: "ok",
        provider: "hunyuan-wrapper",
        mode: "stub",
        outputRoot,
        updatedAt: nowIso(),
      });
      return;
    }

    if (url.pathname === "/generate" && request.method === "POST") {
      await handleGenerate(request, response);
      return;
    }

    if (parts[0] === "artifacts" && request.method === "GET") {
      await serveArtifact(request, response, parts);
      return;
    }

    sendError(response, 404, "Hunyuan wrapper route not found.");
  } catch (error) {
    sendError(response, 500, error.message || "Hunyuan wrapper error.");
  }
});

server.listen(port, host, () => {
  console.log(`Hunyuan wrapper stub running at http://${host}:${port}/`);
});
