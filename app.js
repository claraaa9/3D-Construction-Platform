const workflows = {
  scan: {
    title: "传统拍照扫描重建",
    lead: "上传多视角照片，估计拍摄位置与深度，再生成点云、网格和贴图。",
    previewTitle: "相机位姿与点云重建",
    sources: [
      ["multi-photo", "多视角照片"],
      ["video-frames", "视频抽帧"],
      ["depth-assisted", "照片 + 深度先验"],
    ],
    defaults: { sourceType: "multi-photo", photoCount: 80, overlap: 72, gpuMemory: 12, qualityTarget: 78, targetOutput: "web" },
    recommendation: "先完成照片覆盖检查，再运行位姿估计。",
    steps: [
      ["采集检查", "检查照片清晰度、视角覆盖、反光区域与背景干扰。", "coverage report"],
      ["位姿估计", "用特征匹配或 SfM 估计每张照片的相机位置。", "camera poses"],
      ["深度预测", "结合多视角约束和像素深度预测生成稠密深度。", "depth maps"],
      ["三维重建", "把深度图反投影为点云，再融合成网格和贴图。", "mesh + texture"],
      ["质量验证", "检查孔洞、尺度、法线方向、贴图接缝与导出格式。", "validated asset"],
    ],
    checklist: [
      ["照片覆盖", "确保物体每个侧面都有连续视角，重叠度建议高于 65%。"],
      ["尺度参考", "加入标尺或已知尺寸点，避免模型比例漂移。"],
      ["导出", "Web 预览优先 GLB；后续加工优先 OBJ/PLY。"],
    ],
    adapter: "SfM + depth fusion",
    artifacts: ["camera_poses.json", "depth_maps/", "reconstruction.glb"],
    assetInputs: [
      ["照片集", "80 张左右多视角照片，建议覆盖顶部、侧面和细节区域。", "required"],
      ["相机信息", "可选内参、焦距或 EXIF，用于提升位姿估计稳定性。", "optional"],
      ["尺度参考", "标尺、已知尺寸物体或控制点，用于锁定真实比例。", "recommended"],
    ],
    workerRoutes: [
      {
        endpoint: "POST /api/reconstruction/pose-estimation",
        worker: "sfm-pose-worker",
        resource: "CPU high · optional GPU",
        output: "camera_poses.json",
        contract: "Extract features, match views, solve camera poses and sparse points.",
      },
      {
        endpoint: "POST /api/reconstruction/depth-fusion",
        worker: "depth-fusion-worker",
        resource: "GPU 8GB+",
        output: "depth_maps/ + fused_cloud.ply",
        contract: "Predict dense depth, back-project pixels into 3D, and fuse point clouds.",
      },
      {
        endpoint: "POST /api/reconstruction/mesh-texture",
        worker: "mesh-texture-worker",
        resource: "CPU medium · RAM 16GB+",
        output: "reconstruction.glb",
        contract: "Generate mesh, unwrap UVs, bake texture, and package preview asset.",
      },
    ],
    validationGates: [
      ["pose-confidence", "位姿置信度", 78, "相机位姿需要稳定，避免深度融合时整体漂移。"],
      ["depth-coverage", "深度覆盖", 74, "深度图需要覆盖主体关键表面，减少孔洞。"],
      ["mesh-health", "网格健康", 72, "检查非流形边、反向法线和孤立碎片。"],
      ["texture-usability", "贴图可用", 70, "贴图接缝和模糊区域需要进入复核。"],
    ],
    metrics: ["覆盖完整度", "位姿稳定性", "几何密度", "贴图可用性"],
  },
  gaussian: {
    title: "3D Gaussian Splatting",
    lead: "使用多视角图像训练高斯点云，面向实时新视角渲染和轻量浏览。",
    previewTitle: "高斯点云训练状态",
    sources: [
      ["posed-images", "已估计位姿图片"],
      ["capture-set", "完整采集集"],
      ["phone-video", "手机视频抽帧"],
    ],
    defaults: { sourceType: "capture-set", photoCount: 120, overlap: 78, gpuMemory: 16, qualityTarget: 82, targetOutput: "splat" },
    recommendation: "优先保证相机位姿准确，再决定训练分辨率和高斯数量。",
    steps: [
      ["数据准备", "抽帧、去模糊、整理相机内参和外参。", "posed dataset"],
      ["初始化点云", "从 SfM 或深度估计得到初始稀疏点云。", "seed points"],
      ["高斯训练", "优化位置、尺度、透明度、颜色与球谐参数。", "trained splats"],
      ["新视角验证", "用保留视角评估重投影、空洞和边缘漂浮。", "render metrics"],
      ["压缩发布", "裁剪无效 splat，压缩纹理/属性并输出 viewer 包。", "web viewer"],
    ],
    checklist: [
      ["位姿可靠", "若相机轨迹抖动，先回到 SfM/匹配阶段修正。"],
      ["显存预算", "低显存下减少训练分辨率，分阶段提升质量。"],
      ["发布格式", "保留原始 splat，并生成 Web 端压缩副本。"],
    ],
    adapter: "GraphDECO gaussian-splatting + SuperSplat viewer bridge",
    artifacts: ["graphdeco_model/", "point_cloud.ply", "viewer_bundle/"],
    assetInputs: [
      ["位姿图片", "带相机位姿的多视角图像或可供 SfM 估计的采集集。", "required"],
      ["初始点云", "COLMAP/SfM 稀疏点云，用于初始化 Gaussian splats。", "recommended"],
      ["验证视角", "保留部分未训练视角，用于评估新视角渲染稳定性。", "recommended"],
    ],
    workerRoutes: [
      {
        endpoint: "POST /api/gaussian/prepare-dataset",
        worker: "gs-dataset-worker",
        resource: "CPU medium · fast disk",
        output: "posed_dataset/",
        contract: "Normalize images, camera poses, masks, and train/validation splits.",
      },
      {
        endpoint: "POST /api/gaussian/train",
        worker: "gs-train-worker",
        resource: "GPU 12GB+",
        output: "graphdeco_model/point_cloud/iteration_*/point_cloud.ply",
        contract: "Run GraphDECO gaussian-splatting training to optimize positions, covariance, opacity, color, and SH terms; keep .splat as a viewer/export artifact.",
      },
      {
        endpoint: "POST /api/gaussian/package-viewer",
        worker: "splat-package-worker",
        resource: "CPU low",
        output: "viewer_bundle/",
        contract: "Package GraphDECO PLY or compatible splat assets for PlayCanvas SuperSplat viewing and publishing.",
      },
    ],
    validationGates: [
      ["pose-quality", "位姿质量", 78, "训练前必须确认相机轨迹稳定。"],
      ["training-budget", "训练余量", 70, "显存和训练分辨率需要支撑目标质量。"],
      ["novel-view", "新视角稳定", 74, "保留视角不能出现明显漂浮和空洞。"],
      ["viewer-size", "发布体积", 68, "Web viewer 包需要可加载、可传输。"],
    ],
    metrics: ["位姿质量", "训练余量", "新视角稳定", "发布体积"],
  },
  image3d: {
    title: "AI 图/文转 3D",
    lead: "用主体图片、参考图或文字提示生成三维模型，再按目标格式导出。",
    previewTitle: "AI 网格生成预览",
    sources: [
      ["single-image", "单张主体图"],
      ["image-set", "少量参考图"],
      ["prompt-image", "提示词 + 图片"],
      ["text-prompt", "纯文字提示词"],
    ],
    defaults: { sourceType: "single-image", photoCount: 4, overlap: 48, gpuMemory: 10, qualityTarget: 74, targetOutput: "web", generationMode: "detail" },
    recommendation: "上传主体图或填写文字提示词，然后连接 Hunyuan3D 等生成后端。",
    steps: [
      ["输入整理", "读取图片、参考图或文字提示，准备给生成后端。", "generation input"],
      ["几何生成", "用图转 3D 模型生成初始网格或隐式场。", "draft mesh"],
      ["贴图生成", "把原图风格投射到 UV 或生成 PBR 贴图。", "texture set"],
      ["资产检查", "检查非流形边、法线、UV、比例、空洞和 glTF 合法性。", "asset report"],
      ["网格优化", "补洞、平滑、重拓扑、减面、压缩并导出。", "optimized GLB"],
    ],
    checklist: [
      ["输入素材", "图片尽量主体完整、背景干净；纯文字生成时把形状、材质和用途写清楚。"],
      ["结果保存", "生成成功后在“已有资产”里预览或下载模型文件。"],
      ["后处理", "需要发布到 Web 时，再做格式检查、减面和贴图压缩。"],
    ],
    adapter: "Hunyuan3D / Tripo route",
    artifacts: ["draft_mesh.obj", "texture_set/", "optimized_model.glb"],
    assetInputs: [
      ["主体图片", "单图或少量参考图，主体完整、背景干净、边界清晰。", "required"],
      ["主体遮罩", "分割 mask 或透明背景图，降低生成时的轮廓漂移。", "recommended"],
      ["风格约束", "提示词、参考角度或材质说明，用于控制几何和贴图方向。", "optional"],
    ],
    workerRoutes: [
      {
        endpoint: "POST /api/image3d/segment",
        worker: "image-mask-worker",
        resource: "GPU optional",
        output: "mask.png",
        contract: "Segment subject, crop framing, and flag occlusion or transparent regions.",
      },
      {
        endpoint: "POST /api/image3d/generate",
        worker: "image-to-3d-worker",
        resource: "GPU 10GB+",
        output: "draft_mesh.obj",
        contract: "Dispatch Tencent Hunyuan3D, Tripo/TripoSR, or another configured route for initial geometry.",
      },
      {
        endpoint: "POST /api/mesh/qa-optimize",
        worker: "asset-qa-optimize-worker",
        resource: "CPU medium · optional GPU",
        output: "optimized_model.glb",
        contract: "Run glTF validation, trimesh checks, cleanup, texture pass, and compression.",
      },
    ],
    validationGates: [
      ["silhouette-match", "轮廓一致", 72, "生成模型的主轮廓应贴合输入图主体。"],
      ["geometry-belief", "几何可信", 68, "背面和遮挡区域需要避免明显幻想错误。"],
      ["texture-match", "纹理一致", 70, "贴图风格和关键材质需要保真。"],
      ["gltf-health", "导出健康", 76, "必须通过 glTF/trimesh 基础检查后再交付。"],
    ],
    metrics: ["轮廓一致性", "几何可信度", "纹理一致性", "导出健康度"],
  },
  optimize: {
    title: "已有模型处理",
    lead: "对已经生成或上传的点云、网格、贴图或 splat 做清理、压缩和导出。",
    previewTitle: "模型处理预览",
    sources: [
      ["mesh", "Mesh/GLB/OBJ"],
      ["point-cloud", "Point Cloud/PLY"],
      ["splat-asset", "Gaussian/Splat"],
    ],
    defaults: { sourceType: "mesh", photoCount: 60, overlap: 70, gpuMemory: 8, qualityTarget: 88, targetOutput: "web" },
    recommendation: "先上传已有模型，再执行轻量检查、清理、压缩或格式转换。",
    steps: [
      ["格式验证", "检查 glTF/OBJ/PLY 结构、贴图引用、坐标系和单位。", "validator log"],
      ["几何体检", "检测非流形边、反向法线、孤立面、孔洞和重复顶点。", "geometry report"],
      ["清理修复", "补洞、焊接顶点、法线重算、删除浮动碎片。", "clean asset"],
      ["性能优化", "减面、LOD、贴图压缩、meshoptimizer 或 splat pruning。", "runtime asset"],
      ["交付保存", "转台预览、目标端加载测试和版本归档。", "release bundle"],
    ],
    checklist: [
      ["验证工具", "glTF-Validator、trimesh、PyMeshLab 和 glTF-Transform 可组成第一版工具链。"],
      ["处理记录", "保留优化前后截图、面数、贴图大小和加载时间。"],
      ["版本管理", "原始资产、修复资产、发布资产分开保存。"],
    ],
    adapter: "glTF-Validator + trimesh + meshoptimizer",
    artifacts: ["validation_report.json", "optimized_asset.glb", "turntable_compare.mp4"],
    assetInputs: [
      ["源资产", "GLB/OBJ/PLY/Splat 等任意上游生成结果。", "required"],
      ["目标约束", "面数、体积、平台、格式和加载时间预算。", "required"],
      ["对比基准", "原图、扫描图或上一版模型，用于优化前后验收。", "recommended"],
    ],
    workerRoutes: [
      {
        endpoint: "POST /api/assets/validate",
        worker: "asset-validator-worker",
        resource: "CPU low",
        output: "validation_report.json",
        contract: "Run glTF-Validator, topology checks, normals, UV, scale, and texture references.",
      },
      {
        endpoint: "POST /api/assets/repair-optimize",
        worker: "mesh-repair-worker",
        resource: "CPU medium",
        output: "optimized_asset.glb",
        contract: "Repair non-manifold geometry, weld vertices, reduce mesh, and compress payloads.",
      },
      {
        endpoint: "POST /api/assets/turntable-compare",
        worker: "render-compare-worker",
        resource: "GPU optional",
        output: "turntable_compare.mp4",
        contract: "Render before/after turntables and summarize visual differences for review.",
      },
    ],
    validationGates: [
      ["format-valid", "格式合法", 86, "目标格式需要通过结构和引用检查。"],
      ["geometry-clean", "几何健康", 82, "非流形、孔洞、法线问题需要修复。"],
      ["runtime-budget", "运行性能", 78, "面数、贴图、包体需要满足目标端预算。"],
      ["delivery-pack", "交付完整", 80, "报告、优化资产和对比证据都要齐。"],
    ],
    metrics: ["格式合法性", "几何健康度", "运行性能", "交付完整度"],
  },
};

const methodProfiles = {
  scan: {
    code: "PS",
    shortTitle: "拍照扫描",
    bestFor: "真实物体、高保真几何、可量测模型",
    nextAction: "补足环绕照片、标尺和 EXIF，再进入位姿估计。",
    minViews: 32,
    idealViews: 90,
    minOverlap: 58,
    idealOverlap: 76,
    minGpu: 6,
    idealGpu: 12,
    outputScores: { web: 88, print: 92, scan: 96, splat: 46 },
  },
  gaussian: {
    code: "GS",
    shortTitle: "3D Gaussian",
    bestFor: "多视角新视角渲染、实时浏览、场景展示",
    nextAction: "确认相机位姿稳定，再分配训练显存和验证视角。",
    minViews: 56,
    idealViews: 140,
    minOverlap: 64,
    idealOverlap: 84,
    minGpu: 12,
    idealGpu: 24,
    outputScores: { web: 76, print: 42, scan: 54, splat: 96 },
  },
  image3d: {
    code: "AI",
    shortTitle: "AI 图/文转 3D",
    bestFor: "单图、提示词、概念资产、缺少完整采集时的初模",
    nextAction: "上传主体图或填写提示词，然后接入 Hunyuan3D 等生成后端。",
    minViews: 1,
    idealViews: 6,
    minOverlap: 20,
    idealOverlap: 52,
    minGpu: 8,
    idealGpu: 16,
    outputScores: { web: 88, print: 62, scan: 40, splat: 45 },
  },
  optimize: {
    code: "FX",
    shortTitle: "已有模型处理",
    bestFor: "已有模型、发布前清理、网格修复与压缩",
    nextAction: "准备源资产和目标格式，再做检查、修复或压缩。",
    minViews: 1,
    idealViews: 24,
    minOverlap: 20,
    idealOverlap: 70,
    minGpu: 4,
    idealGpu: 10,
    outputScores: { web: 94, print: 84, scan: 82, splat: 86 },
  },
};

const toolchainRegistry = {
  scan: {
    service: "reconstruction-service",
    layers: [
      ["Frontend", "Workflow Builder + Run Console", "采集配置、质量门、执行计划和运行台都在浏览器中可见。"],
      ["Toolchain", "SfM + Depth Fusion", "用相机位姿、像素深度和点云融合生成可发布网格。"],
      ["Backend", "reconstruction workers", "pose、depth、mesh-texture 三类 worker 由服务端队列调度。"],
      ["Viewer", "Canvas preview / GLB viewer", "当前原型用 canvas 表示状态，后续接 glTF 或 PlayCanvas 查看器。"],
    ],
    tools: [
      {
        layer: "Toolchain",
        name: "SfM pose solver",
        adapterId: "",
        kind: "self-hosted",
        url: "https://colmap.github.io/",
        detail: "用于照片匹配、相机位姿估计和稀疏点云初始化。",
        io: "photos -> camera_poses.json",
      },
      {
        layer: "Toolchain",
        name: "Depth fusion worker",
        adapterId: "",
        kind: "backend",
        url: "",
        detail: "把深度预测反投影到三维空间，并融合成点云。",
        io: "depth maps -> fused_cloud.ply",
      },
      {
        layer: "QA",
        name: "glTF + mesh validation",
        adapterId: "qa-light",
        kind: "validation",
        url: "https://github.com/KhronosGroup/glTF-Validator",
        detail: "发布前检查 glTF 结构、贴图引用、坐标系和基础几何健康。",
        io: "reconstruction.glb -> validation_report.json",
      },
    ],
    viewer: {
      name: "Web GLB preview",
      launchUrl: "",
      repoUrl: "",
      docsUrl: "",
      embedMode: "internal preview",
      acceptedInputs: ["reconstruction.glb", "OBJ/STL export", "PLY point cloud"],
      detail: "拍照扫描输出优先进入 GLB/Web viewer，保留 OBJ/PLY 给后处理。",
      output: "reconstruction.glb",
    },
  },
  gaussian: {
    service: "gaussian-service",
    layers: [
      ["Frontend", "3DGS intake + route advisor", "前端负责采集数量、位姿质量、显存预算和 splat 目标输出。"],
      ["Toolchain", "GraphDECO gaussian-splatting", "用原始 3D Gaussian Splatting 训练/优化高斯参数。"],
      ["Backend", "training + packaging workers", "服务端封装 dataset、train、package-viewer 三个 worker。"],
      ["Viewer", "PlayCanvas SuperSplat", "用 SuperSplat 作为 splat 演示、检查和发布查看器。"],
    ],
    tools: [
      {
        layer: "Training",
        name: "GraphDECO gaussian-splatting",
        adapterId: "graphdeco-3dgs",
        kind: "open-source",
        url: "https://github.com/graphdeco-inria/gaussian-splatting",
        detail: "3D Gaussian Splatting 的官方训练后端，使用 PyTorch/CUDA 优化位置、协方差、不透明度、颜色和球谐项。",
        io: "COLMAP posed_dataset/ -> graphdeco_model/point_cloud.ply",
      },
      {
        layer: "Dataset",
        name: "COLMAP/SfM pose preparation",
        adapterId: "",
        kind: "preprocess",
        url: "https://colmap.github.io/",
        detail: "为 3DGS 准备相机内外参、稀疏点云和训练/验证视角。",
        io: "images -> sparse_points.ply",
      },
      {
        layer: "Viewer",
        name: "PlayCanvas SuperSplat",
        adapterId: "supersplat",
        kind: "demo/editor",
        url: "https://github.com/playcanvas/supersplat",
        detail: "浏览器端查看、编辑和发布 Gaussian splat 的演示入口。",
        io: "point_cloud.ply or scene.splat -> viewer_bundle/",
      },
    ],
    viewer: {
      name: "PlayCanvas SuperSplat bridge",
      launchUrl: "https://superspl.at/editor",
      repoUrl: "https://github.com/playcanvas/supersplat",
      docsUrl: "https://developer.playcanvas.com/user-manual/gaussian-splatting/editing/supersplat/",
      embedMode: "external live editor now, self-hosted viewer later",
      acceptedInputs: ["point_cloud.ply", "scene.splat", "compressed.ply", "viewer_bundle/"],
      detail: "当前平台把 SuperSplat live editor 作为 3DGS 结果的 PlayCanvas 演示/检查层，后续可自托管 viewer 并接收 GraphDECO PLY 或导出的 splat。",
      output: "viewer_bundle/",
    },
  },
  image3d: {
    service: "image3d-service",
    layers: [
      ["Frontend", "Image / prompt intake", "前端收集主体图、提示词、遮罩、质量目标和目标格式。"],
      ["Toolchain", "Hunyuan3D / Tripo route", "按自托管或外部 API 策略选择 AI 图/文转 3D 模型。"],
      ["Backend", "generation + QA workers", "服务端负责分割、生成、贴图、格式验证和网格优化。"],
      ["Viewer", "GLB turntable + QA report", "生成结果先在 viewer 中对比轮廓、纹理和导出健康度。"],
    ],
    tools: [
      {
        layer: "Generation",
        name: "Tencent Hunyuan3D-2",
        adapterId: "hunyuan3d",
        kind: "self-hosted",
        url: "https://github.com/Tencent/Hunyuan3D-2",
        detail: "可作为平台自托管 AI 图转 3D/贴图生成后端，适合接入内部队列。",
        io: "image + prompt -> textured mesh",
      },
      {
        layer: "Generation",
        name: "Local primitive OBJ fallback",
        adapterId: "local-primitive",
        kind: "ready locally",
        url: "",
        detail: "无依赖本地 fallback：把文字提示词映射为简单 OBJ 网格，用于个人工具的离线生成和端到端验证。",
        io: "prompt -> local_prompt_model.obj",
      },
      {
        layer: "Generation",
        name: "Tripo / TripoSR route",
        adapterId: "tripo",
        kind: "external or open-source",
        url: "https://github.com/VAST-AI-Research/TripoSR",
        detail: "用于快速单图出稿或外部生成服务路线，输出后仍进入本平台 QA。",
        io: "single image -> draft mesh",
      },
      {
        layer: "QA",
        name: "glTF-Validator + meshoptimizer",
        adapterId: "qa-light",
        kind: "validation/optimization",
        url: "https://github.com/zeux/meshoptimizer",
        detail: "生成后的 GLB/OBJ 需要验证、减面、压缩和 Web 预算检查。",
        io: "draft asset -> optimized_model.glb",
      },
    ],
    viewer: {
      name: "Generated GLB review",
      launchUrl: "",
      repoUrl: "",
      docsUrl: "",
      embedMode: "internal turntable",
      acceptedInputs: ["optimized_model.glb", "texture_set/", "QA report"],
      detail: "AI 生成资产进入转台预览和 ValidationReport，重点看轮廓、纹理和导出健康。",
      output: "optimized_model.glb",
    },
  },
  optimize: {
    service: "qa-service",
    layers: [
      ["Frontend", "QA workbench", "前端展示问题定位、热力图、报告和导出状态。"],
      ["Toolchain", "Validator + repair + compression", "将 glTF/trimesh/PyMeshLab/meshoptimizer 编排为发布前处理链。"],
      ["Backend", "asset QA workers", "服务端执行格式验证、几何修复、性能优化和转台对比。"],
      ["Viewer", "Before/after review", "用同一视角比较优化前后资产，保留证据包。"],
    ],
    tools: [
      {
        layer: "Validation",
        name: "Khronos glTF-Validator",
        adapterId: "qa-light",
        kind: "open-source",
        url: "https://github.com/KhronosGroup/glTF-Validator",
        detail: "检查 GLB/glTF 的结构、buffer、纹理引用和规范兼容性。",
        io: "asset.glb -> validation_report.json",
      },
      {
        layer: "Geometry",
        name: "trimesh / PyMeshLab",
        adapterId: "qa-tools",
        kind: "repair",
        url: "https://github.com/mikedh/trimesh",
        detail: "检测非流形、孔洞、法线和孤立碎片，再进入修复流程。",
        io: "source mesh -> clean mesh",
      },
      {
        layer: "Runtime",
        name: "meshoptimizer / SuperSplat",
        adapterId: "supersplat",
        kind: "publish",
        url: "https://github.com/zeux/meshoptimizer",
        detail: "网格走 meshoptimizer，splat 资产走 pruning 和 SuperSplat 检查。",
        io: "clean asset -> release bundle",
      },
    ],
    viewer: {
      name: "Turntable compare / SuperSplat check",
      launchUrl: "https://superspl.at/editor",
      repoUrl: "https://github.com/playcanvas/supersplat",
      docsUrl: "https://developer.playcanvas.com/user-manual/gaussian-splatting/editing/supersplat/",
      embedMode: "asset-specific review",
      acceptedInputs: ["optimized_asset.glb", "scene.splat", "turntable_compare.mp4"],
      detail: "Mesh 看 before/after turntable，Gaussian/Splat 资产可打开 SuperSplat 检查漂浮和体积。",
      output: "turntable_compare.mp4",
    },
  },
};

