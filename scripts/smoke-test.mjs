import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const nodeBin = process.execPath;
const wrapperPort = Number(process.env.SMOKE_HUNYUAN_PORT || 8871);
const officialPort = Number(process.env.SMOKE_HUNYUAN_OFFICIAL_PORT || 8872);
const graphdecoPort = Number(process.env.SMOKE_GRAPHDECO_PORT || 8873);
const graphdecoWorkerPort = Number(process.env.SMOKE_GRAPHDECO_WORKER_PORT || 8874);
const apiPort = Number(process.env.SMOKE_API_PORT || 8875);
const apiBase = `http://127.0.0.1:${apiPort}/api`;
const wrapperBase = `http://127.0.0.1:${wrapperPort}`;
const officialBase = `http://127.0.0.1:${officialPort}`;
const graphdecoBase = `http://127.0.0.1:${graphdecoPort}`;
const graphdecoWorkerBase = `http://127.0.0.1:${graphdecoWorkerPort}`;
const tempRoot = await mkdtemp(join(tmpdir(), "3d-platform-smoke-"));
const storeFile = join(tempRoot, "platform-api-store.json");
const artifactRoot = join(tempRoot, "artifacts");

const children = [];
const servers = [];
const officialRequests = [];

function startProcess(args, env = {}) {
  const child = spawn(nodeBin, args, {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  return child;
}

async function waitForJson(url, timeoutMs = 6000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return response.json();
    } catch (error) {
      // Service is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `${url} returned ${response.status}`);
  return payload;
}

async function readJsonBody(request) {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

async function startOfficialHunyuanMock() {
  const modelBytes = Buffer.from("glb smoke model bytes", "utf8");
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/health") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ status: "ok", device: "mock-cuda", capabilities: { shape: true, texture: true, output_types: ["glb"] } }));
        return;
      }

      if (request.method === "POST" && request.url === "/generate") {
        const body = await readJsonBody(request);
        officialRequests.push({ path: request.url, body });
        if (!body.image && !body.text) {
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error_code: 1, text: "missing image or text" }));
          return;
        }
        if (body.inputName === "force-error.png") {
          response.writeHead(500, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "forced official sync failure" }));
          return;
        }
        response.writeHead(200, {
          "Content-Type": "model/gltf-binary",
          "Content-Disposition": body.inputName === "unsafe-name.png" ? "attachment; filename=\"../../official_sync_result.glb\"" : "attachment; filename=\"official_sync_result.glb\"",
        });
        response.end(modelBytes);
        return;
      }

      if (request.method === "POST" && request.url === "/send") {
        const body = await readJsonBody(request);
        officialRequests.push({ path: request.url, body });
        if (!body.image && !body.text) {
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error_code: 1, text: "missing image or text" }));
          return;
        }
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ uid: body.inputName === "async-done.png" ? "official-async-done-smoke" : "official-async-smoke" }));
        return;
      }

      if (request.method === "GET" && request.url === "/status/official-async-smoke") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ model_base64: modelBytes.toString("base64"), name: "../official_async_result.glb" }));
        return;
      }

      if (request.method === "GET" && request.url === "/status/official-async-done-smoke") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ status: "done", model_base64: modelBytes.toString("base64"), name: "official_async_done_result.glb" }));
        return;
      }

      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
    } catch (error) {
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: error.message }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(officialPort, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  servers.push(server);
}

async function startGraphdecoMock() {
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
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "POST" && request.url === "/train") {
        const body = await readJsonBody(request);
        if (String(body.runId).includes("ERROR")) {
          response.writeHead(500, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "forced GraphDECO worker failure" }));
          return;
        }
        if (body.graphdeco?.repo !== "https://github.com/graphdeco-inria/gaussian-splatting") {
          response.writeHead(400, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "wrong graphdeco reference" }));
          return;
        }
        const unsafe = String(body.runId).includes("UNSAFE");
        const missingPly = String(body.runId).includes("MISSING-PLY");
        const urlOnly = String(body.runId).includes("URL-ONLY");
        const crossOriginDownload = String(body.runId).includes("CROSS-ORIGIN-DOWNLOAD");
        const oversizeDownload = String(body.runId).includes("OVERSIZE-DOWNLOAD");
        const artifacts = [
          {
            name: unsafe ? "../training_log.json" : "training_log.json",
            type: "training-log",
            content: {
              command: body.graphdeco.trainCommand,
              datasetShape: body.graphdeco.datasetShape,
              inputCount: body.source?.inputArtifacts?.length || 0,
            },
          },
        ];
        if (!missingPly) {
          artifacts.push(
            crossOriginDownload
              ? {
                  name: "point_cloud.ply",
                  type: "point-cloud",
                  url: "https://example.invalid/point_cloud.ply",
                  download: true,
                }
              : oversizeDownload
                ? {
                    name: "point_cloud.ply",
                    type: "point-cloud",
                    url: `${graphdecoBase}/oversize-point_cloud.ply`,
                    download: true,
                  }
                : urlOnly
              ? {
                  name: "point_cloud.ply",
                  type: "point-cloud",
                  url: "https://example.invalid/point_cloud.ply",
                }
              : {
                  name: unsafe ? "../../point_cloud.ply" : "point_cloud.ply",
                  type: "point-cloud",
                  data: Buffer.from(pointCloud, "utf8").toString("base64"),
                },
          );
        }
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            status: "done",
            runtime: "mock-cuda-worker",
            gpu: "mock NVIDIA CUDA",
            iterations: 7000,
            logs: ["mock GraphDECO train.py completed"],
            metrics: { psnr: 31.5 },
            artifacts,
          }),
        );
        return;
      }

      if (request.method === "GET" && request.url === "/oversize-point_cloud.ply") {
        const bytes = Buffer.alloc(64, "p");
        response.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(bytes.length),
        });
        response.end(bytes);
        return;
      }

      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
    } catch (error) {
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: error.message }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(graphdecoPort, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  servers.push(server);
}

async function stopProcess(child) {
  if (!child || child.killed) return;
  child.kill("SIGINT");
  await new Promise((resolve) => child.once("exit", resolve));
}

function sampleRun(id, method, worker) {
  return {
    id,
    method,
    title: method,
    createdAt: "smoke-test",
    sourceLabel: "smoke input",
    targetLabel: "web",
    readiness: 44,
    generation: {
      mode: "detail",
      brief: "smoke-test object with clear silhouette",
      sourceType: "single-image",
      targetOutput: "web",
    },
    stages: [{ title: "Smoke", detail: "Smoke test stage", output: "artifact", status: "queued", progress: 0 }],
    workerJobs: [{ endpoint: "POST /smoke", worker, resource: "smoke", output: "artifact", contract: "Smoke test", status: "queued", progress: 0 }],
    validationReport: [],
    validationGates: [],
    artifacts: [],
    eventLog: [],
    inputArtifacts: [{ name: "smoke.glb", type: "mesh", size: 128, status: "ready", source: "smoke-test" }],
  };
}

