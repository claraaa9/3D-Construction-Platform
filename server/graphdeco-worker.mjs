import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, join, normalize, relative, resolve, sep } from "node:path";
import os from "node:os";

const port = Number(process.env.PORT || process.argv[2] || 8783);
const outputRoot = resolve(process.env.GRAPHDECO_WORKER_OUTPUT_ROOT || "artifacts/graphdeco-worker");
const repoDir = process.env.GRAPHDECO_REPO_DIR ? resolve(process.env.GRAPHDECO_REPO_DIR) : "";
const pythonBin = process.env.GRAPHDECO_WORKER_PYTHON || "python";
const mode = String(process.env.GRAPHDECO_WORKER_MODE || "plan").toLowerCase();
const allowExecute = process.env.GRAPHDECO_WORKER_ALLOW_EXECUTE === "true";
const maxBodyChars = Number(process.env.GRAPHDECO_WORKER_MAX_BODY_CHARS || 4_000_000);
const maxRuntimeMs = Number(process.env.GRAPHDECO_WORKER_MAX_RUNTIME_MS || 12 * 60 * 60 * 1000);

function baseHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key",
    ...extra,
  };
}

function sendJson(response, status, payload) {
  response.writeHead(status, baseHeaders({ "Content-Type": "application/json; charset=utf-8" }));
  response.end(JSON.stringify(payload, null, 2));
}

async function readJsonBody(request) {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > maxBodyChars) throw new Error("Request body too large.");
  }
  return raw ? JSON.parse(raw) : {};
}

function safeSegment(value = "unknown") {
  return String(value).replace(/[^a-z0-9_.-]+/gi, "-").replace(/^-+|-+$/g, "") || "unknown";
}

function isPathInsideRoot(root, path) {
  const absoluteRoot = resolve(root);
  const absolutePath = resolve(path);
  const relativePath = relative(absoluteRoot, absolutePath);
  return relativePath === "" || (!relativePath.startsWith("..") && resolve(absoluteRoot, relativePath) === absolutePath);
}

function dataRoots() {
  return String(process.env.GRAPHDECO_WORKER_DATA_ROOTS || "")
    .split(delimiter)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => resolve(item));
}

function assertDatasetPathAllowed(path) {
  const absolutePath = resolve(path);
  const roots = dataRoots();
  if (!roots.length) throw new Error("GRAPHDECO_WORKER_DATA_ROOTS must include the mounted dataset root before execute mode can run.");
  if (roots.some((root) => isPathInsideRoot(root, absolutePath))) return absolutePath;
  throw new Error(`Dataset path ${absolutePath} is outside GRAPHDECO_WORKER_DATA_ROOTS.`);
}