const state = {
  projectId: "project-3d-construction-lab",
  method: "scan",
  density: "compact",
  preview: "auto",
  sourceType: workflows.scan.defaults.sourceType,
  targetOutput: workflows.scan.defaults.targetOutput,
  photoCount: workflows.scan.defaults.photoCount,
  overlap: workflows.scan.defaults.overlap,
  gpuMemory: workflows.scan.defaults.gpuMemory,
  qualityTarget: workflows.scan.defaults.qualityTarget,
  generationMode: "balanced",
  generationBrief: "",
  apiStatus: "local",
  apiMessage: "本地平台 API available when served over HTTP.",
  toolchainRuntime: null,
  selectedAdapterId: null,
  activeGeneration: null,
  selectedAssetKey: null,
  previewModel: null,
  uploads: [],
  runs: [],
  activeRunId: null,
};

const elements = {
  methodTitle: document.querySelector("#methodTitle"),
  methodLead: document.querySelector("#methodLead"),
  previewTitle: document.querySelector("#previewTitle"),
  sourceType: document.querySelector("#sourceType"),
  targetOutput: document.querySelector("#targetOutput"),
  photoCount: document.querySelector("#photoCount"),
  overlap: document.querySelector("#overlap"),
  gpuMemory: document.querySelector("#gpuMemory"),
  qualityTarget: document.querySelector("#qualityTarget"),
  generationMode: document.querySelector("#generationMode"),
  generationBrief: document.querySelector("#generationBrief"),
  photoCountValue: document.querySelector("#photoCountValue"),
  overlapValue: document.querySelector("#overlapValue"),
  gpuValue: document.querySelector("#gpuValue"),
  qualityValue: document.querySelector("#qualityValue"),
  briefValue: document.querySelector("#briefValue"),
  recommendation: document.querySelector("#recommendation"),
  pipelineSteps: document.querySelector("#pipelineSteps"),
  metricsGrid: document.querySelector("#metricsGrid"),
  exportChecklist: document.querySelector("#exportChecklist"),
  readinessBadge: document.querySelector("#readinessBadge"),
  assetInputList: document.querySelector("#assetInputList"),
  backendHandoff: document.querySelector("#backendHandoff"),
  handoffStatus: document.querySelector("#handoffStatus"),
  assetManifestStatus: document.querySelector("#assetManifestStatus"),
  assetManifestSummary: document.querySelector("#assetManifestSummary"),
  sampleAssetList: document.querySelector("#sampleAssetList"),
  assetUploadButton: document.querySelector("#assetUploadButton"),
  importGraphdecoButton: document.querySelector("#importGraphdecoButton"),
  importGraphdecoPathButton: document.querySelector("#importGraphdecoPathButton"),
  assetUploadInput: document.querySelector("#assetUploadInput"),
  assetUploadStatus: document.querySelector("#assetUploadStatus"),
  uploadedAssetList: document.querySelector("#uploadedAssetList"),
  routeAdvisorStatus: document.querySelector("#routeAdvisorStatus"),
  routeAdvisorSummary: document.querySelector("#routeAdvisorSummary"),
  methodComparisonGrid: document.querySelector("#methodComparisonGrid"),
  architectureStatus: document.querySelector("#architectureStatus"),
  architectureFlow: document.querySelector("#architectureFlow"),
  toolchainList: document.querySelector("#toolchainList"),
  viewerBridge: document.querySelector("#viewerBridge"),
  orchestrationStatus: document.querySelector("#orchestrationStatus"),
  workerRouteList: document.querySelector("#workerRouteList"),
  apiPayloadPreview: document.querySelector("#apiPayloadPreview"),
  apiSyncStatus: document.querySelector("#apiSyncStatus"),
  apiSyncSummary: document.querySelector("#apiSyncSummary"),
  syncApiButton: document.querySelector("#syncApiButton"),
  pullApiButton: document.querySelector("#pullApiButton"),
  startRunButton: document.querySelector("#startRunButton"),
  advanceQueueButton: document.querySelector("#advanceQueueButton"),
  executeAdapterButton: document.querySelector("#executeAdapterButton"),
  adapterSelect: document.querySelector("#adapterSelect"),
  adapterConsoleHint: document.querySelector("#adapterConsoleHint"),
  adapterPlan: document.querySelector("#adapterPlan"),
  adapterResult: document.querySelector("#adapterResult"),
  failJobButton: document.querySelector("#failJobButton"),
  retryJobButton: document.querySelector("#retryJobButton"),
  clearRunsButton: document.querySelector("#clearRunsButton"),
  exportProjectButton: document.querySelector("#exportProjectButton"),
  importProjectButton: document.querySelector("#importProjectButton"),
  importProjectInput: document.querySelector("#importProjectInput"),
  storageStatus: document.querySelector("#storageStatus"),
  runHistory: document.querySelector("#runHistory"),
  runOverview: document.querySelector("#runOverview"),
  stageRunList: document.querySelector("#stageRunList"),
  workerJobList: document.querySelector("#workerJobList"),
  eventLogList: document.querySelector("#eventLogList"),
  validationGateList: document.querySelector("#validationGateList"),
  validationReport: document.querySelector("#validationReport"),
  artifactList: document.querySelector("#artifactList"),
  previewStage: document.querySelector("#previewStage"),
  canvas: document.querySelector("#previewCanvas"),
  playCanvas: document.querySelector("#playcanvasPreview"),
  toast: document.querySelector("#toast"),
};

const context = elements.canvas.getContext("2d");
const storageKey = "3d-construction-platform.project.v1";
const projectSchemaVersion = "3d-construction-platform.project.v2";
const prototypeVersion = "v0.20";
const platformApiBasePath = "/api";
const targetOutputs = ["web", "print", "scan", "splat"];
const densityModes = ["compact", "detailed"];
const previewModes = ["auto", "quality"];
const generationModes = ["draft", "balanced", "detail", "texture"];
const playCanvasEngineUrls = ["vendor/playcanvas/playcanvas.min.js", "https://code.playcanvas.com/playcanvas-stable.min.js"];
let toastTimer = null;
let generationTicker = null;
let playCanvasEnginePromise = null;
let playCanvasViewer = null;

function readProjectStore() {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage?.getItem(storageKey);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    return null;
  }
}

function writeProjectStore() {
  try {
    if (typeof window === "undefined") return false;
    window.localStorage?.setItem(storageKey, JSON.stringify(buildProjectStoreSnapshot()));
    return true;
  } catch (error) {
    return false;
  }
}

function hydrateProjectStore() {
  const stored = readProjectStore();
  if (!stored || typeof stored !== "object") return false;
  if (stored.config) applyProjectConfig(stored.config);
  if (typeof stored.projectId === "string" && stored.projectId.trim()) state.projectId = stored.projectId;
  state.uploads = Array.isArray(stored.uploads) ? stored.uploads.filter((asset) => asset && asset.name) : [];
  state.runs = Array.isArray(stored.runs) ? stored.runs.filter((run) => run && run.id && Array.isArray(run.stages)) : [];
  state.activeRunId = state.runs.some((run) => run.id === stored.activeRunId) ? stored.activeRunId : state.runs[0]?.id || null;
  return state.runs.length > 0 || Boolean(stored.config);
}

function clamp(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function validSourceType(method, sourceType) {
  return workflows[method].sources.some(([value]) => value === sourceType);
}

function normalizeBrief(value = "") {
  return String(value).replace(/\r\n/g, "\n").trim().slice(0, 700);
}

function normalizedProjectConfig(config = {}) {
  const method = workflows[config.method] ? config.method : state.method;
  const defaults = workflows[method].defaults;
  const sourceType = validSourceType(method, config.sourceType) ? config.sourceType : defaults.sourceType;
  return {
    method,
    density: densityModes.includes(config.density) ? config.density : state.density,
    preview: "auto",
    sourceType,
    targetOutput: targetOutputs.includes(config.targetOutput) ? config.targetOutput : defaults.targetOutput,
    photoCount: clamp(Number(config.photoCount ?? defaults.photoCount), 1, 240),
    overlap: clamp(Number(config.overlap ?? defaults.overlap), 20, 95),
    gpuMemory: clamp(Number(config.gpuMemory ?? defaults.gpuMemory), 2, 48),
    qualityTarget: clamp(Number(config.qualityTarget ?? defaults.qualityTarget), 40, 98),
    generationMode: generationModes.includes(config.generationMode) ? config.generationMode : defaults.generationMode || state.generationMode,
    generationBrief: normalizeBrief(config.generationBrief ?? state.generationBrief),
  };
}

function applyProjectConfig(config = {}) {
  Object.assign(state, normalizedProjectConfig(config));
}

function buildProjectConfig() {
  return {
    method: state.method,
    density: state.density,
    preview: state.preview,
    sourceType: state.sourceType,
    targetOutput: state.targetOutput,
    photoCount: state.photoCount,
    overlap: state.overlap,
    gpuMemory: state.gpuMemory,
    qualityTarget: state.qualityTarget,
    generationMode: state.generationMode,
    generationBrief: state.generationBrief,
  };
}

function buildProjectStoreSnapshot() {
  return {
    schemaVersion: projectSchemaVersion,
    prototypeVersion,
    projectId: state.projectId,
    config: buildProjectConfig(),
    activeRunId: state.activeRunId,
    uploads: state.uploads.map(({ localObjectUrl, ...upload }) => upload),
    runs: state.runs,
  };
}

function buildProjectExportSnapshot() {
  const workflow = workflows[state.method];
  const metrics = calculateMetrics();
  const readiness = average(metrics);
  const routeComparison = calculateRouteComparisons();
  const toolchain = buildToolchainSnapshot(state.method);
  return {
    ...buildProjectStoreSnapshot(),
    exportedAt: new Date().toISOString(),
    assetManifest: buildAssetManifestSnapshot(),
    toolchain,
    routeAdvisor: {
      recommendedMethod: routeComparison[0].method,
      recommendedTitle: routeComparison[0].shortTitle,
      selectedMethodRank: routeComparison.findIndex((route) => route.method === state.method) + 1,
      candidates: routeComparison.map(({ method, shortTitle, score, status, reason }) => ({
        method,
        title: shortTitle,
        score,
        status,
        reason,
      })),
    },
    activeDispatch: buildDispatchPayload(workflow, readiness),
  };
}

function normalizeImportedProject(rawProject) {
  if (!rawProject || typeof rawProject !== "object") {
    throw new Error("Project JSON must be an object.");
  }

  const config = normalizedProjectConfig(rawProject.config || rawProject);
  const runs = Array.isArray(rawProject.runs) ? rawProject.runs.filter((run) => run && run.id && Array.isArray(run.stages)) : [];
  const uploads = Array.isArray(rawProject.uploads) ? rawProject.uploads.filter((asset) => asset && asset.name) : [];
  const activeRunId = runs.some((run) => run.id === rawProject.activeRunId) ? rawProject.activeRunId : runs[0]?.id || null;
  return {
    projectId: typeof rawProject.projectId === "string" && rawProject.projectId.trim() ? rawProject.projectId : state.projectId,
    config,
    activeRunId,
    uploads,
    runs,
  };
}

function applyImportedProject(project) {
  state.projectId = project.projectId;
  applyProjectConfig(project.config);
  state.runs = project.runs;
  state.uploads = project.uploads || [];
  state.activeRunId = project.activeRunId;
}

function setMethod(method, options = {}) {
  if (!workflows[method]) return;
  const preservedConfig = {
    targetOutput: state.targetOutput,
    photoCount: state.photoCount,
    overlap: state.overlap,
    gpuMemory: state.gpuMemory,
    qualityTarget: state.qualityTarget,
    generationMode: state.generationMode,
    generationBrief: state.generationBrief,
  };
  state.method = method;
  Object.assign(state, workflows[method].defaults);
  state.selectedAdapterId = null;
  if (options.preserveProjectConfig) {
    Object.assign(state, preservedConfig);
    state.sourceType = workflows[method].defaults.sourceType;
  }
  syncControls();
  render();
}

function syncControls() {
  const workflow = workflows[state.method];
  const generationPending = isGenerationPending();
  elements.sourceType.innerHTML = workflow.sources
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join("");

  elements.sourceType.value = state.sourceType;
  elements.targetOutput.value = state.targetOutput;
  elements.photoCount.value = state.photoCount;
  elements.overlap.value = state.overlap;
  elements.gpuMemory.value = state.gpuMemory;
  elements.qualityTarget.value = state.qualityTarget;
  elements.generationMode.value = state.generationMode;
  elements.generationBrief.value = state.generationBrief;
  elements.startRunButton.disabled = generationPending;
  elements.startRunButton.textContent = generationPending ? "生成中..." : "生成 3D 模型";
  elements.clearRunsButton.disabled = generationPending;
  updateRangeLabels();
}

function updateRangeLabels() {
  elements.photoCountValue.textContent = state.photoCount;
  elements.overlapValue.textContent = `${state.overlap}%`;
  elements.gpuValue.textContent = `${state.gpuMemory}GB`;
  elements.qualityValue.textContent = `${state.qualityTarget}%`;
  elements.briefValue.textContent = `${state.generationBrief.length}/700`;
}

function calculateMetrics() {
  const { method, photoCount, overlap, gpuMemory, qualityTarget, targetOutput } = state;
  const targetBias = targetOutput === "web" ? 4 : targetOutput === "print" ? -2 : 0;

  if (method === "scan") {
    return [
      clamp(35 + photoCount * 0.32 + overlap * 0.33),
      clamp(30 + overlap * 0.58 + Math.min(photoCount, 140) * 0.1),
      clamp(28 + photoCount * 0.22 + qualityTarget * 0.28 + targetBias),
      clamp(42 + qualityTarget * 0.36 + overlap * 0.18),
    ];
  }

  if (method === "gaussian") {
    return [
      clamp(34 + overlap * 0.45 + photoCount * 0.12),
      clamp(24 + gpuMemory * 1.85 + qualityTarget * 0.28),
      clamp(40 + overlap * 0.28 + qualityTarget * 0.31),
      clamp(88 - Math.max(0, qualityTarget - 72) * 0.55 + (targetOutput === "splat" ? 6 : 0)),
    ];
  }

  if (method === "image3d") {
    return [
      clamp(45 + qualityTarget * 0.32 + (state.sourceType === "single-image" ? 2 : 8)),
      clamp(40 + gpuMemory * 1.1 + qualityTarget * 0.28),
      clamp(44 + qualityTarget * 0.36 + (state.sourceType === "image-set" ? 8 : 0)),
      clamp(50 + qualityTarget * 0.31 + targetBias),
    ];
  }

  return [
    clamp(48 + qualityTarget * 0.46),
    clamp(42 + qualityTarget * 0.36 + overlap * 0.12),
    clamp(38 + gpuMemory * 0.82 + (targetOutput === "web" ? 16 : 6)),
    clamp(50 + qualityTarget * 0.32 + targetBias),
  ];
}

function average(values) {
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function scoreColor(value) {
  if (value >= 82) return "var(--green)";
  if (value >= 66) return "var(--blue)";
  if (value >= 52) return "var(--amber)";
  return "var(--rose)";
}

function readinessLabel(score) {
  if (score >= 82) return "Ready";
  if (score >= 66) return "Review";
  if (score >= 52) return "Draft";
  return "Blocked";
}

function scoreAgainstTarget(value, minimum, ideal) {
  if (value <= 0) return 0;
  if (value < minimum) return clamp(28 + (value / minimum) * 32, 0, 60);
  if (ideal <= minimum) return clamp(value >= minimum ? 92 : 48);
  return clamp(60 + ((value - minimum) / (ideal - minimum)) * 38, 0, 98);
}

function routeStatusLabel(score) {
  if (score >= 82) return "推荐";
  if (score >= 68) return "可行";
  if (score >= 54) return "复核";
  return "不建议";
}

function routeInputScore(method, profile) {
  if (method === "image3d") {
    if (state.photoCount <= 8) return 96;
    if (state.photoCount <= 24) return 84;
    if (state.photoCount <= 60) return 68;
    return 52;
  }

  if (method === "optimize") {
    const hasExistingAsset = ["mesh", "point-cloud", "splat-asset"].includes(state.sourceType);
    return hasExistingAsset
      ? clamp(64 + state.qualityTarget * 0.22 + (state.targetOutput === "web" ? 8 : 3))
      : clamp(46 + state.qualityTarget * 0.12 + (state.targetOutput === "web" ? 4 : 0));
  }

  const viewScore = scoreAgainstTarget(state.photoCount, profile.minViews, profile.idealViews);
  const overlapScore = scoreAgainstTarget(state.overlap, profile.minOverlap, profile.idealOverlap);
  return clamp(viewScore * 0.62 + overlapScore * 0.38);
}

function routeQualityScore(method) {
  if (method === "scan") {
    return clamp(68 + state.photoCount * 0.08 + state.overlap * 0.18 - Math.max(0, state.qualityTarget - 90) * 0.18);
  }
  if (method === "gaussian") {
    return clamp(58 + state.gpuMemory * 0.72 + state.overlap * 0.2 - Math.max(0, state.qualityTarget - 88) * 0.32);
  }
  if (method === "image3d") {
    return clamp(84 + Math.min(state.gpuMemory, 16) * 0.28 - Math.max(0, state.qualityTarget - 76) * 0.72);
  }
  return clamp(70 + state.qualityTarget * 0.2 + (state.targetOutput === "web" ? 6 : 2));
}

function routeReason(parts, profile) {
  const weak = [];
  if (parts.inputScore < 62) weak.push("素材条件");
  if (parts.gpuScore < 62) weak.push("GPU 预算");
  if (parts.outputScore < 62) weak.push("目标输出");
  if (parts.qualityScore < 62) weak.push("质量目标");
  if (weak.length === 0) return profile.bestFor;
  return `${weak.join("、")}需要复核`;
}

function calculateRouteComparisons() {
  return Object.entries(methodProfiles)
    .map(([method, profile]) => {
      const inputScore = routeInputScore(method, profile);
      const gpuScore = scoreAgainstTarget(state.gpuMemory, profile.minGpu, profile.idealGpu);
      const outputScore = profile.outputScores[state.targetOutput] || 50;
      const qualityScore = routeQualityScore(method);
      const score = clamp(inputScore * 0.36 + gpuScore * 0.22 + outputScore * 0.24 + qualityScore * 0.18);
      return {
        method,
        ...profile,
        inputScore,
        gpuScore,
        outputScore,
        qualityScore,
        score,
        status: routeStatusLabel(score),
        reason: routeReason({ inputScore, gpuScore, outputScore, qualityScore }, profile),
      };
    })
    .sort((left, right) => right.score - left.score);
}

function getSelectedText(selectElement) {
  return selectElement.options[selectElement.selectedIndex]?.text || selectElement.value;
}

function statusLabel(status) {
  if (status === "done") return "Done";
  if (status === "running") return "Running";
  if (status === "review") return "Review";
  if (status === "failed") return "Failed";
  return "Queued";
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
    ...(run.eventLog || []),
  ].slice(0, 16);
}

function getActiveRun() {
  return state.runs.find((run) => run.id === state.activeRunId) || state.runs[0] || null;
}

function isGenerationPending(runId = null) {
  return Boolean(state.activeGeneration && (!runId || state.activeGeneration.runId === runId));
}

function generationElapsedSeconds() {
  if (!state.activeGeneration?.startedAt) return 0;
  return Math.max(0, Math.floor((Date.now() - state.activeGeneration.startedAt) / 1000));
}

function generationStatusText(runId = null) {
  if (!isGenerationPending(runId)) return "";
  const label = state.activeGeneration?.label || "后端生成";
  return `生成中 · ${label} · 已运行 ${generationElapsedSeconds()} 秒 · 请稍候`;
}

function startGenerationTicker() {
  if (generationTicker || typeof window === "undefined") return;
  generationTicker = window.setInterval(() => {
    if (!state.activeGeneration) {
      stopGenerationTicker();
      return;
    }
    render();
  }, 1000);
}

function stopGenerationTicker() {
  if (!generationTicker || typeof window === "undefined") return;
  window.clearInterval(generationTicker);
  generationTicker = null;
}

function beginRunGenerationFeedback(run, options = {}) {
  if (!run) return;
  const workerJob = options.workerJob || null;
  const label = options.label || workerJob?.worker || run.title;
  const startedAt = state.activeGeneration?.runId === run.id ? state.activeGeneration.startedAt : Date.now();
  state.activeGeneration = { runId: run.id, startedAt, label };

  if (workerJob) {
    workerJob.status = "running";
    workerJob.progress = Number.isFinite(Number(workerJob.progress)) ? Number(workerJob.progress) : 0;
  }

  if (options.eventTitle || options.eventDetail) {
    addRunEvent(
      run,
      options.eventType || "run.generating",
      options.eventTitle || `${run.id} 生成中`,
      options.eventDetail || "已提交到本地平台 API，正在等待真实模型返回。",
    );
  }

  syncRunFromWorkerJobs(run);
  state.apiStatus = isHttpServed() ? "running" : "local";
  state.apiMessage = `${run.id} 正在生成，等待真实模型返回。`;
  startGenerationTicker();
  writeProjectStore();
  syncControls();
  render();
}

function endRunGenerationFeedback() {
  state.activeGeneration = null;
  stopGenerationTicker();
  if (state.apiStatus === "running") state.apiStatus = isHttpServed() ? "synced" : "local";
  syncControls();
  render();
}

function assetStatusScore(status) {
  if (status === "ready") return 100;
  if (status === "review") return 72;
  return 28;
}

function assetStatusLabel(status) {
  if (status === "ready") return "Ready";
  if (status === "review") return "Review";
  return "Missing";
}

function artifactExtension(name = "") {
  return String(name).split(".").pop()?.toLowerCase() || "";
}

function isModelAsset(asset = {}) {
  const extension = artifactExtension(asset.name);
  const type = String(asset.type || "").toLowerCase();
  if (["glb", "gltf", "obj", "stl", "ply", "splat", "las"].includes(extension)) return true;
  if (/(mesh|model|point-cloud|splat)/.test(type)) return true;
  return false;
}

function isInternalArtifact(asset = {}) {
  const extension = artifactExtension(asset.name);
  const name = String(asset.name || "").toLowerCase();
  const type = String(asset.type || "").toLowerCase();
  return (
    ["json", "md", "txt"].includes(extension) ||
    /(manifest|report|plan|response|log|validation|qa|stub)/.test(type) ||
    /stub/.test(name)
  );
}

function assetSourceInfo(assetOrSource = {}) {
  const source =
    typeof assetOrSource === "string"
      ? assetOrSource
      : String(assetOrSource.source || assetOrSource.adapterId || assetOrSource.type || assetOrSource.name || "");
  const name = typeof assetOrSource === "string" ? "" : String(assetOrSource.name || "");
  const sourceText = source.toLowerCase();
  const nameText = name.toLowerCase();

  if (sourceText.includes("browser-relief") || nameText === "image_relief_model.obj") {
    return {
      label: "本地轻量 fallback",
      status: "review",
      detail: "浏览器从图片/视频像素采样出的低保真高度场，用于预览和流程验证，不是 Hunyuan3D、Tripo 或拍照扫描重建结果。",
      toast: "这是本地轻量 fallback：已生成低保真 OBJ 预览，但还不是真实 AI/扫描工具链输出。",
    };
  }

  if (sourceText.includes("browser-prompt")) {
    return {
      label: "本地提示词 fallback",
      status: "review",
      detail: "浏览器把文字提示映射成简单程序化 OBJ，用于离线预览和流程验证，不是 Hunyuan3D 或 Tripo 质量的 AI 生成模型。",
      toast: "这是本地提示词 fallback：已生成简单 OBJ 草模，但还不是真实 AI 工具链输出。",
    };
  }

  if (sourceText.includes("local-primitive") || nameText === "local_prompt_model.obj") {
    return {
      label: "本地程序化 fallback",
      status: "review",
      detail: "后端 local-primitive 或浏览器提示词生成的程序化 OBJ，可用于端到端验证，不代表真实 image-to-3D 模型质量。",
      toast: "这是本地程序化 fallback：可预览、可下载，但不能作为第一阶段真实工具链成果。",
    };
  }

  if (sourceText.includes("stub") || nameText.includes("stub")) {
    return {
      label: "协议 stub",
      status: "review",
      detail: "这是协议测试产物，只证明 adapter 通路可走通，不代表真实 3D 生成服务已接入。",
      toast: "这是协议 stub 产物，只用于验证通路。",
    };
  }

  return null;
}

function assetDisplayStatus(asset = {}) {
  return assetSourceInfo(asset)?.status || asset.status || "ready";
}

function assetMetaLine(asset = {}) {
  const sourceInfo = assetSourceInfo(asset);
  return [asset.libraryKind, assetDisplayStatus(asset), asset.type, asset.texture ? "含纹理材质" : null, sourceInfo?.label, asset.version]
    .filter(Boolean)
    .join(" · ");
}

function assetSourceNote(asset = {}) {
  const sourceInfo = assetSourceInfo(asset);
  return sourceInfo?.detail || "";
}

function collectGeneratedAssets(runFilter = null) {
  const runs = runFilter ? [runFilter] : state.runs;
  return runs
    .flatMap((run) =>
      (Array.isArray(run?.artifacts) ? run.artifacts : []).map((artifact) => ({
        ...artifact,
        runId: artifact.runId || run.id,
        runTitle: run.title,
      })),
    )
    .filter((asset) => asset && asset.name && isModelAsset(asset) && !isInternalArtifact(asset));
}

function buildAssetManifestSnapshot() {
  const inputItems = (state.uploads || []).map((asset, index) => ({
    index: index + 1,
    id: asset.id || `upload-${index + 1}`,
    label: asset.name,
    type: asset.type || "asset",
    quantity: formatBytes(asset.size),
    status: asset.status || "ready",
    stage: "uploaded input",
    detail: asset.path || asset.url || "browser local input",
  }));
  const generatedItems = collectGeneratedAssets().map((asset, index) => ({
    index: inputItems.length + index + 1,
    id: asset.id || `${asset.runId || "run"}-${index + 1}`,
    label: asset.name,
    type: asset.type || "model",
    quantity: formatBytes(asset.size),
    status: assetDisplayStatus(asset),
    stage: asset.runId || "generated",
    detail: assetSourceNote(asset) || asset.url || asset.path || "generated result",
  }));
  const items = [...inputItems, ...generatedItems];
  const score = items.length ? average(items.map((asset) => assetStatusScore(asset.status))) : 0;
  return {
    score,
    label: readinessLabel(score),
    ready: items.filter((asset) => asset.status === "ready").length,
    review: items.filter((asset) => asset.status === "review").length,
    missing: items.filter((asset) => asset.status === "missing").length,
    items,
  };
}

function renderAssetInputs() {
  const workflow = workflows[state.method];
  const metrics = calculateMetrics();
  const readiness = average(metrics);
  elements.handoffStatus.textContent = readinessLabel(readiness);
  elements.handoffStatus.style.background = scoreColor(readiness);
  elements.assetInputList.innerHTML = workflow.assetInputs
    .map(
      ([title, detail, status]) => `
        <div class="asset-input-card">
          <span>${status}</span>
          <strong>${title}</strong>
          <small>${detail}</small>
        </div>
      `,
    )
    .join("");
  elements.backendHandoff.innerHTML = [
    ["Project", state.projectId],
    ["Adapter", workflow.adapter],
    ["Payload", `${state.sourceType} -> ${state.targetOutput}`],
    ["Quality gate", `${readiness}% ${readinessLabel(readiness)}`],
  ]
    .map(
      ([label, value]) => `
        <div class="handoff-field">
          <span>${label}</span>
          <strong>${value}</strong>
        </div>
      `,
    )
    .join("");
}

function renderAssetManifest() {
  const manifest = buildAssetManifestSnapshot();
  elements.assetManifestStatus.textContent = manifest.items.length ? `${manifest.items.length} 个素材` : "等待素材";
  elements.assetManifestStatus.style.background = manifest.items.length ? "var(--blue)" : "var(--muted)";
  elements.assetManifestSummary.innerHTML = [
    ["Inputs", `${state.uploads.length} files`],
    ["Generated", `${collectGeneratedAssets().length} models`],
    ["Ready", `${manifest.ready} assets`],
    ["Review", `${manifest.review} assets`],
  ]
    .map(
      ([label, value]) => `
        <div class="manifest-stat">
          <span>${label}</span>
          <strong>${value}</strong>
        </div>
      `,
    )
    .join("");
  elements.sampleAssetList.innerHTML = "";
  renderUploadedAssets();
}

function formatBytes(bytes = 0) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}