async function main() {
  await startOfficialHunyuanMock();
  await startGraphdecoMock();

  const wrapper = startProcess(["server/hunyuan-wrapper.mjs", String(wrapperPort)], {
    HUNYUAN_WRAPPER_OUTPUT_ROOT: join(artifactRoot, "_hunyuan-wrapper"),
  });
  await waitForJson(`${wrapperBase}/health`);

  const graphdecoWorker = startProcess(["server/graphdeco-worker.mjs", String(graphdecoWorkerPort)], {
    GRAPHDECO_WORKER_MODE: "mock",
    GRAPHDECO_WORKER_OUTPUT_ROOT: join(artifactRoot, "_graphdeco-worker"),
  });
  const graphdecoWorkerHealth = await waitForJson(`${graphdecoWorkerBase}/health`);
  if (graphdecoWorkerHealth.mode !== "mock") throw new Error(`GraphDECO worker scaffold smoke expected mock mode, got ${graphdecoWorkerHealth.mode}.`);

  let api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: wrapperBase,
    GRAPHDECO_3DGS_API_URL: "",
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);

  const runtime = await requestJson(`${apiBase}/toolchains`);
  const hunyuanStatus = runtime.adapters.find((adapter) => adapter.id === "hunyuan3d")?.status;
  if (hunyuanStatus !== "ready") throw new Error(`Expected hunyuan3d ready, got ${hunyuanStatus}`);
  const localStatus = runtime.adapters.find((adapter) => adapter.id === "local-primitive")?.status;
  if (localStatus !== "ready") throw new Error(`Expected local-primitive ready, got ${localStatus}`);
  const graphdecoStatus = runtime.adapters.find((adapter) => adapter.id === "graphdeco-3dgs")?.status;
  if (graphdecoStatus !== "external-required") throw new Error(`Expected graphdeco-3dgs external-required, got ${graphdecoStatus}`);
  const supersplatStatus = runtime.adapters.find((adapter) => adapter.id === "supersplat")?.status;
  if (supersplatStatus !== "ready") throw new Error(`Expected supersplat ready, got ${supersplatStatus}`);

  const uploadRun = sampleRun("UPLOAD-SMOKE-001", "image3d", "image-to-3d-worker");
  await requestJson(`${apiBase}/projects/smoke/runs`, {
    method: "POST",
    body: JSON.stringify({ run: uploadRun }),
  });
  const uploadResult = await requestJson(`${apiBase}/projects/smoke/uploads`, {
    method: "POST",
    body: JSON.stringify({
      runId: uploadRun.id,
      files: [
        {
          name: "delete-me.png",
          type: "image/png",
          data: Buffer.from("smoke image bytes", "utf8").toString("base64"),
        },
      ],
    }),
  });
  const upload = uploadResult.uploads[0];
  if (!upload?.id) throw new Error("Uploaded asset id missing.");
  if (!uploadResult.project.runs.find((run) => run.id === uploadRun.id)?.inputArtifacts.some((asset) => asset.id === upload.id)) {
    throw new Error("Uploaded asset was not attached to run inputs.");
  }
  const uploadedResponse = await fetch(`http://127.0.0.1:${apiPort}${upload.url}`);
  if (!uploadedResponse.ok) throw new Error("Uploaded artifact was not served before delete.");
  const deleteResult = await requestJson(`${apiBase}/projects/smoke/uploads/${encodeURIComponent(upload.id)}`, { method: "DELETE" });
  if (deleteResult.project.uploads.some((asset) => asset.id === upload.id)) throw new Error("Deleted upload remained in project uploads.");
  if (deleteResult.project.runs.find((run) => run.id === uploadRun.id)?.inputArtifacts.some((asset) => asset.id === upload.id)) {
    throw new Error("Deleted upload remained in run input artifacts.");
  }
  const deletedResponse = await fetch(`http://127.0.0.1:${apiPort}${upload.url}`);
  if (deletedResponse.status !== 404) throw new Error("Deleted upload file is still served.");

  const staleInputRun = sampleRun("STALE-INPUT-SMOKE-001", "image3d", "image-to-3d-worker");
  staleInputRun.inputArtifacts = [
    {
      name: "missing-rooster.png",
      type: "image/png",
      status: "ready",
      path: join(tempRoot, "missing-rooster.png"),
      url: "/artifacts/smoke/_uploads/missing-rooster.png",
    },
  ];
  await requestJson(`${apiBase}/projects/smoke/runs`, {
    method: "POST",
    body: JSON.stringify({ run: staleInputRun }),
  });
  const staleProject = await requestJson(`${apiBase}/projects/smoke`);
  const staleInput = staleProject.runs.find((run) => run.id === staleInputRun.id)?.inputArtifacts[0];
  if (staleInput?.status !== "missing" || staleInput?.url !== null || staleInput?.missingFile !== true) {
    throw new Error(`Missing input was not marked stale: ${JSON.stringify(staleInput)}`);
  }

  const manualGraphRun = sampleRun("GRAPHDECO-MANUAL-IMPORT-SMOKE-001", "gaussian", "gs-train-worker");
  manualGraphRun.generation.sourceType = "capture-set";
  manualGraphRun.generation.targetOutput = "splat";
  const manualPointCloud = [
    "ply",
    "format ascii 1.0",
    "element vertex 2",
    "property float x",
    "property float y",
    "property float z",
    "end_header",
    "0 0 0",
    "1 0 0",
    "",
  ].join("\n");
  const manualUploadResult = await requestJson(`${apiBase}/projects/smoke/uploads`, {
    method: "POST",
    body: JSON.stringify({
      files: [
        {
          name: "point_cloud.ply",
          type: "application/octet-stream",
          data: Buffer.from(manualPointCloud, "utf8").toString("base64"),
        },
        {
          name: "training_log.json",
          type: "application/json",
          data: Buffer.from(JSON.stringify({ iterations: 7000, psnr: 31.2 }), "utf8").toString("base64"),
        },
      ],
    }),
  });
  const manualPointCloudUpload = manualUploadResult.uploads.find((asset) => asset.name === "point_cloud.ply");
  const manualTrainingLogUpload = manualUploadResult.uploads.find((asset) => asset.name === "training_log.json");
  if (!manualPointCloudUpload?.id || !manualTrainingLogUpload?.id) throw new Error("Manual GraphDECO uploads missing ids.");
  manualGraphRun.inputArtifacts = manualUploadResult.uploads;
  await requestJson(`${apiBase}/projects/smoke/runs`, {
    method: "POST",
    body: JSON.stringify({ run: manualGraphRun }),
  });

  let missingManualPlyRejected = false;
  try {
    await requestJson(`${apiBase}/projects/smoke/runs/${manualGraphRun.id}/artifacts`, {
      method: "POST",
      body: JSON.stringify({
        source: "graphdeco-3dgs-import",
        uploadIds: [manualTrainingLogUpload.id],
      }),
    });
  } catch (error) {
    if (!String(error.message).includes("requires a point_cloud.ply")) throw error;
    missingManualPlyRejected = true;
  }
  if (!missingManualPlyRejected) throw new Error("Manual GraphDECO import without PLY was accepted.");

  const manualImportResult = await requestJson(`${apiBase}/projects/smoke/runs/${manualGraphRun.id}/artifacts`, {
    method: "POST",
    body: JSON.stringify({
      source: "graphdeco-3dgs-import",
      uploadIds: [manualPointCloudUpload.id, manualTrainingLogUpload.id],
    }),
  });
  const manualImportedPly = manualImportResult.run.artifacts.find((artifact) => artifact.name === "point_cloud.ply" && artifact.source === "graphdeco-3dgs");
  if (!manualImportedPly?.url) throw new Error("Manual GraphDECO point_cloud.ply artifact missing.");
  if (manualImportedPly.type !== "point-cloud") throw new Error(`Manual GraphDECO PLY type missing, got ${manualImportedPly.type}.`);
  if (manualImportedPly.status !== "ready") throw new Error(`Manual GraphDECO PLY should be ready, got ${manualImportedPly.status}.`);
  if (!manualImportedPly.importedFromUploadId) throw new Error("Manual GraphDECO PLY provenance upload id missing.");
  const manualImportedLog = manualImportResult.run.artifacts.find((artifact) => artifact.name === "training_log.json" && artifact.source === "graphdeco-3dgs");
  if (manualImportedLog?.type !== "training-log") throw new Error(`Manual GraphDECO log type should be training-log, got ${manualImportedLog?.type}.`);
  const manualImportedText = await fetch(`http://127.0.0.1:${apiPort}${manualImportedPly.url}`).then((response) => response.text());
  if (!manualImportedText.startsWith("ply")) throw new Error("Manual GraphDECO imported PLY content missing.");
  const manualProject = await requestJson(`${apiBase}/projects/smoke`);
  if (!manualProject.uploads.some((asset) => asset.id === manualPointCloudUpload.id)) throw new Error("Manual GraphDECO import removed source upload.");
  if (
    !manualProject.artifactIndex.some(
      (artifact) =>
        artifact.runId === manualGraphRun.id &&
        artifact.name === "point_cloud.ply" &&
        artifact.source === "graphdeco-3dgs" &&
        artifact.status === "ready",
    )
  ) {
    throw new Error("Manual GraphDECO imported PLY was not indexed.");
  }
  const manualSupersplatResult = await requestJson(`${apiBase}/projects/smoke/runs/${manualGraphRun.id}/jobs/splat-package-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: manualImportResult.run, adapterId: "supersplat" }),
  });
  if (!manualSupersplatResult.run.artifacts.some((artifact) => artifact.name === "viewer_manifest.json")) {
    throw new Error("Manual GraphDECO import did not feed SuperSplat packaging.");
  }
  const manualQaResult = await requestJson(`${apiBase}/projects/smoke/runs/${manualGraphRun.id}/jobs/asset-validator-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: manualSupersplatResult.run, adapterId: "qa-light" }),
  });
  if (!manualQaResult.run.artifacts.some((artifact) => artifact.name === "validation_report.json")) {
    throw new Error("Manual GraphDECO import did not feed QA.");
  }

  const pathGraphRun = sampleRun("GRAPHDECO-PATH-IMPORT-SMOKE-001", "gaussian", "gs-train-worker");
  const graphdecoSourceRoot = join(artifactRoot, "_graphdeco-source", "model");
  const graphdecoIterationRoot = join(graphdecoSourceRoot, "point_cloud", "iteration_7000");
  await mkdir(graphdecoIterationRoot, { recursive: true });
  await writeFile(join(graphdecoIterationRoot, "point_cloud.ply"), manualPointCloud);
  await writeFile(join(graphdecoSourceRoot, "training_log.json"), JSON.stringify({ iterations: 7000, mode: "path-import" }, null, 2));
  await requestJson(`${apiBase}/projects/smoke/runs`, {
    method: "POST",
    body: JSON.stringify({ run: pathGraphRun }),
  });
  const pathImportResult = await requestJson(`${apiBase}/projects/smoke/runs/${pathGraphRun.id}/artifacts`, {
    method: "POST",
    body: JSON.stringify({
      source: "graphdeco-3dgs-import",
      graphdecoOutputPath: graphdecoSourceRoot,
    }),
  });
  const pathImportedPly = pathImportResult.run.artifacts.find((artifact) => artifact.name === "point_cloud.ply" && artifact.source === "graphdeco-3dgs");
  if (!pathImportedPly?.url) throw new Error("Path GraphDECO point_cloud.ply artifact missing.");
  if (!pathImportedPly.importedFromLocalPath?.includes("iteration_7000")) throw new Error("Path GraphDECO import did not record source iteration path.");
  const pathImportedLog = pathImportResult.run.artifacts.find((artifact) => artifact.name === "training_log.json" && artifact.source === "graphdeco-3dgs");
  if (pathImportedLog?.type !== "training-log") throw new Error(`Path GraphDECO log type should be training-log, got ${pathImportedLog?.type}.`);
  const pathImportedText = await fetch(`http://127.0.0.1:${apiPort}${pathImportedPly.url}`).then((response) => response.text());
  if (!pathImportedText.startsWith("ply")) throw new Error("Path GraphDECO imported PLY content missing.");

  const disallowedGraphdecoRoot = join(tempRoot, "outside-graphdeco");
  await mkdir(disallowedGraphdecoRoot, { recursive: true });
  await writeFile(join(disallowedGraphdecoRoot, "point_cloud.ply"), manualPointCloud);
  let disallowedPathRejected = false;
  try {
    await requestJson(`${apiBase}/projects/smoke/runs/${pathGraphRun.id}/artifacts`, {
      method: "POST",
      body: JSON.stringify({
        source: "graphdeco-3dgs-import",
        localPaths: [join(disallowedGraphdecoRoot, "point_cloud.ply")],
      }),
    });
  } catch (error) {
    if (!String(error.message).includes("outside allowed roots")) throw error;
    disallowedPathRejected = true;
  }
  if (!disallowedPathRejected) throw new Error("Disallowed local GraphDECO path import was accepted.");

  const qaRun = sampleRun("QA-SMOKE-001", "optimize", "asset-validator-worker");
  const qaResult = await requestJson(`${apiBase}/projects/smoke/runs/${qaRun.id}/jobs/asset-validator-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: qaRun, adapterId: "qa-light" }),
  });
  if (qaResult.adapterJob.status !== "done") throw new Error("qa-light did not finish.");
  if (!qaResult.adapterJob.artifacts.some((artifact) => artifact.name === "validation_report.json")) throw new Error("QA report missing.");

  const graphRun = sampleRun("GRAPHDECO-SMOKE-001", "gaussian", "gs-train-worker");
  graphRun.generation.sourceType = "capture-set";
  graphRun.generation.targetOutput = "splat";
  graphRun.inputArtifacts = [{ name: "posed_dataset.zip", type: "dataset", size: 1024, status: "ready", source: "smoke-test" }];
  const graphResult = await requestJson(`${apiBase}/projects/smoke/runs/${graphRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: graphRun, adapterId: "graphdeco-3dgs" }),
  });
  if (graphResult.adapterJob.status !== "review") throw new Error(`graphdeco-3dgs should return review plan locally, got ${graphResult.adapterJob.status}.`);
  const graphPlanArtifact = graphResult.adapterJob.artifacts.find((artifact) => artifact.name === "adapter_plan.json");
  if (!graphPlanArtifact?.path) throw new Error("GraphDECO adapter plan missing.");
  const graphPlan = JSON.parse(await readFile(graphPlanArtifact.path, "utf8"));
  if (graphPlan.officialReference !== "https://github.com/graphdeco-inria/gaussian-splatting") throw new Error("GraphDECO official reference missing from plan.");
  if (!graphPlan.outputs?.some((output) => output.includes("point_cloud.ply"))) throw new Error("GraphDECO plan must describe point_cloud.ply output.");
  if (!graphPlan.officialCommands?.some((command) => command.includes("train.py -s"))) throw new Error("GraphDECO train.py command missing from plan.");

  const supersplatRun = sampleRun("SUPERSPLAT-SMOKE-001", "gaussian", "splat-package-worker");
  supersplatRun.inputArtifacts = [{ name: "point_cloud.ply", type: "point-cloud", size: 2048, status: "ready", source: "graphdeco-3dgs" }];
  const supersplatResult = await requestJson(`${apiBase}/projects/smoke/runs/${supersplatRun.id}/jobs/splat-package-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: supersplatRun, adapterId: "supersplat" }),
  });
  if (supersplatResult.adapterJob.status !== "done") throw new Error("supersplat did not finish.");
  const viewerManifestArtifact = supersplatResult.adapterJob.artifacts.find((artifact) => artifact.name === "viewer_manifest.json");
  if (!viewerManifestArtifact?.path) throw new Error("SuperSplat viewer manifest missing.");
  const viewerManifest = JSON.parse(await readFile(viewerManifestArtifact.path, "utf8"));
  if (!viewerManifest.acceptedInputs?.includes("point_cloud.ply")) throw new Error("SuperSplat manifest should accept GraphDECO point_cloud.ply.");

  await stopProcess(api);
  api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: wrapperBase,
    GRAPHDECO_3DGS_API_URL: graphdecoBase,
    GRAPHDECO_3DGS_MAX_DOWNLOAD_BYTES: "32",
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);
  const graphdecoRuntime = await requestJson(`${apiBase}/toolchains`);
  const configuredGraphdeco = graphdecoRuntime.adapters.find((adapter) => adapter.id === "graphdeco-3dgs");
  if (configuredGraphdeco?.status !== "ready") throw new Error(`Expected configured graphdeco-3dgs ready, got ${configuredGraphdeco?.status}.`);
  if (configuredGraphdeco?.integrationLevel !== "external GraphDECO CUDA worker configured") {
    throw new Error(`Expected configured GraphDECO integration level, got ${configuredGraphdeco?.integrationLevel}.`);
  }
  const configuredGraphRun = sampleRun("GRAPHDECO-CONFIGURED-SMOKE-001", "gaussian", "gs-train-worker");
  configuredGraphRun.generation.sourceType = "capture-set";
  configuredGraphRun.generation.targetOutput = "splat";
  configuredGraphRun.inputArtifacts = [{ name: "posed_dataset.zip", type: "dataset", size: 2048, status: "ready", source: "smoke-test" }];
  const configuredGraphResult = await requestJson(`${apiBase}/projects/smoke/runs/${configuredGraphRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: configuredGraphRun, adapterId: "graphdeco-3dgs" }),
  });
  if (configuredGraphResult.adapterJob.status !== "done") throw new Error(`configured graphdeco-3dgs should finish, got ${configuredGraphResult.adapterJob.status}.`);
  const pointCloudArtifact = configuredGraphResult.run.artifacts.find((artifact) => artifact.name === "point_cloud.ply");
  if (!pointCloudArtifact?.url) throw new Error("Configured GraphDECO point_cloud.ply artifact missing.");
  if (pointCloudArtifact.type !== "point-cloud") throw new Error(`Configured GraphDECO artifact type missing, got ${pointCloudArtifact.type}.`);
  if (pointCloudArtifact.status !== "ready") throw new Error(`Configured GraphDECO artifact should be ready, got ${pointCloudArtifact.status}.`);
  const pointCloudText = await fetch(`http://127.0.0.1:${apiPort}${pointCloudArtifact.url}`).then((response) => response.text());
  if (!pointCloudText.startsWith("ply")) throw new Error("Configured GraphDECO PLY content missing.");
  const trainingLogArtifact = configuredGraphResult.run.artifacts.find((artifact) => artifact.name === "training_log.json");
  if (!trainingLogArtifact?.url) throw new Error("Configured GraphDECO training_log.json artifact missing.");

  const unsafeGraphRun = sampleRun("GRAPHDECO-UNSAFE-SMOKE-001", "gaussian", "gs-train-worker");
  unsafeGraphRun.inputArtifacts = [{ name: "unsafe-graph.zip", type: "dataset", size: 2048, status: "ready", source: "smoke-test" }];
  const unsafeGraphResult = await requestJson(`${apiBase}/projects/smoke/runs/${unsafeGraphRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: unsafeGraphRun, adapterId: "graphdeco-3dgs" }),
  });
  const unsafePointCloud = unsafeGraphResult.run.artifacts.find((artifact) => artifact.name === "point_cloud.ply");
  if (!unsafePointCloud?.path?.includes("/graphdeco-3dgs/point_cloud.ply")) {
    throw new Error(`Unsafe GraphDECO point cloud name was not sanitized: ${unsafePointCloud?.path}`);
  }
  if (unsafePointCloud.path.includes("..")) throw new Error(`Unsafe GraphDECO artifact path contains traversal: ${unsafePointCloud.path}`);
  const unsafeTrainingLog = unsafeGraphResult.run.artifacts.find((artifact) => artifact.name === "training_log.json");
  if (!unsafeTrainingLog?.path?.includes("/graphdeco-3dgs/training_log.json")) {
    throw new Error(`Unsafe GraphDECO training log name was not sanitized: ${unsafeTrainingLog?.path}`);
  }

  const errorGraphRun = sampleRun("GRAPHDECO-ERROR-SMOKE-001", "gaussian", "gs-train-worker");
  const errorGraphResult = await requestJson(`${apiBase}/projects/smoke/runs/${errorGraphRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: errorGraphRun, adapterId: "graphdeco-3dgs" }),
  });
  if (errorGraphResult.adapterJob.status !== "review") throw new Error("GraphDECO worker failure should return review adapter job.");
  const errorGraphPlan = errorGraphResult.run.artifacts.find((artifact) => artifact.name === "adapter_plan.json");
  if (!errorGraphPlan?.url) throw new Error("GraphDECO worker failure adapter plan missing.");
  if (errorGraphResult.run.artifacts.some((artifact) => artifact.name === "point_cloud.ply" && artifact.status === "ready")) {
    throw new Error("GraphDECO worker failure produced a ready point cloud.");
  }

  const missingPlyGraphRun = sampleRun("GRAPHDECO-MISSING-PLY-SMOKE-001", "gaussian", "gs-train-worker");
  const missingPlyGraphResult = await requestJson(`${apiBase}/projects/smoke/runs/${missingPlyGraphRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: missingPlyGraphRun, adapterId: "graphdeco-3dgs" }),
  });
  if (missingPlyGraphResult.adapterJob.status !== "review") throw new Error("GraphDECO done response without PLY should stay review.");
  if (missingPlyGraphResult.run.artifacts.some((artifact) => artifact.name === "point_cloud.ply" && artifact.status === "ready")) {
    throw new Error("GraphDECO missing-PLY response produced a ready point cloud.");
  }

  const urlOnlyGraphRun = sampleRun("GRAPHDECO-URL-ONLY-SMOKE-001", "gaussian", "gs-train-worker");
  const urlOnlyGraphResult = await requestJson(`${apiBase}/projects/smoke/runs/${urlOnlyGraphRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: urlOnlyGraphRun, adapterId: "graphdeco-3dgs" }),
  });
  if (urlOnlyGraphResult.adapterJob.status !== "review") throw new Error("GraphDECO URL-only PLY should stay review until locally stored.");
  const urlOnlyPointCloud = urlOnlyGraphResult.run.artifacts.find((artifact) => artifact.name === "point_cloud.ply");
  if (urlOnlyPointCloud?.status === "ready") throw new Error("GraphDECO URL-only point cloud was marked ready.");
  if (urlOnlyPointCloud?.path) throw new Error("GraphDECO URL-only point cloud should not have a local path.");

  const crossOriginDownloadRun = sampleRun("GRAPHDECO-CROSS-ORIGIN-DOWNLOAD-SMOKE-001", "gaussian", "gs-train-worker");
  const crossOriginDownloadResult = await requestJson(`${apiBase}/projects/smoke/runs/${crossOriginDownloadRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: crossOriginDownloadRun, adapterId: "graphdeco-3dgs" }),
  });
  if (crossOriginDownloadResult.adapterJob.status !== "review") throw new Error("GraphDECO cross-origin download should stay review.");
  if (crossOriginDownloadResult.run.artifacts.some((artifact) => artifact.name === "point_cloud.ply" && artifact.status === "ready")) {
    throw new Error("GraphDECO cross-origin download produced a ready point cloud.");
  }

  const oversizeDownloadRun = sampleRun("GRAPHDECO-OVERSIZE-DOWNLOAD-SMOKE-001", "gaussian", "gs-train-worker");
  const oversizeDownloadResult = await requestJson(`${apiBase}/projects/smoke/runs/${oversizeDownloadRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: oversizeDownloadRun, adapterId: "graphdeco-3dgs" }),
  });
  if (oversizeDownloadResult.adapterJob.status !== "review") throw new Error("GraphDECO oversize download should stay review.");
  if (oversizeDownloadResult.run.artifacts.some((artifact) => artifact.name === "point_cloud.ply" && artifact.status === "ready")) {
    throw new Error("GraphDECO oversize download produced a ready point cloud.");
  }

  await stopProcess(api);
  api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: wrapperBase,
    GRAPHDECO_3DGS_API_URL: graphdecoWorkerBase,
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);
  const scaffoldGraphRun = sampleRun("GRAPHDECO-WORKER-SCAFFOLD-SMOKE-001", "gaussian", "gs-train-worker");
  scaffoldGraphRun.inputArtifacts = [{ name: "posed_dataset.zip", type: "dataset", size: 2048, status: "ready", source: "smoke-test" }];
  const scaffoldGraphResult = await requestJson(`${apiBase}/projects/smoke/runs/${scaffoldGraphRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: scaffoldGraphRun, adapterId: "graphdeco-3dgs" }),
  });
  if (scaffoldGraphResult.adapterJob.status !== "done") {
    throw new Error(`GraphDECO worker scaffold should finish through downloaded artifact, got ${scaffoldGraphResult.adapterJob.status}.`);
  }
  const scaffoldPointCloud = scaffoldGraphResult.run.artifacts.find((artifact) => artifact.name === "point_cloud.ply");
  if (!scaffoldPointCloud?.path || !scaffoldPointCloud?.url) throw new Error("GraphDECO worker scaffold PLY was not downloaded into local artifacts.");
  const scaffoldPointCloudText = await fetch(`http://127.0.0.1:${apiPort}${scaffoldPointCloud.url}`).then((response) => response.text());
  if (!scaffoldPointCloudText.startsWith("ply")) throw new Error("GraphDECO worker scaffold downloaded PLY content missing.");
  const scaffoldLog = scaffoldGraphResult.run.artifacts.find((artifact) => artifact.name === "training_log.json");
  if (scaffoldLog?.type !== "training-log") throw new Error(`GraphDECO worker scaffold training log type missing, got ${scaffoldLog?.type}.`);

  await stopProcess(api);
  api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: wrapperBase,
    GRAPHDECO_3DGS_API_URL: "not a url",
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);
  const malformedGraphRun = sampleRun("GRAPHDECO-MALFORMED-URL-SMOKE-001", "gaussian", "gs-train-worker");
  const malformedGraphResult = await requestJson(`${apiBase}/projects/smoke/runs/${malformedGraphRun.id}/jobs/gs-train-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: malformedGraphRun, adapterId: "graphdeco-3dgs" }),
  });
  if (malformedGraphResult.adapterJob.status !== "review") throw new Error("Malformed GraphDECO URL should return review adapter job.");
  const malformedGraphPlan = malformedGraphResult.run.artifacts.find((artifact) => artifact.name === "adapter_plan.json");
  if (!malformedGraphPlan?.url) throw new Error("Malformed GraphDECO URL adapter plan missing.");
  if (malformedGraphPlan.status !== "draft") throw new Error(`Malformed GraphDECO URL plan should stay draft, got ${malformedGraphPlan.status}.`);

  await stopProcess(api);
  api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: wrapperBase,
    GRAPHDECO_3DGS_API_URL: "",
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);

  const hyRun = sampleRun("HY-SMOKE-001", "image3d", "image-to-3d-worker");
  const hyResult = await requestJson(`${apiBase}/projects/smoke/runs/${hyRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: hyRun, adapterId: "hunyuan3d" }),
  });
  if (hyResult.adapterJob.status !== "done") throw new Error("hunyuan3d wrapper did not finish.");
  const objUrl = hyResult.adapterJob.artifacts.find((artifact) => artifact.name === "hunyuan_stub_mesh.obj")?.url;
  if (!objUrl) throw new Error("Hunyuan stub OBJ URL missing.");
  const hyStubArtifact = hyResult.run.artifacts.find((artifact) => artifact.name === "hunyuan_stub_mesh.obj");
  if (hyStubArtifact?.status !== "review") throw new Error(`Hunyuan wrapper stub should be review, got ${hyStubArtifact?.status}.`);
  if (hyStubArtifact?.type !== "local-fallback-mesh") throw new Error(`Hunyuan wrapper stub type should be local-fallback-mesh, got ${hyStubArtifact?.type}.`);
  const objText = await fetch(objUrl).then((response) => response.text());
  if (!objText.includes("# generation mode detail")) throw new Error("Hunyuan generation metadata missing from OBJ.");

  const localRun = sampleRun("LOCAL-SMOKE-001", "image3d", "image-to-3d-worker");
  localRun.generation.brief = "round ceramic teapot with blue floral pattern";
  const localResult = await requestJson(`${apiBase}/projects/smoke/runs/${localRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: localRun, adapterId: "local-primitive" }),
  });
  if (localResult.adapterJob.status !== "done") throw new Error("local-primitive did not finish.");
  const localObj = localResult.run.artifacts.find((artifact) => artifact.name === "local_prompt_model.obj");
  if (!localObj?.url) throw new Error("Local primitive OBJ URL missing.");
  if (localObj.status !== "review") throw new Error(`Local primitive fallback should be review, got ${localObj.status}.`);
  if (localObj.type !== "local-fallback-mesh") throw new Error(`Local primitive fallback type missing, got ${localObj.type}.`);
  const localObjText = await fetch(`http://127.0.0.1:${apiPort}${localObj.url}`).then((response) => response.text());
  if (!localObjText.includes("Generated by 3D Construction Platform local primitive adapter")) throw new Error("Local primitive OBJ content missing.");

  const reliefRun = sampleRun("RELIEF-SMOKE-001", "image3d", "image-to-3d-worker");
  await requestJson(`${apiBase}/projects/smoke/runs`, {
    method: "POST",
    body: JSON.stringify({ run: reliefRun }),
  });
  const reliefObj = [
    "# Generated by browser relief smoke",
    "o relief_smoke",
    "v 0 0 0",
    "v 1 0 0",
    "v 0 1 0",
    "f 1 2 3",
    "",
  ].join("\n");
  const reliefStore = await requestJson(`${apiBase}/projects/smoke/runs/${reliefRun.id}/artifacts`, {
    method: "POST",
    body: JSON.stringify({
      source: "browser-relief",
      files: [
        {
          name: "image_relief_model.obj",
          type: "text/plain",
          data: Buffer.from(reliefObj, "utf8").toString("base64"),
        },
      ],
    }),
  });
  const reliefArtifact = reliefStore.run.artifacts.find((artifact) => artifact.name === "image_relief_model.obj");
  if (!reliefArtifact?.url) throw new Error("Browser relief artifact URL missing.");
  if (reliefArtifact.status !== "review") throw new Error(`Browser relief fallback should be review, got ${reliefArtifact.status}.`);
  if (reliefArtifact.type !== "local-fallback-mesh") throw new Error(`Browser relief fallback type missing, got ${reliefArtifact.type}.`);
  const reliefText = await fetch(`http://127.0.0.1:${apiPort}${reliefArtifact.url}`).then((response) => response.text());
  if (!reliefText.includes("relief_smoke")) throw new Error("Browser relief artifact content missing.");

  await stopProcess(api);
  api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: officialBase,
    HUNYUAN3D_API_MODE: "official-sync",
    HUNYUAN3D_FORCE_QUALITY: "detail",
    GRAPHDECO_3DGS_API_URL: "",
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);
  const officialSyncRuntime = await requestJson(`${apiBase}/toolchains`);
  if (officialSyncRuntime.adapters.find((adapter) => adapter.id === "hunyuan3d")?.apiMode !== "official-sync") {
    throw new Error("Expected Hunyuan apiMode official-sync.");
  }
  const officialSyncRun = sampleRun("HY-OFFICIAL-SYNC-001", "image3d", "image-to-3d-worker");
  officialSyncRun.inputArtifacts = [
    {
      name: "official-smoke.png",
      type: "image/png",
      size: 16,
      status: "ready",
      data: Buffer.from("fake png bytes", "utf8").toString("base64"),
    },
  ];
  const officialSyncResult = await requestJson(`${apiBase}/projects/smoke/runs/${officialSyncRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: officialSyncRun, adapterId: "hunyuan3d" }),
  });
  const officialSyncArtifact = officialSyncResult.run.artifacts.find((artifact) => artifact.name === "official_sync_result.glb");
  if (!officialSyncArtifact?.url) throw new Error("Official sync GLB artifact missing.");
  if (officialSyncArtifact.type !== "mesh-glb") throw new Error(`Official sync artifact type missing, got ${officialSyncArtifact.type}.`);
  const officialSyncRequest = officialRequests.find((entry) => entry.body.inputName === "official-smoke.png");
  if (officialSyncRequest?.body.num_inference_steps !== 50) {
    throw new Error(`Official sync detail steps missing, got ${officialSyncRequest?.body.num_inference_steps}.`);
  }
  if (officialSyncRequest?.body.octree_resolution !== 380) {
    throw new Error(`Official sync detail octree missing, got ${officialSyncRequest?.body.octree_resolution}.`);
  }
  const officialSyncManifest = officialSyncResult.run.artifacts.find((artifact) => artifact.name === "hunyuan_response.json");
  const officialSyncManifestText = await fetch(`http://127.0.0.1:${apiPort}${officialSyncManifest.url}`).then((response) => response.text());
  if (!officialSyncManifestText.includes("\"qualityProfile\": \"detail\"")) throw new Error("Official sync manifest lacks detail quality profile.");
  if (!officialSyncManifestText.includes("\"num_inference_steps\": 50")) throw new Error("Official sync manifest lacks inference step diagnostics.");

  const officialTextureRun = sampleRun("HY-OFFICIAL-TEXTURE-001", "image3d", "image-to-3d-worker");
  officialTextureRun.generation.mode = "texture";
  officialTextureRun.config = { generationMode: "texture" };
  officialTextureRun.inputArtifacts = [
    {
      name: "official-texture.png",
      type: "image/png",
      size: 16,
      status: "ready",
      data: Buffer.from("fake png bytes", "utf8").toString("base64"),
    },
  ];
  const officialTextureResult = await requestJson(`${apiBase}/projects/smoke/runs/${officialTextureRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: officialTextureRun, adapterId: "hunyuan3d" }),
  });
  const officialTextureRequest = officialRequests.find((entry) => entry.body.inputName === "official-texture.png");
  if (officialTextureRequest?.body.texture !== true) throw new Error("Official texture request did not enable texture.");
  if (officialTextureRequest?.body.type !== "glb") throw new Error(`Official texture output must be GLB, got ${officialTextureRequest?.body.type}.`);
  if (officialTextureRequest?.body.face_count !== 40000) {
    throw new Error(`Official texture face budget missing, got ${officialTextureRequest?.body.face_count}.`);
  }
  const officialTextureArtifact = officialTextureResult.run.artifacts.find((artifact) => artifact.name === "official_sync_result.glb");
  if (!officialTextureArtifact?.url || officialTextureArtifact.texture !== true) {
    throw new Error("Official textured GLB artifact metadata missing.");
  }
  if (officialTextureArtifact.materialMode !== "hunyuan3d-paint") {
    throw new Error(`Official textured GLB material mode missing, got ${officialTextureArtifact.materialMode}.`);
  }
  const officialTextureManifest = officialTextureResult.run.artifacts.find((artifact) => artifact.name === "hunyuan_response.json");
  const officialTextureManifestText = await fetch(`http://127.0.0.1:${apiPort}${officialTextureManifest.url}`).then((response) => response.text());
  if (!officialTextureManifestText.includes("\"texture\": true")) throw new Error("Official texture manifest does not record texture=true.");
  if (!officialTextureManifestText.includes("\"qualityProfile\": \"texture\"")) {
    throw new Error("Official texture manifest lacks texture quality profile.");
  }

  const forcedQualityRun = sampleRun("HY-OFFICIAL-FORCED-QUALITY-001", "image3d", "image-to-3d-worker");
  forcedQualityRun.generation.mode = "balanced";
  forcedQualityRun.inputArtifacts = [
    {
      name: "forced-balanced.png",
      type: "image/png",
      size: 16,
      status: "ready",
      data: Buffer.from("fake png bytes", "utf8").toString("base64"),
    },
  ];
  const forcedQualityResult = await requestJson(`${apiBase}/projects/smoke/runs/${forcedQualityRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: forcedQualityRun, adapterId: "hunyuan3d" }),
  });
  const forcedQualityRequest = officialRequests.find((entry) => entry.body.inputName === "forced-balanced.png");
  if (forcedQualityRequest?.body.num_inference_steps !== 50 || forcedQualityRequest?.body.octree_resolution !== 380) {
    throw new Error(`Forced quality did not override balanced mode: ${JSON.stringify(forcedQualityRequest?.body)}`);
  }
  const forcedQualityManifest = forcedQualityResult.run.artifacts.find((artifact) => artifact.name === "hunyuan_response.json");
  const forcedQualityManifestText = await fetch(`http://127.0.0.1:${apiPort}${forcedQualityManifest.url}`).then((response) => response.text());
  if (!forcedQualityManifestText.includes("\"qualitySource\": \"env:HUNYUAN3D_FORCE_QUALITY\"")) {
    throw new Error("Forced quality manifest lacks quality source diagnostics.");
  }

  const unsafeNameRun = sampleRun("HY-OFFICIAL-UNSAFE-NAME-001", "image3d", "image-to-3d-worker");
  unsafeNameRun.inputArtifacts = [
    {
      name: "unsafe-name.png",
      type: "image/png",
      size: 16,
      status: "ready",
      data: Buffer.from("fake png bytes", "utf8").toString("base64"),
    },
  ];
  const unsafeNameResult = await requestJson(`${apiBase}/projects/smoke/runs/${unsafeNameRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: unsafeNameRun, adapterId: "hunyuan3d" }),
  });
  const unsafeNameArtifact = unsafeNameResult.run.artifacts.find((artifact) => artifact.name === "official_sync_result.glb");
  if (!unsafeNameArtifact?.path?.includes("/hunyuan3d/official_sync_result.glb")) {
    throw new Error(`Unsafe official file name was not sanitized: ${unsafeNameArtifact?.path}`);
  }

  const officialErrorRun = sampleRun("HY-OFFICIAL-ERROR-001", "image3d", "image-to-3d-worker");
  officialErrorRun.inputArtifacts = [
    {
      name: "force-error.png",
      type: "image/png",
      size: 16,
      status: "ready",
      data: Buffer.from("fake png bytes that should be redacted", "utf8").toString("base64"),
    },
  ];
  const officialErrorResult = await requestJson(`${apiBase}/projects/smoke/runs/${officialErrorRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: officialErrorRun, adapterId: "hunyuan3d" }),
  });
  if (officialErrorResult.adapterJob.status !== "review") throw new Error("Official error should return review adapter job.");
  const errorPlan = officialErrorResult.run.artifacts.find((artifact) => artifact.name === "adapter_plan.json");
  if (!errorPlan?.url) throw new Error("Official error adapter plan missing.");
  const errorPlanText = await fetch(`http://127.0.0.1:${apiPort}${errorPlan.url}`).then((response) => response.text());
  if (!errorPlanText.includes("[base64 image")) throw new Error("Official error plan did not redact image base64.");
  if (errorPlanText.includes("fake png bytes")) throw new Error("Official error plan leaked image bytes.");
  const failureEvidence = officialErrorResult.run.artifacts.find((artifact) => artifact.name === "hunyuan_failure_evidence.json");
  if (!failureEvidence?.url) throw new Error("Official error failure evidence missing.");
  const failureEvidenceText = await fetch(`http://127.0.0.1:${apiPort}${failureEvidence.url}`).then((response) => response.text());
  if (!failureEvidenceText.includes("\"qualityProfile\": \"detail\"")) throw new Error("Failure evidence lacks quality profile.");

  await stopProcess(api);
  api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: officialBase,
    HUNYUAN3D_API_MODE: "official-async",
    GRAPHDECO_3DGS_API_URL: "",
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);
  const officialAsyncRuntime = await requestJson(`${apiBase}/toolchains`);
  if (officialAsyncRuntime.adapters.find((adapter) => adapter.id === "hunyuan3d")?.apiMode !== "official-async") {
    throw new Error("Expected Hunyuan apiMode official-async.");
  }
  const officialAsyncRun = sampleRun("HY-OFFICIAL-ASYNC-001", "image3d", "image-to-3d-worker");
  officialAsyncRun.inputArtifacts = officialSyncRun.inputArtifacts;
  const officialAsyncResult = await requestJson(`${apiBase}/projects/smoke/runs/${officialAsyncRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: officialAsyncRun, adapterId: "hunyuan3d" }),
  });
  const officialAsyncArtifact = officialAsyncResult.run.artifacts.find((artifact) => artifact.name === "official_async_result.glb");
  if (!officialAsyncArtifact?.url) throw new Error("Official async GLB artifact missing.");
  if (officialAsyncArtifact.type !== "mesh-glb") throw new Error(`Official async artifact type missing, got ${officialAsyncArtifact.type}.`);

  const officialAsyncDoneRun = sampleRun("HY-OFFICIAL-ASYNC-DONE-001", "image3d", "image-to-3d-worker");
  officialAsyncDoneRun.inputArtifacts = [
    {
      name: "async-done.png",
      type: "image/png",
      size: 16,
      status: "ready",
      data: Buffer.from("fake png bytes", "utf8").toString("base64"),
    },
  ];
  const officialAsyncDoneResult = await requestJson(`${apiBase}/projects/smoke/runs/${officialAsyncDoneRun.id}/jobs/image-to-3d-worker/execute`, {
    method: "POST",
    body: JSON.stringify({ run: officialAsyncDoneRun, adapterId: "hunyuan3d" }),
  });
  const officialAsyncDoneArtifact = officialAsyncDoneResult.run.artifacts.find((artifact) => artifact.name === "official_async_done_result.glb");
  if (!officialAsyncDoneArtifact?.url) throw new Error("Official async done GLB artifact missing.");

  await stopProcess(api);
  api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: wrapperBase,
    GRAPHDECO_3DGS_API_URL: "",
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);

  const persisted = await requestJson(`${apiBase}/projects/smoke`);
  if (!persisted.runs.some((run) => run.id === "HY-SMOKE-001")) throw new Error("Persisted Hunyuan run missing after restart.");
  if (!persisted.runs.some((run) => run.id === "HY-OFFICIAL-SYNC-001")) throw new Error("Persisted official sync run missing after restart.");
  if (!persisted.runs.some((run) => run.id === "HY-OFFICIAL-ASYNC-001")) throw new Error("Persisted official async run missing after restart.");
  if (!Array.isArray(persisted.artifactIndex) || persisted.artifactIndex.length === 0) throw new Error("Artifact index was not persisted.");

  const deleteProjectId = "delete-smoke";
  const deleteRun = sampleRun("DELETE-RUN-001", "image3d", "image-to-3d-worker");
  await requestJson(`${apiBase}/projects/${deleteProjectId}/runs`, {
    method: "POST",
    body: JSON.stringify({ run: deleteRun }),
  });
  await requestJson(`${apiBase}/projects/${deleteProjectId}/runs/${deleteRun.id}/artifacts`, {
    method: "POST",
    body: JSON.stringify({
      source: "smoke-delete",
      files: [
        {
          name: "delete_run_model.obj",
          type: "text/plain",
          data: Buffer.from("o delete_run_model\nv 0 0 0\n", "utf8").toString("base64"),
        },
      ],
    }),
  });
  let deleteProject = await requestJson(`${apiBase}/projects/${deleteProjectId}`);
  if (!deleteProject.runs.some((run) => run.id === deleteRun.id)) throw new Error("Delete smoke run was not created.");
  if (!deleteProject.artifactIndex.some((artifact) => artifact.runId === deleteRun.id)) throw new Error("Delete smoke artifact was not indexed.");

  const deleteSingleResult = await requestJson(`${apiBase}/projects/${deleteProjectId}/runs/${deleteRun.id}`, { method: "DELETE" });
  if (deleteSingleResult.project.runs.some((run) => run.id === deleteRun.id)) throw new Error("Deleted run remained in DELETE response.");
  if (deleteSingleResult.project.artifactIndex.some((artifact) => artifact.runId === deleteRun.id)) throw new Error("Deleted run artifacts remained in DELETE response artifactIndex.");
  deleteProject = await requestJson(`${apiBase}/projects/${deleteProjectId}`);
  if (deleteProject.runs.some((run) => run.id === deleteRun.id)) throw new Error("Deleted run returned from persisted project.");
  if (deleteProject.artifactIndex.some((artifact) => artifact.runId === deleteRun.id)) throw new Error("Deleted run artifactIndex entry returned from persisted project.");

  const bulkRunA = sampleRun("DELETE-BULK-001", "image3d", "image-to-3d-worker");
  const bulkRunB = sampleRun("DELETE-BULK-002", "optimize", "asset-validator-worker");
  await requestJson(`${apiBase}/projects/${deleteProjectId}/runs`, {
    method: "POST",
    body: JSON.stringify({ run: bulkRunA }),
  });
  await requestJson(`${apiBase}/projects/${deleteProjectId}/runs`, {
    method: "POST",
    body: JSON.stringify({ run: bulkRunB }),
  });
  await requestJson(`${apiBase}/projects/${deleteProjectId}/runs/${bulkRunA.id}/artifacts`, {
    method: "POST",
    body: JSON.stringify({
      source: "smoke-delete",
      files: [
        {
          name: "delete_bulk_model.obj",
          type: "text/plain",
          data: Buffer.from("o delete_bulk_model\nv 0 0 0\n", "utf8").toString("base64"),
        },
      ],
    }),
  });
  const deleteAllResult = await requestJson(`${apiBase}/projects/${deleteProjectId}/runs`, { method: "DELETE" });
  if (deleteAllResult.project.runs.length !== 0) throw new Error("Bulk delete response still has runs.");
  if (deleteAllResult.project.activeRunId !== null) throw new Error("Bulk delete did not clear activeRunId.");
  if (deleteAllResult.project.artifactIndex.some((artifact) => artifact.runId)) throw new Error("Bulk delete response still has run artifacts.");
  deleteProject = await requestJson(`${apiBase}/projects/${deleteProjectId}`);
  if (deleteProject.runs.length !== 0) throw new Error("Bulk-deleted runs returned from persisted project.");
  if (deleteProject.activeRunId !== null) throw new Error("Bulk-deleted project activeRunId returned from persisted project.");
  if (deleteProject.artifactIndex.some((artifact) => artifact.runId)) throw new Error("Bulk-deleted run artifactIndex entries returned from persisted project.");

  await stopProcess(api);
  api = startProcess(["server/platform-api.mjs", String(apiPort)], {
    HUNYUAN3D_API_URL: wrapperBase,
    GRAPHDECO_3DGS_API_URL: "",
    PLATFORM_API_STORE_FILE: storeFile,
    ARTIFACT_ROOT: artifactRoot,
  });
  await waitForJson(`${apiBase}/health`);
  const deleteProjectAfterRestart = await requestJson(`${apiBase}/projects/${deleteProjectId}`);
  if (deleteProjectAfterRestart.runs.length !== 0) throw new Error("Deleted runs revived after restart.");
  if (deleteProjectAfterRestart.activeRunId !== null) throw new Error("Deleted project activeRunId revived after restart.");
  if (deleteProjectAfterRestart.artifactIndex.some((artifact) => artifact.runId)) throw new Error("Deleted run artifactIndex entries revived after restart.");

  console.log("smoke-test ok");
}

try {
  await main();
} finally {
  for (const child of children) {
    if (!child.killed) child.kill("SIGINT");
  }
  for (const server of servers) {
    await new Promise((resolve) => server.close(resolve));
  }
  await rm(tempRoot, { recursive: true, force: true });
}