async function fileExists(path) {
  try {
    const info = await stat(path);
    return info.isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function directoryExists(path) {
  try {
    const info = await stat(path);
    return info.isDirectory();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function requestBaseUrl(request) {
  const host = request.headers.host || `127.0.0.1:${port}`;
  return `http://${host}`;
}

function artifactUrl(request, path) {
  const absolutePath = resolve(path);
  const relativePath = relative(outputRoot, absolutePath);
  if (relativePath.startsWith("..") || relativePath === "" || resolve(outputRoot, relativePath) !== absolutePath) return "";
  return `${requestBaseUrl(request)}/artifacts/${relativePath.split(sep).map(encodeURIComponent).join("/")}`;
}

function responseArtifact(request, name, type, path) {
  return {
    name,
    type,
    url: artifactUrl(request, path),
    download: true,
  };
}

function extractDatasetPath(body = {}) {
  return (
    body.source?.datasetPath ||
    body.source?.datasetLocalPath ||
    body.graphdeco?.datasetPath ||
    body.graphdeco?.datasetLocalPath ||
    body.datasetPath ||
    ""
  );
}

function graphdecoCommand(body = {}, datasetPath, modelPath) {
  return {
    repo: body.graphdeco?.repo || "https://github.com/graphdeco-inria/gaussian-splatting",
    datasetShape: body.graphdeco?.datasetShape || "images/ plus sparse/0/*.bin",
    convertCommand: `python convert.py -s ${datasetPath}`,
    trainCommand: `python train.py -s ${datasetPath} -m ${modelPath}`,
  };
}

async function findLatestPointCloud(modelPath) {
  const directPath = join(modelPath, "point_cloud.ply");
  if (await fileExists(directPath)) return directPath;

  const pointCloudRoot = join(modelPath, "point_cloud");
  let entries = [];
  try {
    entries = await readdir(pointCloudRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }

  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const plyPath = join(pointCloudRoot, entry.name, "point_cloud.ply");
    if (!(await fileExists(plyPath))) continue;
    const info = await stat(plyPath);
    const iteration = Number(entry.name.match(/iteration_(\d+)/)?.[1] || -1);
    candidates.push({ path: plyPath, iteration, mtimeMs: info.mtimeMs });
  }
  candidates.sort((left, right) => right.iteration - left.iteration || right.mtimeMs - left.mtimeMs);
  return candidates[0]?.path || "";
}

function runCommand(command, args, options = {}) {
  return new Promise((resolveCommand, rejectCommand) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env || {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      rejectCommand(new Error(`${basename(command)} timed out after ${maxRuntimeMs}ms.`));
    }, maxRuntimeMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      rejectCommand(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolveCommand({ code, stdout, stderr });
      else rejectCommand(new Error(`${basename(command)} exited with ${code}.\n${stderr || stdout}`));
    });
  });
}

function logArtifact(body, extra = {}) {
  return {
    command: body.graphdeco?.trainCommand || "python train.py -s <dataset> -m <model_path>",
    datasetShape: body.graphdeco?.datasetShape || "images/ plus sparse/0/*.bin",
    inputCount: body.source?.inputArtifacts?.length || 0,
    ...extra,
  };
}

async function writeMockOutputs(body, request) {
  const runRoot = join(outputRoot, safeSegment(body.projectId), safeSegment(body.runId), "graphdeco_model");
  const pointCloudDir = join(runRoot, "point_cloud", "iteration_7000");
  await mkdir(pointCloudDir, { recursive: true });
  const plyPath = join(pointCloudDir, "point_cloud.ply");
  const logPath = join(runRoot, "training_log.json");
  const pointCloud = [
    "ply",
    "format ascii 1.0",
    "element vertex 1",
    "property float x",
    "property float y",
    "property float z",
    "end_header",
    "0 0 0",
    "",
  ].join("\n");
  await writeFile(plyPath, pointCloud);
  await writeFile(logPath, `${JSON.stringify(logArtifact(body, { mode: "mock" }), null, 2)}\n`);
  return {
    status: "done",
    runtime: "graphdeco-worker-mock",
    gpu: "mock CUDA worker; no training was run",
    iterations: 7000,
    logs: ["Mock GraphDECO worker returned a tiny PLY for protocol smoke tests."],
    artifacts: [
      { name: "training_log.json", type: "training-log", content: logArtifact(body, { mode: "mock" }) },
      responseArtifact(request, "point_cloud.ply", "point-cloud", plyPath),
    ],
  };
}

function planResponse(body) {
  const datasetPath = extractDatasetPath(body);
  const modelPath = join(outputRoot, safeSegment(body.projectId), safeSegment(body.runId), "graphdeco_model");
  const command = graphdecoCommand(body, datasetPath || "<dataset>", modelPath);
  return {
    status: "review",
    runtime: "graphdeco-worker-plan",
    gpu: "not executed",
    warnings: [
      "Set GRAPHDECO_WORKER_MODE=execute and GRAPHDECO_WORKER_ALLOW_EXECUTE=true on an NVIDIA/CUDA machine to run training.",
      "Set GRAPHDECO_REPO_DIR to a prepared graphdeco-inria/gaussian-splatting checkout.",
      "Set GRAPHDECO_WORKER_DATA_ROOTS to the mounted dataset directory roots.",
    ],
    logs: ["Plan-only response; no CUDA training was run."],
    metrics: {},
    artifacts: [
      {
        name: "training_log.json",
        type: "training-log",
        content: logArtifact(body, {
          mode: "plan",
          datasetPath,
          modelPath,
          ...command,
        }),
      },
    ],
  };
}

async function executeTraining(body, request) {
  if (!allowExecute) throw new Error("GRAPHDECO_WORKER_ALLOW_EXECUTE=true is required for execute mode.");
  if (!repoDir) throw new Error("GRAPHDECO_REPO_DIR is required for execute mode.");
  if (!(await fileExists(join(repoDir, "train.py")))) throw new Error(`train.py was not found under GRAPHDECO_REPO_DIR: ${repoDir}`);
  const rawDatasetPath = extractDatasetPath(body);
  if (!rawDatasetPath) throw new Error("A datasetPath or source.datasetPath is required for execute mode.");
  const datasetPath = assertDatasetPathAllowed(rawDatasetPath);
  if (!(await directoryExists(datasetPath))) throw new Error(`Dataset path does not exist: ${datasetPath}`);

  const modelPath = join(outputRoot, safeSegment(body.projectId), safeSegment(body.runId), "graphdeco_model");
  await mkdir(modelPath, { recursive: true });
  const logs = [];

  if (process.env.GRAPHDECO_WORKER_RUN_CONVERT === "true") {
    const convert = await runCommand(pythonBin, ["convert.py", "-s", datasetPath], { cwd: repoDir });
    logs.push("GraphDECO convert.py completed.");
    logs.push(convert.stderr || convert.stdout);
  }

  const train = await runCommand(pythonBin, ["train.py", "-s", datasetPath, "-m", modelPath], { cwd: repoDir });
  logs.push("GraphDECO train.py completed.");
  logs.push(train.stderr || train.stdout);

  const plyPath = await findLatestPointCloud(modelPath);
  const logContent = logArtifact(body, {
    mode: "execute",
    datasetPath,
    modelPath,
    command: `python train.py -s ${datasetPath} -m ${modelPath}`,
    host: os.hostname(),
    stdoutTail: train.stdout.slice(-4000),
    stderrTail: train.stderr.slice(-4000),
  });
  const logPath = join(modelPath, "training_log.json");
  await mkdir(dirname(logPath), { recursive: true });
  await writeFile(logPath, `${JSON.stringify(logContent, null, 2)}\n`);

  if (!plyPath) {
    return {
      status: "review",
      runtime: "graphdeco-worker-execute",
      gpu: process.env.GRAPHDECO_WORKER_GPU_LABEL || "CUDA worker",
      warnings: ["GraphDECO train.py completed but no point_cloud.ply was found."],
      logs,
      artifacts: [{ name: "training_log.json", type: "training-log", content: logContent }],
    };
  }

  return {
    status: "done",
    runtime: "graphdeco-worker-execute",
    gpu: process.env.GRAPHDECO_WORKER_GPU_LABEL || "CUDA worker",
    logs,
    artifacts: [
      { name: "training_log.json", type: "training-log", content: logContent },
      responseArtifact(request, "point_cloud.ply", "point-cloud", plyPath),
    ],
  };
}

async function handleTrain(request, response) {
  const body = await readJsonBody(request);
  if (body.graphdeco?.repo && body.graphdeco.repo !== "https://github.com/graphdeco-inria/gaussian-splatting") {
    sendJson(response, 400, { error: "Unsupported GraphDECO reference repository." });
    return;
  }

  if (mode === "mock") {
    sendJson(response, 200, await writeMockOutputs(body, request));
    return;
  }

  if (mode !== "execute") {
    sendJson(response, 200, planResponse(body));
    return;
  }

  sendJson(response, 200, await executeTraining(body, request));
}

async function handleHealth(response) {
  sendJson(response, 200, {
    status: "ok",
    mode,
    executeEnabled: mode === "execute" && allowExecute,
    repoDir,
    repoReady: repoDir ? await fileExists(join(repoDir, "train.py")) : false,
    outputRoot,
    dataRoots: dataRoots(),
    python: pythonBin,
    gpu: process.env.GRAPHDECO_WORKER_GPU_LABEL || "",
    endpoints: {
      train: "/train",
      artifacts: "/artifacts/<project>/<run>/graphdeco_model/...",
    },
  });
}

async function serveArtifact(response, url) {
  const safePath = normalize(decodeURIComponent(url.pathname.slice("/artifacts/".length))).replace(/^(\.\.[/\\])+/, "");
  const filePath = resolve(join(outputRoot, safePath));
  const relativePath = relative(outputRoot, filePath);
  if (relativePath.startsWith("..") || relativePath === "" || resolve(outputRoot, relativePath) !== filePath) {
    response.writeHead(403, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    response.end("Forbidden");
    return;
  }
  try {
    const data = await readFile(filePath);
    response.writeHead(200, baseHeaders({ "Content-Type": "application/octet-stream", "Content-Length": data.length }));
    response.end(data);
  } catch (error) {
    response.writeHead(404, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    response.end("Not found");
  }
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", `http://${request.headers.host || `127.0.0.1:${port}`}`);
    if (request.method === "OPTIONS") {
      response.writeHead(204, baseHeaders());
      response.end();
      return;
    }
    if (request.method === "GET" && url.pathname === "/health") {
      await handleHealth(response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/train") {
      await handleTrain(request, response);
      return;
    }
    if (request.method === "GET" && url.pathname.startsWith("/artifacts/")) {
      await serveArtifact(response, url);
      return;
    }
    sendJson(response, 404, { error: "Not found." });
  } catch (error) {
    sendJson(response, 500, { error: error.message });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`GraphDECO worker scaffold running at http://127.0.0.1:${port}/ in ${mode} mode`);
});