function uploadStatusLabel(asset) {
  if (asset.path) return "stored";
  if (asset.source === "browser-local") return "local";
  return asset.status || "ready";
}

function isServerStoredUpload(asset = {}) {
  return asset.source !== "browser-local" && Boolean(asset.id || asset.storedName || asset.path || asset.url);
}

function isGraphdecoPointCloudUpload(asset = {}) {
  return artifactExtension(asset.name) === "ply";
}

function isGraphdecoTrainingLogUpload(asset = {}) {
  const name = String(asset.name || "").toLowerCase();
  return artifactExtension(name) === "json" && (name === "training_log.json" || (name.includes("train") && name.includes("log")));
}

function graphdecoImportUploads() {
  return (state.uploads || []).filter(
    (asset) => isServerStoredUpload(asset) && (isGraphdecoPointCloudUpload(asset) || isGraphdecoTrainingLogUpload(asset)),
  );
}

function renderUploadedAssets() {
  const uploads = state.uploads || [];
  const graphdecoCandidates = graphdecoImportUploads();
  const canImportGraphdeco =
    state.method === "gaussian" &&
    isHttpServed() &&
    !isGenerationPending() &&
    graphdecoCandidates.some((asset) => isGraphdecoPointCloudUpload(asset));
  if (elements.importGraphdecoButton) {
    elements.importGraphdecoButton.hidden = !(state.method === "gaussian" && graphdecoCandidates.some((asset) => isGraphdecoPointCloudUpload(asset)));
    elements.importGraphdecoButton.disabled = !canImportGraphdeco;
  }
  if (elements.importGraphdecoPathButton) {
    elements.importGraphdecoPathButton.hidden = !(state.method === "gaussian" && isHttpServed());
    elements.importGraphdecoPathButton.disabled = state.method !== "gaussian" || !isHttpServed() || isGenerationPending();
  }
  elements.assetUploadStatus.textContent = uploads.length ? `${uploads.length} 个素材已选择` : "还没有上传素材";
  elements.uploadedAssetList.innerHTML = uploads.length
    ? uploads
        .map(
          (asset) => {
            const key = encodeURIComponent(assetKey(asset));
            return `
            <div class="uploaded-asset-card">
              <div class="uploaded-asset-card-head">
                <span>${asset.type || "asset"} · ${formatBytes(asset.size)}</span>
                <button type="button" class="uploaded-asset-delete" data-upload-action="delete" data-upload-key="${key}" title="删除这个上传素材">删除</button>
              </div>
              <strong>${asset.name}</strong>
              <small>${uploadStatusLabel(asset)}</small>
            </div>
          `;
          },
        )
        .join("")
    : `
      <div class="uploaded-asset-card is-empty">
        <span>等待输入</span>
        <strong>还没有上传资产</strong>
        <small>可上传图片、短视频、GLB/OBJ/STL/PLY/Splat 或轻量元数据文件。</small>
      </div>
    `;
}

function findUploadByKey(key) {
  return (state.uploads || []).find((asset) => assetKey(asset) === key || asset.id === key || asset.storedName === key) || null;
}

function sameUploadedAsset(asset = {}, target = {}) {
  if (asset.id && target.id && asset.id === target.id) return true;
  if (asset.storedName && target.storedName && asset.storedName === target.storedName) return true;
  if (asset.path && target.path && asset.path === target.path) return true;
  return assetKey(asset) === assetKey(target);
}

function removeUploadFromLocalState(upload) {
  const removedKey = assetKey(upload);
  if (upload.localObjectUrl) URL.revokeObjectURL(upload.localObjectUrl);
  state.uploads = (state.uploads || []).filter((asset) => !sameUploadedAsset(asset, upload));
  state.runs = (state.runs || []).map((run) => ({
    ...run,
    inputArtifacts: (Array.isArray(run.inputArtifacts) ? run.inputArtifacts : []).filter((asset) => !sameUploadedAsset(asset, upload)),
  }));
  if (state.selectedAssetKey === removedKey) state.selectedAssetKey = null;
  if (state.previewModel?.key === removedKey) state.previewModel = null;
}

function getToolchainBridge(method = state.method) {
  return toolchainRegistry[method] || toolchainRegistry.scan;
}

function buildToolchainSnapshot(method = state.method) {
  const bridge = getToolchainBridge(method);
  return {
    service: bridge.service,
    layers: bridge.layers.map(([layer, title, detail]) => ({ layer, title, detail })),
    tools: bridge.tools.map(({ layer, name, adapterId, kind, url, detail, io }) => ({ layer, name, adapterId, kind, url, detail, io })),
    viewer: { ...bridge.viewer },
  };
}

function renderToolLink(url, label = "Open") {
  if (!url) return "";
  return `<a href="${url}" target="_blank" rel="noreferrer">${label}</a>`;
}

function artifactWebUrl(artifact) {
  if (artifact.url) return artifact.url;
  if (artifact.localObjectUrl) return artifact.localObjectUrl;
  if (artifact.path) {
    const index = String(artifact.path).indexOf("/artifacts/");
    if (index >= 0) return String(artifact.path).slice(index);
  }
  return "";
}

function assetKey(asset = {}) {
  return [
    asset.source || asset.libraryKind || "asset",
    asset.runId || "project",
    asset.id || asset.storedName || asset.name || "unnamed",
    artifactWebUrl(asset) || asset.path || "",
  ]
    .join("|")
    .replace(/\s+/g, "-");
}

function previewFormat(asset = {}) {
  const extension = artifactExtension(asset.name);
  if (["glb", "gltf"].includes(extension)) return "playcanvas";
  if (extension === "obj") return "obj";
  if (extension === "ply") return "ply";
  return "";
}

function renderArtifactReference(artifact) {
  const url = artifactWebUrl(artifact);
  if (url) {
    return `<a href="${url}" target="_blank" rel="noreferrer">打开文件</a>`;
  }
  if (artifact.path) return "已保存到本地后端";
  return artifact.source ? `来源：${artifact.source}` : "";
}

function artifactIsManifest(artifact) {
  const name = String(artifact.name || "").toLowerCase();
  const type = String(artifact.type || "").toLowerCase();
  return name.endsWith(".json") || type.includes("manifest") || type.includes("response") || type.includes("plan") || type.includes("report");
}

function renderArtifactActions(artifact) {
  const url = artifactWebUrl(artifact);
  const encodedName = encodeURIComponent(artifact.name || "");
  const encodedKey = encodeURIComponent(assetKey(artifact));
  const canInlinePreview = Boolean(url && previewFormat(artifact));
  return `
    <div class="artifact-actions">
      ${
        canInlinePreview
          ? `<button type="button" data-artifact-action="preview" data-artifact-key="${encodedKey}" data-artifact-name="${encodedName}">预览</button>`
          : url
            ? `<a href="${url}" target="_blank" rel="noreferrer">打开</a>`
            : `<button type="button" disabled>无预览</button>`
      }
      ${url ? `<a href="${url}" download>下载文件</a>` : ""}
      ${artifactIsManifest(artifact) && url ? `<a href="${url}" target="_blank" rel="noreferrer">详情</a>` : ""}
      <button type="button" data-artifact-action="version" data-artifact-key="${encodedKey}" data-artifact-name="${encodedName}">标记版本</button>
    </div>
  `;
}

function renderViewerLinks(viewer) {
  return [
    renderToolLink(viewer.launchUrl, "Launch"),
    renderToolLink(viewer.repoUrl, "Source"),
    renderToolLink(viewer.docsUrl, "Docs"),
  ]
    .filter(Boolean)
    .join("");
}

function runtimeAdapter(adapterId) {
  if (!adapterId || !state.toolchainRuntime?.adapters) return null;
  return state.toolchainRuntime.adapters.find((adapter) => adapter.id === adapterId) || null;
}

function runtimeStatusLabel(status) {
  if (!status) return "planned";
  if (status === "ready") return "ready";
  if (status === "dry-run") return "dry-run";
  if (status === "external-required") return "external GPU";
  if (status === "not-configured") return "not configured";
  return status;
}

function uniqueAdapters(adapters) {
  const seen = new Set();
  return adapters.filter((adapter) => {
    if (!adapter?.id || seen.has(adapter.id)) return false;
    seen.add(adapter.id);
    return true;
  });
}

function workerRoutesForRun(run = getActiveRun()) {
  const method = run?.method || state.method;
  const workflow = workflows[method] || workflows[state.method];
  if (run && Array.isArray(run.workerJobs) && run.workerJobs.length) return run.workerJobs;
  return workflow.workerRoutes || [];
}

function bridgeAdapterIds(method = state.method) {
  return new Set(
    (getToolchainBridge(method).tools || [])
      .map((tool) => tool.adapterId)
      .filter(Boolean),
  );
}

function selectableAdaptersForRun(run = getActiveRun()) {
  const runtimeAdapters = state.toolchainRuntime?.adapters || [];
  if (!runtimeAdapters.length) return [];
  const method = run?.method || state.method;
  const routeWorkers = new Set(workerRoutesForRun(run).map((route) => route.worker).filter(Boolean));
  const bridgeIds = bridgeAdapterIds(method);
  return uniqueAdapters(
    runtimeAdapters.filter(
      (adapter) => routeWorkers.has(adapter.worker) || bridgeIds.has(adapter.id) || adapter.method === method,
    ),
  );
}

function nextAdapterWorkerJob(run, adapters) {
  if (!run) return null;
  const adapterWorkers = new Set(adapters.map((adapter) => adapter.worker));
  const jobs = Array.isArray(run.workerJobs) ? run.workerJobs : [];
  return (
    jobs.find((job) => job.status !== "done" && adapterWorkers.has(job.worker)) ||
    jobs.find((job) => adapterWorkers.has(job.worker)) ||
    null
  );
}

function selectAdapterForRun(run = getActiveRun()) {
  const adapters = selectableAdaptersForRun(run);
  const current = adapters.find((adapter) => adapter.id === state.selectedAdapterId);
  if (current) return { adapters, adapter: current };

  const nextJob = nextAdapterWorkerJob(run, adapters);
  const jobAdapter =
    nextJob &&
    (adapters.find((adapter) => adapter.worker === nextJob.worker && adapter.status === "ready") ||
      adapters.find((adapter) => adapter.worker === nextJob.worker));
  const adapter = jobAdapter || adapters.find((item) => item.status === "ready") || adapters[0] || null;
  state.selectedAdapterId = adapter?.id || null;
  return { adapters, adapter };
}

function adapterRequirementLabel(adapter) {
  if (!adapter) return "no adapter";
  if (adapter.status === "ready" && adapter.safeLocal) return "local";
  if (adapter.status === "ready" && adapter.endpointEnv) return `${adapter.endpointEnv} configured`;
  if (adapter.endpointEnv) return `set ${adapter.endpointEnv}`;
  if (adapter.apiKeyEnv) return `set ${adapter.apiKeyEnv}`;
  if (adapter.requiresCuda) return "external NVIDIA/CUDA worker";
  return runtimeStatusLabel(adapter.status);
}

function findJobForAdapter(run, adapter) {
  if (!run || !adapter) return null;
  return (Array.isArray(run.workerJobs) ? run.workerJobs : []).find((job) => job.worker === adapter.worker) || null;
}

function ensureRunHasAdapterJob(run, adapter) {
  if (!run || !adapter || findJobForAdapter(run, adapter)) return;
  const output = adapter.outputs?.[0] || "adapter artifact";
  run.workerJobs = [
    ...(Array.isArray(run.workerJobs) ? run.workerJobs : []),
    {
      endpoint: `POST /api/projects/:projectId/runs/:runId/jobs/${adapter.worker}/execute`,
      worker: adapter.worker,
      resource: adapter.safeLocal ? "local adapter" : "external adapter",
      output,
      contract: adapter.reason,
      status: "queued",
      progress: 0,
    },
  ];
  addRunEvent(run, "toolchain.adapter.queued", `${adapter.id} queued`, `${adapter.label} was added to this run.`);
}

function renderAdapterConsole(run = getActiveRun()) {
  const { adapters, adapter } = selectAdapterForRun(run);
  const httpServed = isHttpServed();
  const generationPending = isGenerationPending();
  const runtimeLabel = state.toolchainRuntime?.profile
    ? `${state.toolchainRuntime.profile.gpu} · ${state.toolchainRuntime.profile.memoryGb}GB`
    : httpServed
      ? "runtime checking"
      : "platform API required";

  elements.adapterConsoleHint.textContent = run
    ? `${run.id} · ${runtimeLabel}`
    : `${workflows[state.method].title} · ${runtimeLabel}`;
  elements.adapterSelect.disabled = adapters.length === 0;
  elements.adapterSelect.innerHTML = adapters.length
    ? adapters
        .map(
          (item) => `
            <option value="${item.id}">${item.label} · ${runtimeStatusLabel(item.status)}</option>
          `,
        )
        .join("")
    : `<option value="">No registered adapter</option>`;
  elements.adapterSelect.value = adapter?.id || "";
  elements.executeAdapterButton.disabled = generationPending || !run || !adapter || !httpServed;
  elements.executeAdapterButton.textContent = generationPending ? "生成中..." : adapter ? `执行 ${adapter.id}` : "执行 Adapter";

  if (!adapter) {
    elements.adapterPlan.innerHTML = `
      <div class="adapter-plan-card">
        <span>Adapter</span>
        <strong>当前流程暂无已注册 adapter</strong>
        <small>可先切换到 AI 图转 3D、3D Gaussian 或资产验证流程。</small>
      </div>
    `;
    elements.adapterResult.innerHTML = "";
    return;
  }

  const job = findJobForAdapter(run, adapter);
  const adapterJob = job?.adapterJob?.adapterId === adapter.id ? job.adapterJob : null;
  const artifacts = adapterJob?.artifacts || [];
  const logs = adapterJob?.logs || [];

  elements.adapterPlan.innerHTML = [
    ["Status", runtimeStatusLabel(adapter.status)],
    ["Level", adapter.integrationLevel || "planned"],
    ["Worker", adapter.worker],
    ["Requirement", adapterRequirementLabel(adapter)],
    ...(adapter.id === "hunyuan3d"
      ? [["Texture", adapter.textureDefault ? "所有运行默认生成纹理（需要 NVIDIA/CUDA Paint 服务）" : "选择“贴图优先”时启用（需要 NVIDIA/CUDA Paint 服务）"]]
      : []),
    ["Output", adapter.outputs?.join(", ") || job?.output || "artifact"],
  ]
    .map(
      ([label, value]) => `
        <div class="adapter-plan-card">
          <span>${label}</span>
          <strong>${value}</strong>
        </div>
      `,
    )
    .join("");

  if (!run) {
    elements.adapterResult.innerHTML = `
      <div class="adapter-result-empty">
        <span>waiting</span>
        <strong>先启动一次 WorkflowRun</strong>
      </div>
    `;
    return;
  }

  if (!adapterJob) {
    const pendingStatus = generationStatusText(run.id);
    elements.adapterResult.innerHTML = `
      <div class="adapter-result-empty">
        <span>${pendingStatus ? "running" : job?.status || "queued"}</span>
        <strong>${pendingStatus || adapter.label}</strong>
        <small>${pendingStatus ? "真实模型返回前请保持页面打开；Hunyuan 可能需要 60 秒以上。" : adapter.reason}</small>
      </div>
    `;
    return;
  }

  elements.adapterResult.innerHTML = `
    <div class="adapter-result-summary">
      <span>${adapterJob.status} · ${adapterJob.mode}</span>
      <strong>${adapterJob.tool}</strong>
      <small>${adapterJob.startedAt || ""}${adapterJob.completedAt ? ` -> ${adapterJob.completedAt}` : ""}</small>
    </div>
    <div class="adapter-log-list">
      ${logs.map((line) => `<code>${line}</code>`).join("")}
    </div>
    <div class="adapter-artifact-list">
      ${
        artifacts.length
          ? artifacts
              .map(
                (artifact) => {
                  const artifactForActions = {
                    ...artifact,
                    runId: run.id,
                    libraryKind: "生成模型",
                  };
                  return `
                  <div>
                    <span>${artifact.type || "artifact"}</span>
                    <strong>${artifact.name}</strong>
                    <small>${renderArtifactReference(artifact)}</small>
                    ${renderArtifactActions(artifactForActions)}
                  </div>
                `;
                },
              )
              .join("")
          : `<div><span>artifact</span><strong>none yet</strong></div>`
      }
    </div>
  `;
}

function renderToolchainBridge() {
  const bridge = getToolchainBridge();
  const runtimeProfile = state.toolchainRuntime?.profile;
  const runtimeSuffix = runtimeProfile ? `${runtimeProfile.gpu} · ${runtimeProfile.memoryGb}GB` : "runtime local";
  elements.architectureStatus.textContent = `${bridge.tools.length} tools · ${bridge.service} · ${runtimeSuffix}`;
  elements.architectureFlow.innerHTML = bridge.layers
    .map(
      ([layer, title, detail], index) => `
        <div class="architecture-node">
          <span>${index + 1}. ${layer}</span>
          <strong>${title}</strong>
          <small>${detail}</small>
        </div>
      `,
    )
    .join("");

  elements.toolchainList.innerHTML = bridge.tools
    .map(
      (tool) => {
        const adapter = runtimeAdapter(tool.adapterId);
        return `
        <article class="toolchain-card">
          <div class="toolchain-card-head">
            <span>${tool.layer}</span>
            <em>${runtimeStatusLabel(adapter?.status || tool.kind)}</em>
          </div>
          <strong>${tool.name}</strong>
          <small>${adapter?.reason || tool.detail}</small>
          <div class="toolchain-meta">
            <span>${tool.io}</span>
            ${adapter ? `<span>${adapter.id}</span>` : ""}
            ${adapter?.integrationLevel ? `<span>${adapter.integrationLevel}</span>` : ""}
            ${renderToolLink(tool.url, "Source")}
          </div>
        </article>
      `;
      },
    )
    .join("");

  elements.viewerBridge.innerHTML = `
    <div>
      <span>Viewer / Demo</span>
      <strong>${bridge.viewer.name}</strong>
      <small>${bridge.viewer.detail}</small>
    </div>
    <div class="viewer-bridge-actions">
      <span>${bridge.viewer.output}</span>
      <span>${bridge.viewer.embedMode}</span>
      ${(bridge.viewer.acceptedInputs || []).map((input) => `<span>${input}</span>`).join("")}
      ${renderViewerLinks(bridge.viewer)}
    </div>
  `;
}

function buildDispatchPayload(workflow, readiness) {
  const routeComparison = calculateRouteComparisons();
  const selectedRouteRank = routeComparison.findIndex((route) => route.method === state.method) + 1;
  const assetManifest = buildAssetManifestSnapshot();
  const toolchain = buildToolchainSnapshot(state.method);
  return {
    projectId: state.projectId,
    method: state.method,
    adapter: workflow.adapter,
    service: toolchain.service,
    toolchain,
    sourceType: state.sourceType,
    targetOutput: state.targetOutput,
    config: {
      captureViews: state.photoCount,
      overlap: state.overlap,
      gpuMemoryGb: state.gpuMemory,
      qualityTarget: state.qualityTarget,
    },
    generation: {
      mode: state.generationMode,
      brief: state.generationBrief,
      targetOutput: state.targetOutput,
      sourceType: state.sourceType,
    },
    assetInputs: workflow.assetInputs.map(([title, detail, requirement]) => ({
      title,
      requirement,
      detail,
    })),
    inputArtifacts: state.uploads,
    assetManifest,
    workerRoutes: workflow.workerRoutes.map(({ endpoint, worker, output }) => ({
      endpoint,
      worker,
      output,
    })),
    validationGates: workflow.validationGates.map(([id, label, threshold]) => ({
      id,
      label,
      threshold,
    })),
    qualityGate: {
      score: readiness,
      label: readinessLabel(readiness),
    },
    routeAdvisor: {
      recommendedMethod: routeComparison[0].method,
      recommendedTitle: routeComparison[0].shortTitle,
      selectedMethodRank: selectedRouteRank,
      candidates: routeComparison.map(({ method, shortTitle, score, status, reason }) => ({
        method,
        title: shortTitle,
        score,
        status,
        reason,
      })),
    },
    expectedArtifacts: workflow.artifacts,
  };
}

function createWorkerJobs(workflow) {
  return workflow.workerRoutes.map((route) => ({ ...route, status: "queued", progress: 0 }));
}

function gateState(score, threshold) {
  if (score >= threshold) return "pass";
  if (score >= threshold - 10) return "review";
  return "blocked";
}

function gateLabel(stateName) {
  if (stateName === "pass") return "Pass";
  if (stateName === "review") return "Review";
  return "Blocked";
}

function stripWorkerFailureDetail(detail = "") {
  return String(detail).replace(/\s*Worker [^.]+ failed and needs retry\./g, "").trim();
}

function buildValidationGates(workflow, metrics, readiness, workerJobs = []) {
  const workerCompleteBonus = workerJobs.length && workerJobs.every((job) => job.status === "done") ? 8 : 0;
  return workflow.validationGates.map(([id, label, threshold, detail], index) => {
    const score = clamp((metrics[index] || readiness) + workerCompleteBonus, 0, 100);
    const stateName = gateState(score, threshold);
    return { id, label, threshold, detail, score, state: stateName };
  });
}

function syncRunFromWorkerJobs(run) {
  const jobs = run.workerJobs || [];
  const doneJobs = jobs.filter((job) => job.status === "done").length;
  const runningJob = jobs.find((job) => job.status === "running" || job.status === "review" || job.status === "failed");
  const failedJob = jobs.find((job) => job.status === "failed");
  const completion = jobs.length ? Math.round((doneJobs / jobs.length) * 100) : 0;
  const stageOffset = run.stages.length > jobs.length ? 1 : 0;
  const activeJobIndex = runningJob ? jobs.indexOf(runningJob) : -1;
  const activeStageIndex = activeJobIndex >= 0 ? Math.min(activeJobIndex + stageOffset, run.stages.length - 1) : -1;
  const doneStageLimit = completion >= 100 ? run.stages.length : Math.min(doneJobs + stageOffset, run.stages.length);

  run.stages = run.stages.map((stage, index) => {
    if (index < doneStageLimit) return { ...stage, status: "done", progress: 100 };
    if (index === activeStageIndex && runningJob) return { ...stage, status: runningJob.status, progress: runningJob.progress };
    return stage.status === "done" ? stage : { ...stage, status: "queued", progress: 0 };
  });

  run.artifacts = run.artifacts.map((artifact, index) => ({
    ...artifact,
    status: index < doneJobs ? "ready" : completion >= 67 ? "draft" : "pending",
  }));

  run.validationReport = run.validationReport.map((item, index) => ({
    ...item,
    score: clamp(item.score + (completion >= 100 ? 8 : doneJobs * 2), 0, 100),
    result: readinessLabel(clamp(item.score + (completion >= 100 ? 8 : doneJobs * 2), 0, 100)),
  }));

  if (completion >= 100) {
    run.readiness = clamp(Math.max(run.readiness, 92), 0, 100);
  }
  const workflow = workflows[run.method] || workflows[state.method];
  const gateMetrics = run.validationReport.map((item) => item.score);
  run.validationGates = buildValidationGates(workflow, gateMetrics, run.readiness, jobs);
  if (failedJob && run.validationGates.length) {
    const failedGateIndex = Math.min(Math.max(jobs.indexOf(failedJob), 0), run.validationGates.length - 1);
    const failedGate = run.validationGates[failedGateIndex];
    const baseDetail = stripWorkerFailureDetail(failedGate.detail);
    run.validationGates[failedGateIndex] = {
      ...failedGate,
      score: clamp(Math.min(failedGate.score, failedGate.threshold - 12), 0, 100),
      state: "blocked",
      detail: `${baseDetail} Worker ${failedJob.worker} failed and needs retry.`,
    };
  }
  run.exportReadiness = failedJob ? "blocked" : run.validationGates.every((gate) => gate.state === "pass") ? "ready" : run.validationGates.some((gate) => gate.state === "blocked") ? "blocked" : "review";
}

function renderWorkerOrchestration() {
  const workflow = workflows[state.method];
  const metrics = calculateMetrics();
  const readiness = average(metrics);
  const payload = buildDispatchPayload(workflow, readiness);

  elements.orchestrationStatus.textContent = `${workflow.workerRoutes.length} routes`;
  elements.workerRouteList.innerHTML = workflow.workerRoutes
    .map(
      (route, index) => `
        <div class="worker-route-card">
          <span>${index + 1}. ${route.worker}</span>
          <strong>${route.endpoint}</strong>
          <small>${route.contract}</small>
          <div class="route-meta">
            <span>${route.resource}</span>
            <span>${route.output}</span>
          </div>
        </div>
      `,
    )
    .join("");
  elements.apiPayloadPreview.textContent = JSON.stringify(payload, null, 2);
}

function renderMethodComparison(routeComparison = calculateRouteComparisons()) {
  const bestRoute = routeComparison[0];
  const selectedRoute = routeComparison.find((route) => route.method === state.method) || bestRoute;
  elements.routeAdvisorStatus.textContent = `${bestRoute.score}% ${bestRoute.status}`;
  elements.routeAdvisorStatus.style.background = scoreColor(bestRoute.score);
  elements.routeAdvisorSummary.innerHTML = `
    <div>
      <span>当前推荐</span>
      <strong>${bestRoute.shortTitle}</strong>
      <small>${bestRoute.reason}</small>
    </div>
    <div>
      <span>已选路线</span>
      <strong>${selectedRoute.shortTitle} · ${selectedRoute.score}%</strong>
      <small>${selectedRoute.nextAction}</small>
    </div>
  `;
  elements.methodComparisonGrid.innerHTML = routeComparison
    .map(
      (route, index) => `
        <button class="route-option-card ${route.method === state.method ? "is-active" : ""} ${index === 0 ? "is-best" : ""}" type="button" data-route-method="${route.method}" aria-pressed="${route.method === state.method}">
          <span class="route-rank">${index + 1}</span>
          <div class="route-card-head">
            <span>${route.code}</span>
            <strong>${route.shortTitle}</strong>
            <em>${route.status}</em>
          </div>
          <div class="route-score-line" style="--metric-color: ${scoreColor(route.score)}">
            <span style="--value: ${route.score}%"></span>
          </div>
          <div class="route-factor-list">
            <span>素材 ${route.inputScore}%</span>
            <span>GPU ${route.gpuScore}%</span>
            <span>输出 ${route.outputScore}%</span>
            <span>质量 ${route.qualityScore}%</span>
          </div>
          <small>${route.nextAction}</small>
        </button>
      `,
    )
    .join("");
}

function renderRunHistory() {
  elements.storageStatus.textContent = state.runs.length ? `${state.runs.length} 条记录` : "本地保存";
  if (state.runs.length === 0) {
    elements.runHistory.innerHTML = `
      <div class="run-history-button is-active is-empty">
        <span>暂无记录</span>
        <strong>生成一次模型后保存</strong>
      </div>
    `;
    return;
  }

  elements.runHistory.innerHTML = state.runs
    .slice(0, 6)
    .map(
      (run) => {
        const pendingStatus = generationStatusText(run.id);
        const deleteDisabled = isGenerationPending() ? "disabled" : "";
        return `
        <div class="run-history-button ${run.id === state.activeRunId ? "is-active" : ""} ${pendingStatus ? "is-running" : ""}">
          <button class="run-history-select" type="button" data-run-id="${run.id}">
            <span>${run.id} · ${run.createdAt}</span>
            <strong>${run.title}</strong>
            <span>${pendingStatus || `${collectGeneratedAssets(run).length} 个模型 · ${run.targetLabel}`}</span>
          </button>
          <button class="run-history-delete" type="button" data-run-action="delete" data-run-id="${run.id}" title="删除这条生成记录" ${deleteDisabled}>删除</button>
        </div>
      `;
      },
    )
    .join("");
}

function createWorkflowRun() {
  const workflow = workflows[state.method];
  const metrics = calculateMetrics();
  const readiness = average(metrics);
  const dispatchPayload = buildDispatchPayload(workflow, readiness);
  const toolchain = buildToolchainSnapshot(state.method);
  const workerJobs = createWorkerJobs(workflow);
  const validationGates = buildValidationGates(workflow, metrics, readiness, workerJobs);
  const sourceLabel = getSelectedText(elements.sourceType);
  const targetLabel = getSelectedText(elements.targetOutput);
  const runNumber = String(state.runs.length + 1).padStart(3, "0");
  const createdAt = new Date();

  const stages = workflow.steps.map(([title, detail, output]) => ({ title, detail, output, status: "queued", progress: 0 }));

  const run = {
    id: `${state.method.toUpperCase()}-${runNumber}`,
    method: state.method,
    title: workflow.title,
    adapter: workflow.adapter,
    service: toolchain.service,
    createdAt: createdAt.toLocaleString("zh-CN", { hour12: false }),
    sourceLabel,
    targetLabel,
    assetInputs: workflow.assetInputs.map(([title, detail, status]) => ({ title, detail, status })),
    inputArtifacts: state.uploads,
    assetManifest: buildAssetManifestSnapshot(),
    config: {
      photoCount: state.photoCount,
      overlap: state.overlap,
      gpuMemory: state.gpuMemory,
      qualityTarget: state.qualityTarget,
      generationMode: state.generationMode,
      generationBrief: state.generationBrief,
    },
    generation: {
      mode: state.generationMode,
      brief: state.generationBrief,
      targetOutput: state.targetOutput,
      sourceType: state.sourceType,
    },
    readiness: 0,
    toolchain,
    stages,
    workerJobs,
    validationGates,
    exportReadiness: "review",
    validationReport: [],
    artifacts: [],
    backendPayload: {
      sourceType: state.sourceType,
      targetOutput: state.targetOutput,
      generationMode: state.generationMode,
      generationBrief: state.generationBrief,
      adapter: workflow.adapter,
      service: toolchain.service,
      toolchain,
      qualityGate: readinessLabel(readiness),
      dispatch: dispatchPayload,
    },
    eventLog: [],
  };
  addRunEvent(run, "run.created", `${run.id} created`, `${workflow.workerRoutes.length} worker jobs prepared for ${workflow.adapter}.`);
  return run;
}

function hasGenerationInput() {
  const brief = normalizeBrief(state.generationBrief);
  const textOnly = state.method === "image3d" && state.sourceType === "text-prompt" && brief.length > 0;
  return textOnly || state.uploads.length > 0;
}

function missingInputMessage() {
  if (state.method === "image3d" && state.sourceType === "text-prompt") {
    return "请先填写文字提示词，再生成 3D 模型。";
  }
  return "请先上传图片、视频或已有模型文件，再生成。";
}

function pickExecutableAdapter(run) {
  const adapters = state.toolchainRuntime?.adapters || [];
  const ready = (id) => adapters.find((adapter) => adapter.id === id && adapter.status === "ready");
  if (run.method === "image3d") return ready("hunyuan3d") || ready("local-primitive") || ready("tripo") || null;
  if (run.method === "gaussian") return ready("graphdeco-3dgs") || null;
  if (run.method === "optimize") return ready("qa-light") || ready("qa-tools") || null;
  return null;
}

async function persistRunToPlatformApi(run) {
  if (!isHttpServed()) return null;
  return requestPlatformApi(platformApiProjectPath("/runs"), {
    method: "POST",
    body: JSON.stringify({ run }),
  });
}

function isVisualInputAsset(asset = {}) {
  const extension = artifactExtension(asset.name);
  const type = String(asset.type || "").toLowerCase();
  return type === "image" || type === "video" || ["png", "jpg", "jpeg", "webp", "mp4", "mov", "webm"].includes(extension);
}

function findPrimaryVisualInput() {
  return (state.uploads || []).find((asset) => isVisualInputAsset(asset) && artifactWebUrl(asset)) || null;
}

function waitForMedia(target, eventName, timeoutMs = 9000) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("素材读取超时。"));
    }, timeoutMs);
    const cleanup = () => {
      window.clearTimeout(timer);
      target.removeEventListener(eventName, resolveHandler);
      target.removeEventListener("error", errorHandler);
    };
    const resolveHandler = () => {
      cleanup();
      resolve();
    };
    const errorHandler = () => {
      cleanup();
      reject(new Error("素材无法读取。"));
    };
    target.addEventListener(eventName, resolveHandler, { once: true });
    target.addEventListener("error", errorHandler, { once: true });
  });
}

function drawCoverFrame(source, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const sourceWidth = source.videoWidth || source.naturalWidth || width;
  const sourceHeight = source.videoHeight || source.naturalHeight || height;
  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  ctx.drawImage(source, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  return canvas;
}

async function canvasFromVisualAsset(asset, size = 48) {
  const url = artifactWebUrl(asset);
  if (!url) throw new Error("没有可读取的图片或视频链接。");
  const type = String(asset.type || "").toLowerCase();
  const extension = artifactExtension(asset.name);

  if (type === "video" || ["mp4", "mov", "webm"].includes(extension)) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    await waitForMedia(video, "loadeddata", 12000);
    return drawCoverFrame(video, size, size);
  }

  const image = new Image();
  image.decoding = "async";
  image.src = url;
  if (image.decode) await image.decode();
  else await waitForMedia(image, "load", 9000);
  return drawCoverFrame(image, size, size);
}

function reliefObjFromPixels(pixels, width, height, asset, run) {
  const grid = 34;
  const vertices = [];
  const faces = [];
  const sample = (x, y) => {
    const px = Math.min(width - 1, Math.max(0, Math.round(x)));
    const py = Math.min(height - 1, Math.max(0, Math.round(y)));
    const index = (py * width + px) * 4;
    const r = pixels[index] || 0;
    const g = pixels[index + 1] || 0;
    const b = pixels[index + 2] || 0;
    const a = (pixels[index + 3] || 255) / 255;
    const brightness = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return { brightness, alpha: a };
  };

  for (let row = 0; row < grid; row += 1) {
    for (let col = 0; col < grid; col += 1) {
      const sx = (col / (grid - 1)) * (width - 1);
      const sy = (row / (grid - 1)) * (height - 1);
      const { brightness, alpha } = sample(sx, sy);
      const x = (col / (grid - 1) - 0.5) * 2;
      const z = (row / (grid - 1) - 0.5) * 2;
      const y = (brightness - 0.42) * 0.62 * alpha;
      vertices.push([x, y, z]);
    }
  }

  for (let row = 0; row < grid - 1; row += 1) {
    for (let col = 0; col < grid - 1; col += 1) {
      const a = row * grid + col;
      faces.push([a, a + 1, a + grid + 1, a + grid]);
    }
  }

  const lines = [
    "# Generated by 3D Construction Platform browser relief generator",
    `# source ${asset.name}`,
    `# run ${run.id}`,
    `# brief ${run.generation?.brief || ""}`,
    "o browser_image_relief",
    ...vertices.map(([x, y, z]) => `v ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`),
    ...faces.map((face) => `f ${face.map((index) => index + 1).join(" ")}`),
    "",
  ];

  return {
    name: "image_relief_model.obj",
    text: lines.join("\n"),
    stats: { vertices: vertices.length, faces: faces.length },
  };
}

function reliefObjFromCanvas(canvas, asset, run) {
  const ctx = canvas.getContext("2d");
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  return reliefObjFromPixels(pixels, canvas.width, canvas.height, asset, run);
}

function textToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  return arrayBufferToBase64(bytes.buffer);
}

function promptShapeFromBrief(brief = "") {
  const text = String(brief).toLowerCase();
  if (/(sphere|ball|orb|圆球|球体|球)/.test(text)) return "sphere";
  if (/(cylinder|can|bottle|vase|cup|mug|teapot|壶|杯|瓶|罐)/.test(text)) return "vessel";
  if (/(cone|pyramid|塔|锥)/.test(text)) return "cone";
  if (/(cube|box|building|house|crate|方块|盒|建筑|房)/.test(text)) return "box";
  return "gem";
}

function browserBoxGeometry({ size = [1, 1, 1], translate = [0, 0, 0] } = {}) {
  const [sx, sy, sz] = size.map((value) => value / 2);
  const [tx, ty, tz] = translate;
  return {
    vertices: [
      [-sx + tx, -sy + ty, -sz + tz],
      [sx + tx, -sy + ty, -sz + tz],
      [sx + tx, sy + ty, -sz + tz],
      [-sx + tx, sy + ty, -sz + tz],
      [-sx + tx, -sy + ty, sz + tz],
      [sx + tx, -sy + ty, sz + tz],
      [sx + tx, sy + ty, sz + tz],
      [-sx + tx, sy + ty, sz + tz],
    ],
    faces: [
      [0, 1, 2, 3],
      [4, 7, 6, 5],
      [0, 4, 5, 1],
      [1, 5, 6, 2],
      [2, 6, 7, 3],
      [3, 7, 4, 0],
    ],
  };
}

function browserCylinderGeometry({ radius = 0.58, height = 1.2, segments = 24, translate = [0, 0, 0], scale = [1, 1, 1] } = {}) {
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
  vertices.push([tx, (-height * sy) / 2 + ty, tz]);
  const topCenter = vertices.length;
  vertices.push([tx, (height * sy) / 2 + ty, tz]);
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    faces.push([index, next, segments + next, segments + index]);
    faces.push([bottomCenter, next, index]);
    faces.push([topCenter, segments + index, segments + next]);
  }
  return { vertices, faces };
}

function browserConeGeometry({ radius = 0.72, height = 1.45, segments = 18, translate = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const vertices = [];
  const faces = [];
  const [tx, ty, tz] = translate;
  const [sx, sy, sz] = scale;
  for (let index = 0; index < segments; index += 1) {
    const angle = (Math.PI * 2 * index) / segments;
    vertices.push([Math.cos(angle) * radius * sx + tx, (-height * sy) / 2 + ty, Math.sin(angle) * radius * sz + tz]);
  }
  const tip = vertices.length;
  vertices.push([tx, (height * sy) / 2 + ty, tz]);
  const center = vertices.length;
  vertices.push([tx, (-height * sy) / 2 + ty, tz]);
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    faces.push([index, next, tip]);
    faces.push([center, next, index]);
  }
  return { vertices, faces };
}

function browserSphereGeometry({ radius = 0.82, rings = 8, segments = 18, scale = [1, 1, 1] } = {}) {
  const vertices = [];
  const faces = [];
  const [sx, sy, sz] = scale;
  for (let ring = 0; ring <= rings; ring += 1) {
    const phi = (Math.PI * ring) / rings;
    for (let index = 0; index < segments; index += 1) {
      const theta = (Math.PI * 2 * index) / segments;
      vertices.push([
        Math.sin(phi) * Math.cos(theta) * radius * sx,
        Math.cos(phi) * radius * sy,
        Math.sin(phi) * Math.sin(theta) * radius * sz,
      ]);
    }
  }
  for (let ring = 0; ring < rings; ring += 1) {
    for (let index = 0; index < segments; index += 1) {
      const next = (index + 1) % segments;
      faces.push([ring * segments + index, ring * segments + next, (ring + 1) * segments + next, (ring + 1) * segments + index]);
    }
  }
  return { vertices, faces };
}

function browserMergeGeometries(parts) {
  const vertices = [];
  const faces = [];
  for (const part of parts) {
    const offset = vertices.length;
    vertices.push(...part.vertices);
    faces.push(...part.faces.map((face) => face.map((index) => index + offset)));
  }
  return { vertices, faces };
}

function browserGeometryForPromptShape(shape) {
  if (shape === "sphere") return browserSphereGeometry({ scale: [1, 0.92, 1] });
  if (shape === "cone") return browserConeGeometry({ radius: 0.72, height: 1.55, segments: 24 });
  if (shape === "box") {
    return browserMergeGeometries([
      browserBoxGeometry({ size: [1.45, 1.1, 1.15] }),
      browserBoxGeometry({ size: [0.92, 0.24, 0.74], translate: [0, 0.68, 0] }),
    ]);
  }
  if (shape === "vessel") {
    return browserMergeGeometries([
      browserCylinderGeometry({ radius: 0.62, height: 1.18, segments: 28, scale: [1, 1, 0.86] }),
      browserCylinderGeometry({ radius: 0.36, height: 0.22, segments: 24, translate: [0, 0.7, 0], scale: [1, 1, 0.86] }),
      browserBoxGeometry({ size: [0.72, 0.18, 0.22], translate: [0.78, 0.2, 0] }),
      browserBoxGeometry({ size: [0.18, 0.82, 0.22], translate: [-0.76, 0, 0] }),
    ]);
  }
  return browserMergeGeometries([
    browserConeGeometry({ radius: 0.72, height: 0.82, segments: 6, translate: [0, 0.42, 0] }),
    browserConeGeometry({ radius: 0.72, height: 0.82, segments: 6, translate: [0, -0.42, 0], scale: [1, -1, 1] }),
  ]);
}

function promptObjFromBrief(brief, run) {
  const normalizedBrief = String(brief || "").trim().slice(0, 700);
  const shape = promptShapeFromBrief(normalizedBrief);
  const geometry = browserGeometryForPromptShape(shape);
  const lines = [
    "# Generated by 3D Construction Platform browser prompt generator",
    "# mode local-procedural",
    "# warning local fallback; not Hunyuan3D or Tripo output",
    `# shape ${shape}`,
    `# run ${run.id}`,
    `# prompt ${normalizedBrief || "not provided"}`,
    "o local_prompt_model",
    ...geometry.vertices.map(([x, y, z]) => `v ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`),
    ...geometry.faces.map((face) => `f ${face.map((index) => index + 1).join(" ")}`),
    "",
  ];
  return {
    name: "local_prompt_model.obj",
    text: lines.join("\n"),
    stats: {
      shape,
      vertices: geometry.vertices.length,
      faces: geometry.faces.length,
    },
  };
}

async function storeGeneratedTextArtifact(run, generated, source = "browser-relief") {
  const sourceInfo = assetSourceInfo(source);
  if (isHttpServed()) {
    const result = await requestPlatformApi(platformApiProjectPath(`/runs/${encodeURIComponent(run.id)}/artifacts`), {
      method: "POST",
      body: JSON.stringify({
        source,
        files: [
          {
            name: generated.name,
            type: "text/plain",
            size: generated.text.length,
            data: textToBase64(generated.text),
          },
        ],
      }),
    });
    replaceWorkflowRun(result.run);
    return result.artifacts?.[0] || result.run?.artifacts?.[0] || null;
  }

  const blob = new Blob([generated.text], { type: "text/plain" });
  const artifact = {
    id: `${run.id}-${Date.now()}`,
    name: generated.name,
    type: sourceInfo ? "local-fallback-mesh" : "mesh",
    size: blob.size,
    status: sourceInfo?.status || "ready",
    source,
    provenance: sourceInfo?.detail || "",
    runId: run.id,
    localObjectUrl: URL.createObjectURL(blob),
    generatedAt: new Date().toISOString(),
  };
  run.artifacts = [artifact, ...(Array.isArray(run.artifacts) ? run.artifacts : [])].slice(0, 80);
  return artifact;
}

async function generateBrowserPromptForRun(run) {
  const brief = normalizeBrief(run.generation?.brief || state.generationBrief);
  if (!brief) return null;
  const generated = promptObjFromBrief(brief, run);
  const artifact = await storeGeneratedTextArtifact(run, generated, "browser-prompt");
  const activeRun = getActiveRun();
  if (activeRun) {
    addRunEvent(
      activeRun,
      "browser.prompt.generated",
      `${generated.name} 本地 fallback 已生成`,
      `程序化 ${generated.stats.shape} 草模，${generated.stats.vertices} vertices / ${generated.stats.faces} faces；不是 Hunyuan3D 或 Tripo 输出。`,
    );
  }
  state.apiStatus = isHttpServed() ? "synced" : "local";
  state.apiMessage = `Local prompt fallback generated ${generated.name}; real image-to-3D backend is still required.`;
  writeProjectStore();
  render();
  if (artifact) await previewAsset(artifact);
  return artifact;
}

async function generateBrowserReliefForRun(run) {
  const asset = findPrimaryVisualInput();
  if (!asset) return null;
  const canvas = await canvasFromVisualAsset(asset);
  const generated = reliefObjFromCanvas(canvas, asset, run);
  const artifact = await storeGeneratedTextArtifact(run, generated);
  const activeRun = getActiveRun();
  if (activeRun) {
    addRunEvent(
      activeRun,
      "browser.relief.generated",
      `${generated.name} 本地 fallback 已生成`,
      `${asset.name} 像素高度场，${generated.stats.vertices} vertices / ${generated.stats.faces} faces；不是 Hunyuan3D、Tripo 或拍照扫描重建结果。`,
    );
  }
  state.apiStatus = isHttpServed() ? "synced" : "local";
  state.apiMessage = `Local browser relief fallback generated ${generated.name} from ${asset.name}; real backend is still required.`;
  writeProjectStore();
  render();
  if (artifact) await previewAsset(artifact);
  return artifact;
}

async function startWorkflowRun() {
  if (isGenerationPending()) {
    showToast(`${generationStatusText()}，请等待当前生成完成。`);
    return;
  }

  if (!hasGenerationInput()) {
    showToast(missingInputMessage());
    return;
  }

  const run = createWorkflowRun();
  state.runs.unshift(run);
  state.activeRunId = run.id;
  const saved = writeProjectStore();
  render();
  beginRunGenerationFeedback(run, { label: "准备提交" });
  showToast(`${run.id} 生成中，正在准备提交。`);

  if (!isHttpServed()) {
    if (state.method === "image3d" && findPrimaryVisualInput()) {
      try {
        const artifact = await generateBrowserReliefForRun(run);
        endRunGenerationFeedback();
        showToast(artifact ? assetSourceInfo(artifact)?.toast || `${artifact.name} 已从图片/视频生成。` : `${run.id} 已创建，本地素材不可读取。`);
      } catch (error) {
        endRunGenerationFeedback();
        showToast(error.message || "图片/视频生成失败。");
      }
      return;
    }
    if (state.method === "image3d" && state.sourceType === "text-prompt") {
      try {
        const artifact = await generateBrowserPromptForRun(run);
        endRunGenerationFeedback();
        showToast(artifact ? assetSourceInfo(artifact)?.toast || `${artifact.name} 已从文字提示生成。` : `${run.id} 已创建，缺少文字提示。`);
      } catch (error) {
        endRunGenerationFeedback();
        showToast(error.message || "文字生成失败。");
      }
      return;
    }
    endRunGenerationFeedback();
    showToast(saved ? `${run.id} 已保存。通过本地 API 打开页面后可执行后端生成。` : `${run.id} 已创建，本浏览器未开放持久化。`);
    return;
  }

  try {
    await persistRunToPlatformApi(run);
    if (!state.toolchainRuntime) await loadToolchainRuntime();
    const adapter = pickExecutableAdapter(run);
    const shouldUseBrowserRelief =
      state.method === "image3d" &&
      findPrimaryVisualInput() &&
      (!adapter || adapter.id !== "hunyuan3d");
    if (shouldUseBrowserRelief) {
      const artifact = await generateBrowserReliefForRun(run);
      endRunGenerationFeedback();
      showToast(artifact ? assetSourceInfo(artifact)?.toast || `${artifact.name} 已从图片/视频生成。` : `${run.id} 已保存，图片/视频素材不可读取。`);
      return;
    }
    if (state.method === "image3d" && state.sourceType === "text-prompt" && !adapter) {
      const artifact = await generateBrowserPromptForRun(run);
      endRunGenerationFeedback();
      showToast(artifact ? assetSourceInfo(artifact)?.toast || `${artifact.name} 已从文字提示生成。` : `${run.id} 已保存，缺少文字提示。`);
      return;
    }

    if (!adapter) {
      endRunGenerationFeedback();
      state.apiStatus = "synced";
      state.apiMessage = `${run.id} saved; generation backend is not configured for ${run.title}.`;
      renderApiSyncPanel();
      showToast(`${run.title} 的真实生成后端还没接通，任务已保存。`);
      return;
    }

    state.selectedAdapterId = adapter.id;
    ensureRunHasAdapterJob(run, adapter);
    writeProjectStore();
    render();
    const workerJob = findJobForAdapter(run, adapter);
    beginRunGenerationFeedback(run, {
      workerJob,
      label: adapter.label,
      eventTitle: `${adapter.label} 生成中`,
      eventDetail: "已提交到本地平台 API，正在等待真实模型返回；Hunyuan official-sync 可能需要 60 秒以上。",
    });
    showToast(`${adapter.label} 生成中，真实模型返回前请稍候。`);
    const result = await executeWorkerWithPlatformApi(run, workerJob.worker, adapter.id);
    endRunGenerationFeedback();
    replaceWorkflowRun(result.run);
    state.apiStatus = "synced";
    state.apiMessage = `${adapter.id} adapter ${result.adapterJob?.status || "completed"}.`;
    writeProjectStore();
    render();
    const previewableAsset = collectGeneratedAssets(result.run).find((asset) => previewFormat(asset));
    if (previewableAsset) previewAsset(previewableAsset);
    showToast(`${adapter.label} 已执行，返回的模型文件会出现在已有资产里。`);
  } catch (error) {
    endRunGenerationFeedback();
    state.apiStatus = "error";
    state.apiMessage = error.message || "Generation request failed.";
    renderApiSyncPanel();
    showToast("生成请求失败，任务已保存在本地。");
  }
}

function markRunWorkerFailed(run, source = "local simulation") {
  const jobs = run.workerJobs || [];
  const failedJob = jobs.find((job) => job.status === "running") || jobs.find((job) => job.status === "review") || jobs.find((job) => job.status === "queued");
  if (!failedJob) {
    addRunEvent(run, "worker.fail.skipped", `${run.id} has no active worker`, "All workers are already done or no retryable worker exists.");
    return false;
  }

  failedJob.status = "failed";
  failedJob.progress = clamp(failedJob.progress || 35, 5, 99);
  failedJob.error = {
    code: "PLATFORM_WORKER_FAILURE",
    message: `${failedJob.worker} failed during ${source}.`,
    retryable: true,
  };
  addRunEvent(run, "worker.failed", `${failedJob.worker} failed`, `${failedJob.error.message} Retry is available.`);
  syncRunFromWorkerJobs(run);
  return true;
}

function retryRunWorker(run, source = "local simulation") {
  const failedJob = (run.workerJobs || []).find((job) => job.status === "failed");
  if (!failedJob) {
    addRunEvent(run, "worker.retry.skipped", `${run.id} has no failed worker`, "Retry was requested but no failed worker exists.");
    return false;
  }

  failedJob.status = "running";
  failedJob.progress = clamp(Math.min(failedJob.progress || 35, 65), 20, 80);
  failedJob.retryCount = (failedJob.retryCount || 0) + 1;
  failedJob.error = null;
  addRunEvent(run, "worker.retrying", `${failedJob.worker} retrying`, `${source} retry #${failedJob.retryCount} started.`);
  syncRunFromWorkerJobs(run);
  return true;
}

async function advanceActiveRun() {
  const run = getActiveRun();
  if (!run) {
    showToast("请先启动一次生成记录。");
    return;
  }

  if (isHttpServed()) {
    try {
      const advancedRun = await advanceRunWithPlatformApi(run);
      replaceWorkflowRun(advancedRun);
      state.apiStatus = "synced";
      state.apiMessage = `Advanced ${advancedRun.id} through local platform API.`;
      writeProjectStore();
      render();
      showToast(`${advancedRun.id} 已由本地平台 API 推进。`);
      return;
    } catch (error) {
      state.apiStatus = "error";
      state.apiMessage = "Platform API advance failed; local queue was used.";
    }
  }

  const jobs = run.workerJobs || [];
  const nextJob = jobs.find((job) => job.status === "running") || jobs.find((job) => job.status === "review") || jobs.find((job) => job.status === "queued");
  if (!nextJob) {
    addRunEvent(run, "run.idle", `${run.id} already complete`, "All worker jobs are done and artifacts are ready for review.");
    writeProjectStore();
    render();
    showToast(`${run.id} 队列已完成。`);
    return;
  }

  if (nextJob.status === "queued") {
    nextJob.status = "running";
    nextJob.progress = 35;
    addRunEvent(run, "worker.started", `${nextJob.worker} started`, `${nextJob.endpoint} -> ${nextJob.output}`);
  } else if (nextJob.status === "running") {
    nextJob.progress = clamp(nextJob.progress + 36, 0, 100);
    if (nextJob.progress >= 100) {
      nextJob.status = "done";
      addRunEvent(run, "worker.completed", `${nextJob.worker} completed`, `${nextJob.output} is available for downstream jobs.`);
    } else {
      addRunEvent(run, "worker.progress", `${nextJob.worker} progressed`, `${nextJob.progress}% complete.`);
    }
  } else if (nextJob.status === "review") {
    nextJob.status = "done";
    nextJob.progress = 100;
    addRunEvent(run, "worker.reviewed", `${nextJob.worker} reviewed`, "Manual review gate accepted in local simulation.");
  }

  syncRunFromWorkerJobs(run);
  if ((run.workerJobs || []).every((job) => job.status === "done") && !(run.eventLog || []).some((event) => event.type === "run.completed")) {
    addRunEvent(run, "run.completed", `${run.id} completed`, "All worker jobs finished; validation report and artifacts are ready.");
  }
  writeProjectStore();
  render();
  showToast(`${run.id} 队列已推进。`);
}

async function failActiveRunWorker() {
  const run = getActiveRun();
  if (!run) {
    showToast("请先启动一次生成记录。");
    return;
  }

  if (isHttpServed()) {
    try {
      const failedRun = await failRunWithPlatformApi(run);
      replaceWorkflowRun(failedRun);
      state.apiStatus = "synced";
      state.apiMessage = `Failed ${failedRun.id} through local platform API.`;
      writeProjectStore();
      render();
      showToast(`${failedRun.id} 已模拟 Worker 失败。`);
      return;
    } catch (error) {
      state.apiStatus = "error";
      state.apiMessage = "Platform API fail failed; local failure was used.";
    }
  }

  const changed = markRunWorkerFailed(run);
  writeProjectStore();
  render();
  showToast(changed ? `${run.id} 已模拟 Worker 失败。` : `${run.id} 没有可失败的 Worker。`);
}

async function retryFailedRunWorker() {
  const run = getActiveRun();
  if (!run) {
    showToast("请先启动一次生成记录。");
    return;
  }

  if (isHttpServed()) {
    try {
      const retryRun = await retryRunWithPlatformApi(run);
      replaceWorkflowRun(retryRun);
      state.apiStatus = "synced";
      state.apiMessage = `Retrying ${retryRun.id} through local platform API.`;
      writeProjectStore();
      render();
      showToast(`${retryRun.id} 已重试失败 Worker。`);
      return;
    } catch (error) {
      state.apiStatus = "error";
      state.apiMessage = "Platform API retry failed; local retry was used.";
    }
  }

  const changed = retryRunWorker(run);
  writeProjectStore();
  render();
  showToast(changed ? `${run.id} 已重试失败 Worker。` : `${run.id} 没有失败 Worker 可重试。`);
}

function applyRunStateFromProject(project) {
  if (!project || !Array.isArray(project.runs)) return false;
  state.runs = project.runs.filter((run) => run && run.id && Array.isArray(run.stages));
  state.activeRunId = state.runs.some((run) => run.id === project.activeRunId) ? project.activeRunId : state.runs[0]?.id || null;
  return true;
}

function removeRunFromLocalState(runId) {
  state.runs = (state.runs || []).filter((run) => run.id !== runId);
  if (state.activeRunId === runId || !state.runs.some((run) => run.id === state.activeRunId)) {
    state.activeRunId = state.runs[0]?.id || null;
  }
  state.selectedAssetKey = null;
}

async function deleteRunWithPlatformApi(runId) {
  return requestPlatformApi(platformApiProjectPath(`/runs/${encodeURIComponent(runId)}`), {
    method: "DELETE",
  });
}

async function clearRunsWithPlatformApi() {
  return requestPlatformApi(platformApiProjectPath("/runs"), {
    method: "DELETE",
  });
}

async function deleteWorkflowRun(runId) {
  if (!runId) {
    showToast("没有找到要删除的生成记录。");
    return;
  }
  if (isGenerationPending()) {
    showToast("当前正在生成模型，完成后再删除记录。");
    return;
  }

  try {
    if (isHttpServed()) {
      const result = await deleteRunWithPlatformApi(runId);
      if (!applyRunStateFromProject(result.project)) removeRunFromLocalState(runId);
      state.apiStatus = "synced";
      state.apiMessage = `Deleted run ${runId}.`;
    } else {
      removeRunFromLocalState(runId);
      state.apiStatus = "local";
      state.apiMessage = `Deleted run ${runId} from local storage.`;
    }
    writeProjectStore();
    render();
    showToast(`${runId} 已删除。`);
  } catch (error) {
    state.apiStatus = "error";
    state.apiMessage = error.message || "Run delete failed.";
    renderApiSyncPanel();
    showToast("删除生成记录失败。");
  }
}

async function clearWorkflowRuns() {
  if (isGenerationPending()) {
    showToast("当前正在生成模型，完成后再清空运行记录。");
    return;
  }

  if (isHttpServed()) {
    try {
      const result = await clearRunsWithPlatformApi();
      if (!applyRunStateFromProject(result.project)) {
        state.runs = [];
        state.activeRunId = null;
      }
      state.selectedAssetKey = null;
      state.apiStatus = "synced";
      state.apiMessage = "Deleted all runs from local platform API.";
      writeProjectStore();
      render();
      showToast("项目运行台已从本地平台 API 清空。");
      return;
    } catch (error) {
      state.apiStatus = "error";
      state.apiMessage = error.message || "Clear runs failed.";
      renderApiSyncPanel();
      showToast("清空运行失败：本地平台 API 未完成删除。");
      return;
    }
  }

  state.runs = [];
  state.activeRunId = null;
  state.selectedAssetKey = null;
  state.apiStatus = "local";
  state.apiMessage = "Deleted all local runs.";
  writeProjectStore();
  render();
  showToast("项目运行台已清空。");
}

function selectWorkflowRun(runId) {
  if (!state.runs.some((run) => run.id === runId)) return;
  state.activeRunId = runId;
  writeProjectStore();
  render();
}

function replaceWorkflowRun(updatedRun) {
  const index = state.runs.findIndex((run) => run.id === updatedRun.id);
  if (index >= 0) state.runs[index] = updatedRun;
  else state.runs.unshift(updatedRun);
  state.activeRunId = updatedRun.id;
}

function faceIndicesFromObj(tokens) {
  return tokens
    .map((token) => {
      const raw = String(token).split("/")[0];
      const index = Number(raw);
      return Number.isFinite(index) ? index : null;
    })
    .filter((index) => index !== null);
}

function parseObjGeometry(text) {
  const vertices = [];
  const faces = [];
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts[0] === "v" && parts.length >= 4) {
      const point = parts.slice(1, 4).map(Number);
      if (point.every(Number.isFinite)) vertices.push(point);
    }
    if (parts[0] === "f" && parts.length >= 4) {
      const face = faceIndicesFromObj(parts.slice(1)).map((index) => (index < 0 ? vertices.length + index : index - 1));
      if (face.length >= 3 && face.every((index) => index >= 0 && index < vertices.length)) faces.push(face);
    }
  }
  return normalizeGeometry({ vertices, faces, format: "obj" });
}

function parsePlyGeometry(text) {
  const lines = String(text).split(/\r?\n/);
  if (!lines[0]?.trim().startsWith("ply")) throw new Error("不是 PLY 文件。");
  let vertexCount = 0;
  let faceCount = 0;
  let headerEnd = -1;
  let ascii = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line === "format ascii 1.0") ascii = true;
    if (line.startsWith("element vertex ")) vertexCount = Number(line.split(/\s+/)[2]) || 0;
    if (line.startsWith("element face ")) faceCount = Number(line.split(/\s+/)[2]) || 0;
    if (line === "end_header") {
      headerEnd = index;
      break;
    }
  }
  if (!ascii) throw new Error("当前轻量预览只支持 ASCII PLY。");
  if (headerEnd < 0 || !vertexCount) throw new Error("PLY 缺少顶点数据。");

  const vertices = [];
  for (let index = headerEnd + 1; index < headerEnd + 1 + vertexCount && index < lines.length; index += 1) {
    const point = lines[index].trim().split(/\s+/).slice(0, 3).map(Number);
    if (point.every(Number.isFinite)) vertices.push(point);
  }

  const faces = [];
  const faceStart = headerEnd + 1 + vertexCount;
  for (let index = faceStart; index < faceStart + faceCount && index < lines.length; index += 1) {
    const values = lines[index].trim().split(/\s+/).map(Number);
    const count = values[0] || 0;
    const face = values.slice(1, 1 + count).filter((value) => Number.isInteger(value) && value >= 0 && value < vertices.length);
    if (face.length >= 3) faces.push(face);
  }

  return normalizeGeometry({ vertices, faces, format: "ply" });
}

function buildEdgesFromFaces(faces) {
  const seen = new Set();
  const edges = [];
  for (const face of faces) {
    for (let index = 0; index < face.length; index += 1) {
      const from = face[index];
      const to = face[(index + 1) % face.length];
      const key = from < to ? `${from}:${to}` : `${to}:${from}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push([from, to]);
      }
    }
  }
  return edges;
}

function fallbackPointEdges(vertices) {
  if (vertices.length < 2) return [];
  return vertices.slice(1).map((_, index) => [index, index + 1]).slice(0, 500);
}

function normalizeGeometry({ vertices, faces = [], format }) {
  if (!vertices.length) throw new Error("模型文件里没有可预览顶点。");
  const mins = [Infinity, Infinity, Infinity];
  const maxs = [-Infinity, -Infinity, -Infinity];
  for (const point of vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      mins[axis] = Math.min(mins[axis], point[axis]);
      maxs[axis] = Math.max(maxs[axis], point[axis]);
    }
  }
  const center = mins.map((min, axis) => (min + maxs[axis]) / 2);
  const longest = Math.max(...maxs.map((max, axis) => max - mins[axis]), 0.001);
  const normalizedVertices = vertices.map((point) => point.map((value, axis) => ((value - center[axis]) / longest) * 1.7));
  const vertexLimit = Math.min(normalizedVertices.length, 8000);
  const visibleFaces = faces.filter((face) => face.every((index) => index < vertexLimit)).slice(0, 4000);
  const edges = buildEdgesFromFaces(visibleFaces);
  return {
    format,
    vertices: normalizedVertices.slice(0, vertexLimit),
    faces: visibleFaces,
    edges: edges.length ? edges.slice(0, 9000) : fallbackPointEdges(normalizedVertices.slice(0, vertexLimit)),
    rawVertexCount: vertices.length,
    rawFaceCount: faces.length,
  };
}

function syncPreviewSurface() {
  const usePlayCanvas = state.previewModel?.renderMode === "playcanvas" && state.previewModel?.status !== "error";
  elements.previewStage.classList.toggle("is-playcanvas", Boolean(usePlayCanvas));
  if (!usePlayCanvas && playCanvasViewer) destroyPlayCanvasViewer();
}

function ensurePlayCanvasEngine() {
  if (window.pc) return Promise.resolve(window.pc);
  if (playCanvasEnginePromise) return playCanvasEnginePromise;

  const loadScript = (url) =>
    new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.async = true;
      script.onload = () => (window.pc ? resolve(window.pc) : reject(new Error(`PlayCanvas 引擎加载失败：${url}`)));
      script.onerror = () => reject(new Error(`PlayCanvas 引擎加载失败：${url}`));
      document.head.appendChild(script);
    });

  playCanvasEnginePromise = playCanvasEngineUrls.reduce(
    (chain, url) => chain.catch(() => loadScript(url)),
    Promise.reject(new Error("PlayCanvas engine not loaded.")),
  );

  playCanvasEnginePromise = playCanvasEnginePromise.catch((error) => {
    playCanvasEnginePromise = null;
    throw error || new Error("PlayCanvas 引擎加载失败，请检查本地 vendor 文件或网络。");
  });

  return playCanvasEnginePromise;
}

function destroyPlayCanvasViewer() {
  if (!playCanvasViewer) return;
  const viewer = playCanvasViewer;
  playCanvasViewer = null;
  viewer.cleanup?.();
  viewer.app?.destroy();
}

function collectRenderComponents(entity, components = []) {
  if (!entity) return components;
  if (entity.render?.meshInstances?.length) components.push(entity.render);
  for (const child of entity.children || []) collectRenderComponents(child, components);
  return components;
}

function calculatePlayCanvasBounds(pc, entity) {
  const components = collectRenderComponents(entity);
  const min = new pc.Vec3(Infinity, Infinity, Infinity);
  const max = new pc.Vec3(-Infinity, -Infinity, -Infinity);

  for (const component of components) {
    for (const meshInstance of component.meshInstances || []) {
      const bounds = meshInstance.aabb;
      if (!bounds) continue;
      const boundsMin = bounds.getMin();
      const boundsMax = bounds.getMax();
      min.x = Math.min(min.x, boundsMin.x);
      min.y = Math.min(min.y, boundsMin.y);
      min.z = Math.min(min.z, boundsMin.z);
      max.x = Math.max(max.x, boundsMax.x);
      max.y = Math.max(max.y, boundsMax.y);
      max.z = Math.max(max.z, boundsMax.z);
    }
  }

  if (!Number.isFinite(min.x) || !Number.isFinite(max.x)) {
    return {
      center: new pc.Vec3(0, 0, 0),
      size: new pc.Vec3(1, 1, 1),
      longest: 1,
    };
  }

  const size = new pc.Vec3(max.x - min.x, max.y - min.y, max.z - min.z);
  return {
    center: new pc.Vec3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2),
    size,
    longest: Math.max(size.x, size.y, size.z, 0.001),
  };
}

function setupPlayCanvasCameraControls(pc, app, canvas, camera, distance) {
  const orbit = {
    yaw: -32,
    pitch: 18,
    distance,
    dragging: false,
    lastX: 0,
    lastY: 0,
  };
  const target = new pc.Vec3(0, 0, 0);

  const updateCamera = () => {
    const yaw = (orbit.yaw * Math.PI) / 180;
    const pitch = (orbit.pitch * Math.PI) / 180;
    const radius = Math.max(orbit.distance, 0.6);
    const horizontal = Math.cos(pitch) * radius;
    camera.setPosition(Math.sin(yaw) * horizontal, Math.sin(pitch) * radius, Math.cos(yaw) * horizontal);
    camera.lookAt(target);
  };

  const onPointerDown = (event) => {
    orbit.dragging = true;
    orbit.lastX = event.clientX;
    orbit.lastY = event.clientY;
    canvas.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event) => {
    if (!orbit.dragging) return;
    const deltaX = event.clientX - orbit.lastX;
    const deltaY = event.clientY - orbit.lastY;
    orbit.lastX = event.clientX;
    orbit.lastY = event.clientY;
    orbit.yaw -= deltaX * 0.35;
    orbit.pitch = Math.max(-70, Math.min(70, orbit.pitch - deltaY * 0.28));
    updateCamera();
  };
  const onPointerUp = (event) => {
    orbit.dragging = false;
    canvas.releasePointerCapture?.(event.pointerId);
  };
  const onWheel = (event) => {
    event.preventDefault();
    orbit.distance = Math.max(0.8, Math.min(18, orbit.distance * (1 + Math.sign(event.deltaY) * 0.1)));
    updateCamera();
  };
  const onUpdate = (dt) => {
    if (orbit.dragging) return;
    orbit.yaw += dt * 7;
    updateCamera();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  app.on("update", onUpdate);
  updateCamera();

  return () => {
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointercancel", onPointerUp);
    canvas.removeEventListener("wheel", onWheel);
    app.off("update", onUpdate);
  };
}

async function loadPlayCanvasPreview(asset) {
  const url = artifactWebUrl(asset);
  if (!url) throw new Error("这个资产没有可读取的本地文件链接。");
  const pc = await ensurePlayCanvasEngine();
  destroyPlayCanvasViewer();

  const canvas = elements.playCanvas;
  const appOptions = {
    mouse: new pc.Mouse(canvas),
    keyboard: new pc.Keyboard(window),
  };
  if ("ontouchstart" in window && pc.TouchDevice) appOptions.touch = new pc.TouchDevice(canvas);
  const app = new pc.Application(canvas, appOptions);
  if (app.setCanvasFillMode && "FILLMODE_NONE" in pc) app.setCanvasFillMode(pc.FILLMODE_NONE);
  if (app.setCanvasResolution && "RESOLUTION_AUTO" in pc) app.setCanvasResolution(pc.RESOLUTION_AUTO);
  app.scene.ambientLight = new pc.Color(0.28, 0.32, 0.38);
  app.start();
  let cleanupControls = () => {};

  const resize = () => {
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    const rect = elements.previewStage.getBoundingClientRect();
    app.resizeCanvas(Math.max(1, Math.round(rect.width)), Math.max(1, Math.round(rect.height)));
  };
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(elements.previewStage);
  resize();
  playCanvasViewer = {
    app,
    cleanup: () => {
      cleanupControls();
      resizeObserver.disconnect();
    },
  };

  const camera = new pc.Entity("Preview Camera");
  camera.addComponent("camera", {
    clearColor: new pc.Color(0.06, 0.1, 0.16),
    fov: 42,
    nearClip: 0.01,
    farClip: 1000,
  });
  app.root.addChild(camera);

  const keyLight = new pc.Entity("Key Light");
  keyLight.addComponent("light", {
    type: "directional",
    color: new pc.Color(1, 0.96, 0.88),
    intensity: 1.45,
    castShadows: true,
  });
  keyLight.setEulerAngles(45, -35, 0);
  app.root.addChild(keyLight);

  const fillLight = new pc.Entity("Fill Light");
  fillLight.addComponent("light", {
    type: "directional",
    color: new pc.Color(0.6, 0.75, 1),
    intensity: 0.58,
  });
  fillLight.setEulerAngles(-30, 145, 0);
  app.root.addChild(fillLight);

  const modelAsset = await new Promise((resolve, reject) => {
    app.assets.loadFromUrl(url, "container", (error, loadedAsset) => {
      if (error) reject(new Error(typeof error === "string" ? error : "GLB/GLTF 读取失败。"));
      else resolve(loadedAsset);
    });
  });

  const model = modelAsset.resource?.instantiateRenderEntity?.();
  if (!model) throw new Error("PlayCanvas 无法实例化这个 GLB/GLTF 模型。");
  app.root.addChild(model);

  const bounds = calculatePlayCanvasBounds(pc, model);
  const targetSize = 2.6;
  const scale = targetSize / bounds.longest;
  model.setLocalScale(scale, scale, scale);
  model.setLocalPosition(-bounds.center.x * scale, -bounds.center.y * scale, -bounds.center.z * scale);

  cleanupControls = setupPlayCanvasCameraControls(pc, app, canvas, camera, Math.max(3.2, targetSize * 1.45));
}

async function loadPreviewGeometry(asset) {
  const url = artifactWebUrl(asset);
  const format = previewFormat(asset);
  if (!url) throw new Error("这个资产没有可读取的本地文件链接。");
  if (!format) throw new Error("当前预览支持 OBJ、ASCII PLY 和 PlayCanvas GLB/GLTF。");
  if (format === "playcanvas") throw new Error("GLB/GLTF 会通过 PlayCanvas 预览。");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`文件读取失败：${response.status}`);
  const text = await response.text();
  if (format === "obj") return parseObjGeometry(text);
  if (format === "ply") return parsePlyGeometry(text);
  throw new Error("当前预览支持 OBJ、ASCII PLY 和 PlayCanvas GLB/GLTF。");
}

function scrollPreviewIntoView() {
  if (!elements.previewStage?.scrollIntoView) return;
  elements.previewStage.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
}

async function previewAsset(asset) {
  const key = assetKey(asset);
  const format = previewFormat(asset);
  state.selectedAssetKey = key;
  state.previewModel = {
    key,
    assetName: asset.name,
    status: "loading",
    renderMode: format === "playcanvas" ? "playcanvas" : "canvas2d",
    message: format === "playcanvas" ? "正在启动 PlayCanvas 预览..." : "正在读取模型文件...",
    geometry: null,
  };
  render();
  scrollPreviewIntoView();
  try {
    if (format === "playcanvas") {
      await loadPlayCanvasPreview(asset);
      state.previewModel = {
        key,
        assetName: asset.name,
        status: "ready",
        renderMode: "playcanvas",
        message: "PlayCanvas 预览已加载，可拖拽旋转、滚轮缩放。",
        geometry: null,
      };
      render();
      scrollPreviewIntoView();
      showToast(`${asset.name} 已在页面内预览。`);
      return;
    }

    destroyPlayCanvasViewer();
    const geometry = await loadPreviewGeometry(asset);
    state.previewModel = {
      key,
      assetName: asset.name,
      status: "ready",
      renderMode: "canvas2d",
      message: `${geometry.rawVertexCount} vertices · ${geometry.rawFaceCount} faces`,
      geometry,
    };
    render();
    scrollPreviewIntoView();
    showToast(`${asset.name} 已载入预览。`);
  } catch (error) {
    state.previewModel = {
      key,
      assetName: asset.name,
      status: "error",
      renderMode: "canvas2d",
      message: error.message || "预览失败。",
      geometry: null,
    };
    destroyPlayCanvasViewer();
    render();
    showToast(state.previewModel.message);
  }
}

function findRunArtifact(run, name) {
  const artifacts = [
    ...(Array.isArray(state.uploads) ? state.uploads : []),
    ...(Array.isArray(run?.inputArtifacts) ? run.inputArtifacts : []),
    ...(Array.isArray(run?.artifacts) ? run.artifacts : []),
    ...state.runs.flatMap((item) => (Array.isArray(item?.artifacts) ? item.artifacts : [])),
  ];
  return artifacts.find((artifact) => artifact.name === name) || null;
}

function findAssetByKey(key, fallbackName = "") {
  const assets = collectAssetLibraryItems();
  return assets.find((asset) => assetKey(asset) === key) || assets.find((asset) => asset.name === fallbackName) || null;
}

function findMutableAssetByKey(key, fallbackName = "") {
  for (const asset of state.uploads || []) {
    if (assetKey(asset) === key || asset.name === fallbackName) return { asset, run: null };
  }
  for (const run of state.runs || []) {
    for (const artifact of Array.isArray(run.artifacts) ? run.artifacts : []) {
      const keyed = { ...artifact, runId: run.id, libraryKind: "生成模型" };
      if (assetKey(keyed) === key || artifact.name === fallbackName) return { asset: artifact, run };
    }
  }
  return { asset: null, run: null };
}

function ensureQaWorkerForArtifact(run, artifact) {
  if (!run || !artifact) return;
  run.inputArtifacts = [
    { ...artifact, status: "input", source: artifact.source || "artifact" },
    ...(Array.isArray(run.inputArtifacts) ? run.inputArtifacts.filter((item) => item.name !== artifact.name) : []),
  ].slice(0, 40);
  const hasQaWorker = (run.workerJobs || []).some((job) => job.worker === "asset-validator-worker");
  if (!hasQaWorker) {
    run.workerJobs = [
      ...(Array.isArray(run.workerJobs) ? run.workerJobs : []),
      {
        endpoint: "POST /api/assets/validate",
        worker: "asset-validator-worker",
        resource: "CPU low",
        output: "validation_report.json",
        contract: "Validate selected artifact and produce a lightweight QA report.",
        status: "queued",
        progress: 0,
      },
    ];
  }
  state.selectedAdapterId = "qa-light";
  addRunEvent(run, "artifact.qa.queued", `${artifact.name} queued for QA`, "Artifact was attached as QA input.");
}

function handleArtifactAction(event) {
  const control = event.target.closest("[data-artifact-action]");
  if (!control) return;
  const run = getActiveRun();
  const artifactName = decodeURIComponent(control.dataset.artifactName || "");
  const artifactKey = decodeURIComponent(control.dataset.artifactKey || "");
  const artifact = findAssetByKey(artifactKey, artifactName) || findRunArtifact(run, artifactName);
  if (!artifact) {
    showToast("没有找到可操作的资产。");
    return;
  }

  if (control.dataset.artifactAction === "preview") {
    previewAsset(artifact);
    return;
  }

  if (control.dataset.artifactAction === "qa") {
    if (!run) {
      showToast("请先选择一个生成记录，再把资产加入检查。");
      return;
    }
    ensureQaWorkerForArtifact(run, artifact);
    writeProjectStore();
    render();
    showToast(`${artifact.name} 已加入 QA。`);
    return;
  }

  if (control.dataset.artifactAction === "version") {
    const mutable = findMutableAssetByKey(artifactKey, artifactName);
    const targetAsset = mutable.asset || artifact;
    targetAsset.version = `v${new Date().toISOString().replace(/[^\d]/g, "").slice(0, 12)}`;
    targetAsset.status = targetAsset.status === "input" ? "input" : "versioned";
    targetAsset.updatedAt = new Date().toISOString();
    if (mutable.run) {
      addRunEvent(mutable.run, "artifact.versioned", `${targetAsset.name} marked ${targetAsset.version}`, "Result asset version was marked locally.");
    }
    writeProjectStore();
    render();
    showToast(`${targetAsset.name} 已标记 ${targetAsset.version}。`);
    return;
  }

  if (control.dataset.artifactAction === "log") {
    if (!run) {
      showToast("请先选择一个生成记录。");
      return;
    }
    if (artifact.source) state.selectedAdapterId = artifact.source;
    renderRunConsole();
    showToast(`${artifact.name} 的 adapter 记录已定位。`);
    return;
  }

  showToast(artifactWebUrl(artifact) ? "可用预览链接打开资产。" : "该资产暂无可预览 URL。");
}

function collectAssetLibraryItems() {
  const uploadedModels = (state.uploads || [])
    .filter((asset) => isModelAsset(asset))
    .map((asset) => ({ ...asset, status: asset.status || "input", libraryKind: "上传模型" }));
  const generatedModels = collectGeneratedAssets().map((asset) => ({ ...asset, status: assetDisplayStatus(asset), libraryKind: "生成模型" }));
  return [...generatedModels, ...uploadedModels];
}

function renderAssetLibrary() {
  const assets = collectAssetLibraryItems();
  elements.artifactList.innerHTML = assets.length
    ? assets
        .map(
          (artifact) => {
            const key = assetKey(artifact);
            return `
            <li class="artifact-item ${key === state.selectedAssetKey ? "is-active" : ""}">
              <span>${assetMetaLine(artifact)}</span>
              <strong>${artifact.name}</strong>
              <small>${artifact.runId ? `来自 ${artifact.runId} · ` : ""}${renderArtifactReference(artifact)}</small>
              ${assetSourceNote(artifact) ? `<small class="artifact-source-note">${assetSourceNote(artifact)}</small>` : ""}
              ${renderArtifactActions(artifact)}
            </li>
          `;
          },
        )
        .join("")
    : `
      <li class="artifact-item is-empty">
        <span>等待生成</span>
        <strong>还没有可导出的 3D 模型</strong>
        <small>上传素材并点击“生成 3D 模型”；后端返回模型文件后会显示在这里。</small>
      </li>
    `;
}

function renderRunConsole() {
  const workflow = workflows[state.method];
  const run = getActiveRun();
  renderRunHistory();
  renderAdapterConsole(run);

  if (!run) {
    elements.runOverview.innerHTML = [
      ["状态", "等待生成"],
      ["方法", workflow.title],
      ["输入素材", `${state.uploads.length} 个`],
      ["输出格式", getSelectedText(elements.targetOutput)],
    ]
      .map(
        ([label, value]) => `
          <div class="run-stat">
            <span>${label}</span>
            <strong>${value}</strong>
          </div>
        `,
      )
      .join("");
    elements.stageRunList.innerHTML = workflow.steps
      .map(
        ([title, detail], index) => `
          <li class="stage-run">
            <div>
              <strong>${index + 1}. ${title}</strong>
              <small>${detail}</small>
            </div>
            <div class="stage-progress" aria-hidden="true"><span style="--progress: 0%"></span></div>
            <span class="status-pill is-queued">Queued</span>
          </li>
        `,
      )
      .join("");
    elements.validationReport.innerHTML = `
      <div class="validation-card">
        <span>AssetReport</span>
        <strong>生成后可检查</strong>
      </div>
    `;
    renderAssetLibrary();
    elements.workerJobList.innerHTML = workflow.workerRoutes
      .map(
        (route) => `
          <li class="worker-job">
            <div>
              <strong>${route.worker}</strong>
              <code>${route.endpoint}</code>
              <small>${route.output}</small>
            </div>
            <span class="status-pill is-queued">Queued</span>
          </li>
        `,
      )
      .join("");
    elements.eventLogList.innerHTML = `
      <li class="event-log">
        <time>waiting</time>
        <div>
          <strong>等待运行</strong>
          <small>点击生成后会记录本地后端返回的状态。</small>
        </div>
      </li>
    `;
    elements.validationGateList.innerHTML = workflow.validationGates
      .map(
        ([id, label, threshold, detail]) => `
          <div class="validation-gate is-review">
            <span>${id} · threshold ${threshold}%</span>
            <strong>${label}</strong>
            <small>${detail}</small>
          </div>
        `,
      )
      .join("");
    return;
  }

	  const doneStages = run.stages.filter((stage) => stage.status === "done").length;
	  const workerJobs = run.workerJobs || workflow.workerRoutes.map((route) => ({ ...route, status: "queued", progress: 0 }));
	  const inputArtifacts = Array.isArray(run.inputArtifacts) ? run.inputArtifacts : [];
    const generatedCount = collectGeneratedAssets(run).length;
    const fallbackCount = collectGeneratedAssets(run).filter((asset) => assetSourceInfo(asset)).length;
    const sourceSummary =
      generatedCount === 0
        ? "等待模型"
        : fallbackCount === generatedCount
          ? "本地轻量 fallback"
          : fallbackCount
            ? "真实后端 + fallback 混合"
            : "真实后端或上传模型";
    const pendingStatus = generationStatusText(run.id);
	  elements.runOverview.innerHTML = [
    ...(pendingStatus ? [["状态", pendingStatus]] : []),
    ["生成任务编号", run.id],
    ["方法", run.title],
    ["输入", run.sourceLabel],
    ["输出", run.targetLabel],
    ["素材", `${inputArtifacts.length || state.uploads.length} 个`],
    ["已生成模型", `${generatedCount} 个`],
    ["产物来源", sourceSummary],
    ["模式", `${run.generation?.mode || run.config?.generationMode || state.generationMode}`],
    ["创建时间", run.createdAt],
  ]
    .map(
      ([label, value]) => `
        <div class="run-stat">
          <span>${label}</span>
          <strong>${value}</strong>
        </div>
      `,
    )
    .join("");

  elements.stageRunList.innerHTML = run.stages
    .map(
      (stage, index) => `
        <li class="stage-run">
          <div>
            <strong>${index + 1}. ${stage.title}</strong>
            <small>${stage.output} · ${stage.detail}</small>
          </div>
          <div class="stage-progress" aria-label="${stage.progress}% complete">
            <span style="--progress: ${stage.progress}%; --metric-color: ${scoreColor(stage.progress)}"></span>
          </div>
          <span class="status-pill is-${stage.status}">${statusLabel(stage.status)}</span>
        </li>
      `,
    )
    .join("");

  elements.workerJobList.innerHTML = workerJobs
    .map(
      (job) => {
        const retryText = job.retryCount ? ` · retry ${job.retryCount}` : "";
        const errorText = job.error?.message ? ` · ${job.error.message}` : "";
        return `
        <li class="worker-job">
          <div>
            <strong>${job.worker}</strong>
            <code>${job.endpoint}</code>
            <small>${job.output} · ${job.resource}${retryText}${errorText}</small>
          </div>
          <span class="status-pill is-${job.status}">${statusLabel(job.status)}</span>
        </li>
      `;
      },
    )
    .join("");

  elements.eventLogList.innerHTML = (run.eventLog || [])
    .map(
      (event) => `
        <li class="event-log">
          <time>${event.time}</time>
          <div>
            <strong>${event.title}</strong>
            <small>${event.type} · ${event.detail}</small>
          </div>
        </li>
      `,
    )
    .join("");

  elements.validationGateList.innerHTML = (run.validationGates || buildValidationGates(workflow, run.validationReport.map((item) => item.score), run.readiness, workerJobs))
    .map(
      (gate) => `
        <div class="validation-gate is-${gate.state}">
          <span>${gate.id} · ${gate.score}% / ${gate.threshold}%</span>
          <strong>${gate.label}: ${gateLabel(gate.state)}</strong>
          <small>${gate.detail}</small>
        </div>
      `,
    )
    .join("");

  elements.validationReport.innerHTML = [
    {
      label: "Run summary",
      score: `${doneStages}/${run.stages.length} stages`,
      result: `${run.sourceLabel} -> ${run.targetLabel} · export ${run.exportReadiness || "review"}`,
    },
    ...run.validationReport,
  ]
    .map(
      (item) => `
        <div class="validation-card">
          <span>${item.label}</span>
          <strong>${item.score}</strong>
          <span>${item.result}</span>
        </div>
      `,
    )
    .join("");

  renderAssetLibrary();
}

function render() {
  const workflow = workflows[state.method];
  const metrics = calculateMetrics();
  const readiness = average(metrics);
  const routeComparison = calculateRouteComparisons();

  elements.methodTitle.textContent = workflow.title;
  elements.methodLead.textContent = workflow.lead;
  elements.previewTitle.textContent = state.previewModel?.assetName || "模型预览";
  syncPreviewSurface();
  elements.recommendation.textContent = workflow.recommendation;

  document.querySelectorAll(".method-tab").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.method === state.method);
  });

  document.querySelectorAll(".mode-button").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.density === state.density);
  });

  document.querySelectorAll(".viewer-tab").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === state.preview);
  });

  elements.pipelineSteps.classList.toggle("is-detailed", state.density === "detailed");
  elements.pipelineSteps.innerHTML = workflow.steps
    .map(
      ([title, detail, output], index) => `
        <li class="pipeline-step">
          <span class="step-index">${index + 1}</span>
          <div>
            <h4>${title}</h4>
            <p>${detail}</p>
          </div>
          <span class="step-output">${output}</span>
        </li>
      `,
    )
    .join("");

  elements.metricsGrid.innerHTML = workflow.metrics
    .map((label, index) => {
      const value = metrics[index];
      return `
        <div class="metric">
          <div class="metric-head">
            <span>${label}</span>
            <strong>${value}%</strong>
          </div>
          <div class="metric-bar" style="--metric-color: ${scoreColor(value)}">
            <span style="--value: ${value}%"></span>
          </div>
        </div>
      `;
    })
    .join("");

  elements.readinessBadge.textContent = readinessLabel(readiness);
  elements.readinessBadge.style.background = scoreColor(readiness);

  elements.exportChecklist.innerHTML = workflow.checklist
    .map(
      ([title, detail], index) => `
        <li class="export-item">
          <span>${index + 1}</span>
          <div>
            <strong>${title}</strong>
            <small>${detail}</small>
          </div>
        </li>
      `,
    )
    .join("");

  renderMethodComparison(routeComparison);
  renderAssetInputs();
  renderToolchainBridge();
  renderAssetManifest();
  renderWorkerOrchestration();
  renderApiSyncPanel();
  renderRunConsole();
  drawPreview(performance.now());
}

function drawGrid(width, height) {
  context.fillStyle = "#101a28";
  context.fillRect(0, 0, width, height);

  context.strokeStyle = "rgba(255,255,255,0.08)";
  context.lineWidth = 1;
  for (let x = 0; x < width; x += 38) {
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, height);
    context.stroke();
  }
  for (let y = 0; y < height; y += 38) {
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(width, y);
    context.stroke();
  }
}

function projectPoint(point, angle, width, height, scale = 150) {
  const [x, y, z] = point;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const rx = x * ca - z * sa;
  const rz = x * sa + z * ca;
  const perspective = 1.8 / (2.8 + rz);
  return {
    x: width / 2 + rx * scale * perspective,
    y: height / 2 + y * scale * perspective,
    z: rz,
    p: perspective,
  };
}

function drawScanPreview(width, height, time) {
  const angle = time * 0.00035;
  const count = Math.min(180, Math.max(42, state.photoCount));

  context.fillStyle = "rgba(83, 188, 196, 0.88)";
  for (let i = 0; i < count; i += 1) {
    const a = i * 2.399;
    const r = 0.36 + ((i * 17) % 60) / 110;
    const point = [
      Math.cos(a) * r * (0.9 + Math.sin(i) * 0.12),
      Math.sin(i * 1.7) * 0.52,
      Math.sin(a) * r * 0.72,
    ];
    const projected = projectPoint(point, angle, width, height, 230);
    context.globalAlpha = 0.35 + projected.p * 0.52;
    context.beginPath();
    context.arc(projected.x, projected.y, 2 + projected.p * 2, 0, Math.PI * 2);
    context.fill();
  }

  context.globalAlpha = 1;
  context.strokeStyle = "rgba(255, 193, 87, 0.82)";
  context.fillStyle = "rgba(255, 193, 87, 0.22)";
  const cameras = Math.min(18, Math.max(6, Math.round(state.photoCount / 10)));
  for (let i = 0; i < cameras; i += 1) {
    const a = (Math.PI * 2 * i) / cameras + angle * 0.7;
    const x = width / 2 + Math.cos(a) * width * 0.34;
    const y = height / 2 + Math.sin(a) * height * 0.26;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(width / 2, height / 2);
    context.stroke();
    context.beginPath();
    context.rect(x - 8, y - 6, 16, 12);
    context.fill();
    context.stroke();
  }
}

function drawGaussianPreview(width, height, time) {
  const angle = time * 0.00028;
  const splats = Math.min(220, 70 + state.photoCount);
  const items = [];

  for (let i = 0; i < splats; i += 1) {
    const a = i * 1.618;
    const vertical = Math.sin(i * 0.29);
    const radius = 0.32 + ((i * 11) % 80) / 110;
    const projected = projectPoint(
      [Math.cos(a) * radius, vertical * 0.72, Math.sin(a) * radius * 0.82],
      angle,
      width,
      height,
      210,
    );
    items.push({ ...projected, hue: 172 + ((i * 9) % 70), size: 5 + projected.p * 16 });
  }

  items.sort((a, b) => a.z - b.z);
  for (const item of items) {
    const gradient = context.createRadialGradient(item.x, item.y, 0, item.x, item.y, item.size);
    gradient.addColorStop(0, `hsla(${item.hue}, 84%, 70%, 0.82)`);
    gradient.addColorStop(1, `hsla(${item.hue}, 84%, 55%, 0)`);
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(item.x, item.y, item.size, 0, Math.PI * 2);
    context.fill();
  }
}

function drawImage3dPreview(width, height, time) {
  const angle = time * 0.00042;
  const vertices = [
    [-0.78, -0.58, -0.48],
    [0.78, -0.58, -0.48],
    [0.7, 0.48, -0.42],
    [-0.68, 0.52, -0.48],
    [-0.52, -0.44, 0.56],
    [0.56, -0.46, 0.54],
    [0.48, 0.44, 0.62],
    [-0.48, 0.5, 0.58],
    [0, -0.92, 0.06],
    [0, 0.84, 0.12],
  ];
  const edges = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
    [0, 8],
    [1, 8],
    [4, 8],
    [5, 8],
    [2, 9],
    [3, 9],
    [6, 9],
    [7, 9],
  ];
  const projected = vertices.map((point) => projectPoint(point, angle, width, height, 210));

  context.strokeStyle = "rgba(250, 184, 72, 0.86)";
  context.lineWidth = 2;
  for (const [from, to] of edges) {
    context.beginPath();
    context.moveTo(projected[from].x, projected[from].y);
    context.lineTo(projected[to].x, projected[to].y);
    context.stroke();
  }

  context.fillStyle = "rgba(250, 184, 72, 0.18)";
  context.beginPath();
  context.moveTo(projected[0].x, projected[0].y);
  for (const index of [1, 5, 6, 9, 7, 3]) {
    context.lineTo(projected[index].x, projected[index].y);
  }
  context.closePath();
  context.fill();
}

function drawOptimizePreview(width, height, time) {
  const angle = time * 0.00032;
  const leftOffset = -width * 0.19;
  const rightOffset = width * 0.2;

  drawMeshCluster(width, height, angle, leftOffset, "rgba(179, 63, 98, 0.82)", 0.92, 18);
  drawMeshCluster(width, height, angle + 0.4, rightOffset, "rgba(47, 125, 50, 0.9)", 0.66, 10);

  context.strokeStyle = "rgba(255,255,255,0.5)";
  context.beginPath();
  context.moveTo(width / 2 - 34, height / 2);
  context.lineTo(width / 2 + 34, height / 2);
  context.stroke();
  context.beginPath();
  context.moveTo(width / 2 + 34, height / 2);
  context.lineTo(width / 2 + 20, height / 2 - 8);
  context.lineTo(width / 2 + 20, height / 2 + 8);
  context.closePath();
  context.fillStyle = "rgba(255,255,255,0.5)";
  context.fill();
}

function drawMeshCluster(width, height, angle, offset, color, scale, rings) {
  const points = [];
  for (let i = 0; i < rings; i += 1) {
    const a = (Math.PI * 2 * i) / rings;
    points.push(projectPoint([Math.cos(a) * scale, Math.sin(a * 1.7) * scale * 0.48, Math.sin(a) * scale], angle, width, height, 145));
  }

  context.strokeStyle = color;
  context.lineWidth = 1.5;
  for (let i = 0; i < points.length; i += 1) {
    const current = points[i];
    const next = points[(i + 1) % points.length];
    context.beginPath();
    context.moveTo(current.x + offset, current.y);
    context.lineTo(next.x + offset, next.y);
    context.stroke();
    if (i % 2 === 0) {
      context.beginPath();
      context.moveTo(current.x + offset, current.y);
      context.lineTo(width / 2 + offset, height / 2);
      context.stroke();
    }
  }
}

function drawQualityOverlay(width, height) {
  const metrics = calculateMetrics();
  const labels = workflows[state.method].metrics;
  const barWidth = width * 0.36;
  const x = width - barWidth - 28;
  let y = 30;

  context.fillStyle = "rgba(16, 26, 40, 0.72)";
  context.fillRect(x - 14, y - 14, barWidth + 28, 128);
  context.font = "13px Arial";

  for (let i = 0; i < metrics.length; i += 1) {
    context.fillStyle = "rgba(255,255,255,0.82)";
    context.fillText(labels[i], x, y);
    context.fillStyle = "rgba(255,255,255,0.18)";
    context.fillRect(x, y + 8, barWidth, 7);
    context.fillStyle = scoreColor(metrics[i]).replace("var(--green)", "#2f7d32").replace("var(--blue)", "#2364aa").replace("var(--amber)", "#b46f00").replace("var(--rose)", "#b33f62");
    context.fillRect(x, y + 8, (barWidth * metrics[i]) / 100, 7);
    y += 30;
  }
}

function drawPreviewMessage(width, height, title, detail) {
  context.fillStyle = "rgba(16, 26, 40, 0.74)";
  context.fillRect(28, 28, Math.min(width - 56, 430), 92);
  context.fillStyle = "rgba(255,255,255,0.92)";
  context.font = "700 17px Arial";
  context.fillText(title, 46, 62);
  context.fillStyle = "rgba(255,255,255,0.72)";
  context.font = "13px Arial";
  const lines = String(detail || "").match(/.{1,42}/g) || [""];
  lines.slice(0, 2).forEach((line, index) => context.fillText(line, 46, 88 + index * 20));
}

function drawLoadedAssetPreview(width, height, time) {
  const preview = state.previewModel;
  const geometry = preview?.geometry;
  if (!preview || !geometry) return false;

  const angle = time * 0.00042;
  const projected = geometry.vertices.map((point) => projectPoint(point, angle, width, height, 260));

  context.lineWidth = 1.2;
  context.strokeStyle = "rgba(112, 214, 196, 0.7)";
  for (const [from, to] of geometry.edges) {
    const a = projected[from];
    const b = projected[to];
    if (!a || !b) continue;
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.stroke();
  }

  if (geometry.edges.length < 4 || geometry.rawFaceCount === 0) {
    context.fillStyle = "rgba(250, 184, 72, 0.78)";
    for (const point of projected.slice(0, 1800)) {
      context.beginPath();
      context.arc(point.x, point.y, Math.max(1.4, point.p * 2.8), 0, Math.PI * 2);
      context.fill();
    }
  }

  drawPreviewMessage(width, height, preview.assetName, preview.message);
  return true;
}

function drawEmptyPreview(width, height) {
  drawPreviewMessage(
    width,
    height,
    "等待真实模型",
    "上传素材并点击生成；生成出的 GLB/OBJ/PLY 会在这里预览。",
  );
}

function drawPreview(time) {
  syncPreviewSurface();
  if (state.previewModel?.renderMode === "playcanvas" && state.previewModel?.status !== "error") return;

  const { width, height } = elements.canvas;
  drawGrid(width, height);
  context.save();

  if (state.previewModel?.status === "ready") {
    drawLoadedAssetPreview(width, height, time);
  } else if (state.previewModel?.status === "loading" || state.previewModel?.status === "error") {
    drawPreviewMessage(width, height, state.previewModel.assetName || "模型预览", state.previewModel.message);
  } else {
    drawEmptyPreview(width, height);
  }

  context.restore();

  if (state.preview === "quality" && state.previewModel?.status === "ready") drawQualityOverlay(width, height);
}

function animate(time) {
  drawPreview(time);
  requestAnimationFrame(animate);
}

function buildPlanText() {
  const workflow = workflows[state.method];
  const assetManifest = buildAssetManifestSnapshot();
  const activeRun = getActiveRun();
  const lines = [
    `3D modeling task`,
    `Method: ${workflow.title}`,
    `Input type: ${getSelectedText(elements.sourceType)}`,
    `Output: ${getSelectedText(elements.targetOutput)}`,
    `Generation mode: ${state.generationMode}`,
    `Prompt / brief: ${state.generationBrief || "not set"}`,
    `Uploaded inputs: ${state.uploads.length}`,
    `Available model assets: ${collectAssetLibraryItems().length}`,
    activeRun ? `Active run: ${activeRun.id}` : "Active run: not started",
    "",
    "Inputs and assets:",
    ...(assetManifest.items.length
      ? assetManifest.items.map((asset) => `- ${asset.label}: ${asset.type}, ${assetStatusLabel(asset.status)}, ${asset.stage}`)
      : ["- none yet"]),
  ];
  return lines.join("\n");
}

async function copyPlan() {
  const text = buildPlanText();
  try {
    await navigator.clipboard.writeText(text);
    showToast("当前生成配置已复制到剪贴板。");
  } catch (error) {
    showToast("浏览器未开放剪贴板权限，已在控制台输出配置。");
    console.info(text);
  }
}

function exportProjectJson() {
  const snapshot = buildProjectExportSnapshot();
  const serialized = JSON.stringify(snapshot, null, 2);
  const blob = new Blob([serialized], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${state.projectId}-${dateStamp}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast("项目 JSON 已导出。");
}

async function importProjectFile(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;

  try {
    const raw = await file.text();
    const parsed = JSON.parse(raw);
    const project = normalizeImportedProject(parsed);
    applyImportedProject(project);
    const saved = writeProjectStore();
    syncControls();
    render();
    showToast(saved ? `已导入 ${project.runs.length} 个运行记录。` : `已导入 ${project.runs.length} 个运行记录，本浏览器未开放持久化。`);
  } catch (error) {
    showToast("导入失败：请选择有效的项目 JSON。");
  }
}

function isHttpServed() {
  return typeof window !== "undefined" && (window.location.protocol === "http:" || window.location.protocol === "https:");
}

function platformApiProjectPath(suffix = "") {
  return `${platformApiBasePath}/projects/${encodeURIComponent(state.projectId)}${suffix}`;
}

async function requestPlatformApi(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Platform API request failed with ${response.status}`);
  }
  return payload;
}

function inferAssetType(name = "", mime = "") {
  const extension = String(name).split(".").pop()?.toLowerCase() || "";
  if (mime.startsWith("image/") || ["png", "jpg", "jpeg", "webp"].includes(extension)) return "image";
  if (mime.startsWith("video/") || ["mp4", "mov", "webm"].includes(extension)) return "video";
  if (["glb", "gltf", "obj", "stl"].includes(extension)) return "mesh";
  if (["ply", "las"].includes(extension)) return "point-cloud";
  if (extension === "splat") return "splat";
  if (["json", "md", "txt"].includes(extension)) return "metadata";
  return "asset";
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

async function uploadFilesToPlatformApi(files) {
  const encodedFiles = await Promise.all(
    files.map(async (file) => ({
      name: file.name,
      type: file.type,
      size: file.size,
      data: arrayBufferToBase64(await file.arrayBuffer()),
    })),
  );
  const activeRun = getActiveRun();
  const result = await requestPlatformApi(platformApiProjectPath("/uploads"), {
    method: "POST",
    body: JSON.stringify({ files: encodedFiles, runId: activeRun?.id || null }),
  });
  return result;
}

function ensureGraphdecoImportRun() {
  let run = getActiveRun();
  if (!run || run.method !== "gaussian") {
    run = createWorkflowRun();
    state.runs.unshift(run);
    state.activeRunId = run.id;
  }

  run.inputArtifacts = [
    ...state.uploads,
    ...(Array.isArray(run.inputArtifacts) ? run.inputArtifacts : []).filter(
      (asset) => !(state.uploads || []).some((upload) => sameUploadedAsset(upload, asset)),
    ),
  ].slice(0, 40);
  return run;
}

async function submitGraphdecoImport(run, body, successMessage) {
  try {
    beginRunGenerationFeedback(run, { label: "GraphDECO import" });
    await persistRunToPlatformApi(run);
    const result = await requestPlatformApi(platformApiProjectPath(`/runs/${encodeURIComponent(run.id)}/artifacts`), {
      method: "POST",
      body: JSON.stringify({ source: "graphdeco-3dgs-import", ...body }),
    });
    endRunGenerationFeedback();
    replaceWorkflowRun(result.run);
    if (result.project?.uploads) state.uploads = result.project.uploads;
    state.selectedAdapterId = "graphdeco-3dgs";
    state.apiStatus = "synced";
    state.apiMessage = `Imported ${result.artifacts?.length || 0} GraphDECO artifact(s).`;
    writeProjectStore();
    render();
    const previewableAsset = collectGeneratedAssets(result.run).find((asset) => asset.source === "graphdeco-3dgs" && previewFormat(asset));
    if (previewableAsset) previewAsset(previewableAsset);
    showToast(successMessage || `${result.artifacts?.length || 0} 个 GraphDECO 输出已导入。`);
  } catch (error) {
    endRunGenerationFeedback();
    state.apiStatus = "error";
    state.apiMessage = error.message || "GraphDECO import failed.";
    renderApiSyncPanel();
    showToast("导入 GraphDECO 输出失败。");
  }
}

async function importGraphdecoOutputs() {
  if (isGenerationPending()) {
    showToast(`${generationStatusText()}，请等待当前生成完成。`);
    return;
  }
  if (!isHttpServed()) {
    showToast("请通过本地平台 API 服务打开页面后导入 GraphDECO 输出。");
    return;
  }

  const candidates = graphdecoImportUploads();
  const pointClouds = candidates.filter((asset) => isGraphdecoPointCloudUpload(asset));
  if (!pointClouds.length) {
    showToast("请先上传 point_cloud.ply。");
    return;
  }

  await submitGraphdecoImport(
    ensureGraphdecoImportRun(),
    { uploadIds: candidates.map((asset) => asset.id || asset.storedName || asset.name) },
    `${pointClouds.length} 个 GraphDECO 点云已导入。`,
  );
}

function parseGraphdecoPathImportInput(value = "") {
  return String(value)
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function looksLikeGraphdecoFilePath(path = "") {
  return /\.(ply|json)$/i.test(String(path).trim());
}

async function importGraphdecoLocalPath() {
  if (isGenerationPending()) {
    showToast(`${generationStatusText()}，请等待当前生成完成。`);
    return;
  }
  if (!isHttpServed()) {
    showToast("请通过本地平台 API 服务打开页面后导入 GraphDECO 输出。");
    return;
  }

  const rawPath = window.prompt("GraphDECO model directory 或 point_cloud.ply 路径");
  const paths = parseGraphdecoPathImportInput(rawPath);
  if (!paths.length) return;
  const body = paths.length === 1 && !looksLikeGraphdecoFilePath(paths[0])
    ? { graphdecoOutputPath: paths[0] }
    : { localPaths: paths };
  await submitGraphdecoImport(ensureGraphdecoImportRun(), body, "GraphDECO 本地路径已导入。");
}

async function handleAssetUpload(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  if (!files.length) return;
  const maxLocalBytes = 8 * 1024 * 1024;
  const tooLarge = files.find((file) => file.size > maxLocalBytes);
  if (tooLarge) {
    showToast(`${tooLarge.name} 超过 8MB，本地轻量模式先不接收。`);
    return;
  }

  try {
    let uploads;
    if (isHttpServed()) {
      const result = await uploadFilesToPlatformApi(files);
      uploads = result.uploads || [];
      if (result.project?.runs) {
        state.runs = result.project.runs;
        state.activeRunId = result.project.activeRunId || state.activeRunId;
      }
      state.apiStatus = "synced";
      state.apiMessage = `Uploaded ${uploads.length} asset(s).`;
    } else {
      uploads = files.map((file, index) => ({
        id: `local-${Date.now()}-${index + 1}`,
        name: file.name,
        type: inferAssetType(file.name, file.type),
        mime: file.type || "application/octet-stream",
        size: file.size,
        status: "ready",
        source: "browser-local",
        localObjectUrl: URL.createObjectURL(file),
        uploadedAt: new Date().toISOString(),
      }));
      state.apiStatus = "local";
      state.apiMessage = "Uploads are metadata-only until served through the local platform API.";
    }
    state.uploads = [...uploads, ...state.uploads].slice(0, 40);
    writeProjectStore();
    render();
    showToast(`已登记 ${uploads.length} 个资产。`);
  } catch (error) {
    state.apiStatus = "error";
    state.apiMessage = error.message || "Upload failed.";
    renderApiSyncPanel();
    showToast("上传失败。");
  }
}

async function deleteUploadedAsset(upload) {
  if (!upload) {
    showToast("没有找到要删除的上传素材。");
    return;
  }

  const confirmed = window.confirm(`删除上传素材“${upload.name}”？已生成的 3D 模型会保留。`);
  if (!confirmed) return;

  try {
    if (isHttpServed() && upload.source !== "browser-local" && upload.id) {
      const result = await requestPlatformApi(platformApiProjectPath(`/uploads/${encodeURIComponent(upload.id)}`), {
        method: "DELETE",
      });
      const project = result.project;
      if (project) {
        if (Array.isArray(project.uploads)) state.uploads = project.uploads;
        if (Array.isArray(project.runs)) state.runs = project.runs;
        state.activeRunId = state.runs.some((run) => run.id === project.activeRunId) ? project.activeRunId : state.activeRunId;
      } else {
        removeUploadFromLocalState(upload);
      }
      state.apiStatus = "synced";
      state.apiMessage = `Deleted ${upload.name}.`;
    } else {
      removeUploadFromLocalState(upload);
      state.apiStatus = isHttpServed() ? "synced" : "local";
      state.apiMessage = `Deleted ${upload.name} from local uploads.`;
    }
    writeProjectStore();
    render();
    showToast(`${upload.name} 已删除，生成模型已保留。`);
  } catch (error) {
    state.apiStatus = "error";
    state.apiMessage = error.message || "Upload delete failed.";
    renderApiSyncPanel();
    showToast("删除上传素材失败。");
  }
}

function handleUploadedAssetAction(event) {
  const control = event.target.closest("[data-upload-action]");
  if (!control) return;
  const key = decodeURIComponent(control.dataset.uploadKey || "");
  const upload = findUploadByKey(key);
  if (control.dataset.uploadAction === "delete") {
    deleteUploadedAsset(upload);
  }
}

async function advanceRunWithPlatformApi(run) {
  const result = await requestPlatformApi(platformApiProjectPath(`/runs/${encodeURIComponent(run.id)}/advance`), {
    method: "POST",
    body: JSON.stringify({ run }),
  });
  return result.run || result;
}

async function failRunWithPlatformApi(run) {
  const result = await requestPlatformApi(platformApiProjectPath(`/runs/${encodeURIComponent(run.id)}/fail`), {
    method: "POST",
    body: JSON.stringify({ run }),
  });
  return result.run || result;
}

async function retryRunWithPlatformApi(run) {
  const result = await requestPlatformApi(platformApiProjectPath(`/runs/${encodeURIComponent(run.id)}/retry`), {
    method: "POST",
    body: JSON.stringify({ run }),
  });
  return result.run || result;
}

async function executeWorkerWithPlatformApi(run, worker, adapterId) {
  const result = await requestPlatformApi(platformApiProjectPath(`/runs/${encodeURIComponent(run.id)}/jobs/${encodeURIComponent(worker)}/execute`), {
    method: "POST",
    body: JSON.stringify({ run, adapterId }),
  });
  return result;
}

async function loadToolchainRuntime() {
  if (!isHttpServed()) return;
  try {
    state.toolchainRuntime = await requestPlatformApi(`${platformApiBasePath}/toolchains`);
    renderToolchainBridge();
    renderRunConsole();
    renderApiSyncPanel();
  } catch (error) {
    state.toolchainRuntime = null;
  }
}

async function executeActiveAdapter() {
  if (isGenerationPending()) {
    showToast(`${generationStatusText()}，请等待当前生成完成。`);
    return;
  }

  const run = getActiveRun();
  if (!run) {
    showToast("请先启动一次生成记录。");
    return;
  }
  if (!isHttpServed()) {
    showToast("请通过本地平台 API 服务打开页面后再执行 Adapter。");
    return;
  }
  if (!state.toolchainRuntime) {
    await loadToolchainRuntime();
  }

  const { adapter } = selectAdapterForRun(run);
  if (!adapter) {
    showToast(`${run.id} 当前没有可执行的 Adapter。`);
    return;
  }
  ensureRunHasAdapterJob(run, adapter);
  const workerJob = findJobForAdapter(run, adapter);

  try {
    beginRunGenerationFeedback(run, {
      workerJob,
      label: adapter.label,
      eventTitle: `${adapter.label} 生成中`,
      eventDetail: "已提交到本地平台 API，正在等待真实模型返回；Hunyuan official-sync 可能需要 60 秒以上。",
    });
    showToast(`${adapter.label} 生成中，真实模型返回前请稍候。`);
    const result = await executeWorkerWithPlatformApi(run, workerJob.worker, adapter.id);
    endRunGenerationFeedback();
    replaceWorkflowRun(result.run);
    state.apiStatus = "synced";
    state.apiMessage = `${adapter.id} adapter ${result.adapterJob?.status || "completed"}.`;
    writeProjectStore();
    render();
    const previewableAsset = collectGeneratedAssets(result.run).find((asset) => previewFormat(asset));
    if (previewableAsset) previewAsset(previewableAsset);
    showToast(`${adapter.label} 已执行。`);
  } catch (error) {
    endRunGenerationFeedback();
    state.apiStatus = "error";
    state.apiMessage = error.message || "Adapter execution failed.";
    renderApiSyncPanel();
    showToast("Adapter 执行失败。");
  }
}

function renderApiSyncPanel() {
  const httpServed = isHttpServed();
  let label = "local only";
  let color = "var(--amber)";
  if (httpServed && state.apiStatus === "running") {
    label = "生成中";
    color = "var(--amber)";
  } else if (httpServed && state.apiStatus === "synced") {
    label = "synced";
    color = "var(--green)";
  } else if (httpServed && state.apiStatus === "error") {
    label = "offline";
    color = "var(--rose)";
  } else if (httpServed) {
    label = "ready";
    color = "var(--blue)";
  }

  elements.apiSyncStatus.textContent = label;
  elements.apiSyncStatus.style.background = color;
  elements.apiSyncStatus.style.color = "#ffffff";
  const statusMessage = state.activeGeneration ? generationStatusText(state.activeGeneration.runId) : state.apiMessage;
  elements.apiSyncSummary.innerHTML = [
    ["Endpoint", httpServed ? `${window.location.origin}${platformApiBasePath}` : "platform API required"],
    ["Project", state.projectId],
    ["Runs", `${state.runs.length} saved`],
    ["Runtime", state.toolchainRuntime?.profile ? `${state.toolchainRuntime.profile.gpu}, ${state.toolchainRuntime.profile.memoryGb}GB` : "not checked"],
    ["Status", statusMessage],
  ]
    .map(
      ([name, value]) => `
        <div class="api-sync-stat">
          <span>${name}</span>
          <strong>${value}</strong>
        </div>
      `,
    )
    .join("");
}

async function syncProjectToPlatformApi() {
  if (!isHttpServed()) {
    state.apiStatus = "error";
    state.apiMessage = "Open the app through the local platform API server.";
    renderApiSyncPanel();
    showToast("请通过本地平台 API 服务打开页面后再同步。");
    return;
  }

  try {
    const snapshot = buildProjectExportSnapshot();
    const result = await requestPlatformApi(platformApiProjectPath("/sync"), {
      method: "POST",
      body: JSON.stringify(snapshot),
    });
    state.apiStatus = "synced";
    state.apiMessage = `Synced ${result.runs?.length || snapshot.runs.length} runs at ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}.`;
    renderApiSyncPanel();
    showToast("项目已同步到本地平台 API。");
  } catch (error) {
    state.apiStatus = "error";
    state.apiMessage = "Platform API is not reachable.";
    renderApiSyncPanel();
    showToast("同步失败：本地平台 API 未连接。");
  }
}

async function pullProjectFromPlatformApi() {
  if (!isHttpServed()) {
    state.apiStatus = "error";
    state.apiMessage = "Open the app through the local platform API server.";
    renderApiSyncPanel();
    showToast("请通过本地平台 API 服务打开页面后再拉取。");
    return;
  }

  try {
    const snapshot = await requestPlatformApi(platformApiProjectPath());
    const project = normalizeImportedProject(snapshot);
    applyImportedProject(project);
    const saved = writeProjectStore();
    state.apiStatus = "synced";
    state.apiMessage = `Pulled ${project.runs.length} runs from local platform API.`;
    syncControls();
    render();
    showToast(saved ? "已从本地平台 API 拉取项目。" : "已从本地平台 API 拉取项目，本浏览器未开放持久化。");
  } catch (error) {
    state.apiStatus = "error";
    state.apiMessage = "Platform API is not reachable.";
    renderApiSyncPanel();
    showToast("拉取失败：本地平台 API 未连接。");
  }
}

async function autoPullProjectFromPlatformApi() {
  if (!isHttpServed()) return;
  try {
    const snapshot = await requestPlatformApi(platformApiProjectPath());
    const project = normalizeImportedProject(snapshot);
    applyImportedProject(project);
    writeProjectStore();
    state.apiStatus = "synced";
    state.apiMessage = `Loaded ${project.runs.length} runs from local platform API.`;
    syncControls();
    render();
  } catch (error) {
    state.apiStatus = "error";
    state.apiMessage = "Platform API is not reachable.";
    renderApiSyncPanel();
  }
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove("is-visible"), 2600);
}

document.querySelectorAll(".method-tab").forEach((button) => {
  button.addEventListener("click", () => setMethod(button.dataset.method));
});

document.querySelectorAll(".mode-button").forEach((button) => {
  button.addEventListener("click", () => {
    state.density = button.dataset.density;
    render();
  });
});

document.querySelectorAll(".viewer-tab").forEach((button) => {
  button.addEventListener("click", () => {
    state.preview = button.dataset.view;
    render();
  });
});

document.querySelector("#copyPlanButton").addEventListener("click", copyPlan);
elements.startRunButton.addEventListener("click", startWorkflowRun);
elements.advanceQueueButton.addEventListener("click", advanceActiveRun);
elements.executeAdapterButton.addEventListener("click", executeActiveAdapter);
elements.adapterSelect.addEventListener("change", (event) => {
  state.selectedAdapterId = event.target.value || null;
  renderRunConsole();
});
elements.failJobButton.addEventListener("click", failActiveRunWorker);
elements.retryJobButton.addEventListener("click", retryFailedRunWorker);
elements.clearRunsButton.addEventListener("click", clearWorkflowRuns);
elements.exportProjectButton.addEventListener("click", exportProjectJson);
elements.importProjectButton.addEventListener("click", () => elements.importProjectInput.click());
elements.importProjectInput.addEventListener("change", importProjectFile);
elements.assetUploadButton.addEventListener("click", () => elements.assetUploadInput.click());
elements.importGraphdecoButton.addEventListener("click", importGraphdecoOutputs);
elements.importGraphdecoPathButton.addEventListener("click", importGraphdecoLocalPath);
elements.assetUploadInput.addEventListener("change", handleAssetUpload);
elements.uploadedAssetList.addEventListener("click", handleUploadedAssetAction);
elements.syncApiButton.addEventListener("click", syncProjectToPlatformApi);
elements.pullApiButton.addEventListener("click", pullProjectFromPlatformApi);
document.querySelector("#resetButton").addEventListener("click", () => setMethod(state.method));

elements.runHistory.addEventListener("click", (event) => {
  const action = event.target.closest("[data-run-action]");
  if (action) {
    event.stopPropagation();
    if (action.dataset.runAction === "delete") deleteWorkflowRun(action.dataset.runId);
    return;
  }

  const button = event.target.closest("[data-run-id]");
  if (button) selectWorkflowRun(button.dataset.runId);
});

elements.artifactList.addEventListener("click", handleArtifactAction);
elements.adapterResult.addEventListener("click", handleArtifactAction);

elements.methodComparisonGrid.addEventListener("click", (event) => {
  const button = event.target.closest("[data-route-method]");
  if (!button) return;
  const method = button.dataset.routeMethod;
  const title = methodProfiles[method]?.shortTitle || method;
  setMethod(method, { preserveProjectConfig: true });
  showToast(`已切换到 ${title}，并保留当前项目约束。`);
});

["sourceType", "targetOutput", "photoCount", "overlap", "gpuMemory", "qualityTarget", "generationMode"].forEach((id) => {
  elements[id].addEventListener("input", (event) => {
    const value = event.target.type === "range" ? Number(event.target.value) : event.target.value;
    state[id] = value;
    updateRangeLabels();
    writeProjectStore();
    render();
  });
});

elements.generationBrief.addEventListener("input", (event) => {
  state.generationBrief = normalizeBrief(event.target.value);
  updateRangeLabels();
  writeProjectStore();
});

hydrateProjectStore();
syncControls();
render();
loadToolchainRuntime();
autoPullProjectFromPlatformApi();
requestAnimationFrame(animate);
