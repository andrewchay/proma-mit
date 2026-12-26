import type { EditorialVideoProviderStatus } from '@gravitas/shared'
import { writeFile } from 'node:fs/promises'

/**
 * 视频生成引擎统一接口
 * 支持 Seedance（字节/火山方舟）和 MiniMax H3
 *
 * 引擎配置（apiKey/baseUrl）可由上层（渠道凭据解析器）显式注入，
 * 未注入时回退到环境变量 VOLCENGINE_API_KEY / MINIMAX_API_KEY。
 */

// ============================================================
// 类型定义
// ============================================================

export interface VideoGenerationRequest {
  /** 视频描述提示词 */
  prompt: string;
  /** 生成引擎 */
  engine: "seedance" | "minimax-h3";
  /** 生成方式 */
  method: "text_to_video" | "image_to_video" | "video_extend";
  /** 时长（秒） */
  duration: 5 | 10;
  /** 宽高比 */
  aspectRatio: "9:16" | "16:9" | "1:1" | "3:4";
  /** 引擎模型 ID（如 doubao-seedance-2-5-260628；缺省使用各引擎默认） */
  model?: string;
  /** 首帧图片（base64 或 URL，用于 image_to_video） */
  firstFrameImage?: string;
  /** 待延长的视频（用于 video_extend） */
  sourceVideoUrl?: string;
  /** 只在本地检查。已受理的任务先保存回执，再决定是否继续轮询。 */
  assertAccess?: () => void;
  signal?: AbortSignal;
}

export interface VideoGenerationResult {
  /** 任务状态 */
  status: "pending" | "processing" | "success" | "failed";
  /** 任务 ID */
  taskId: string;
  /** 视频 URL（成功时） */
  videoUrl?: string;
  /** 错误信息 */
  error?: string;
  /** 引擎类型 */
  engine: string;
  /** 创建时间 */
  createdAt: number;
  /** 完成时间 */
  completedAt?: number;
}

export interface VideoEngineConfig {
  apiKey: string;
  baseUrl: string;
  timeout?: number;
}

interface SeedanceOutput {
  video_url?: string
  url?: string
}

/** 视频任务创建/查询响应（按厂商返回字段宽松建模） */
interface VideoTaskResponse {
  model?: string
  id?: string
  task_id?: string
  status?: string
  video_url?: string
  output_url?: string
  result_url?: string
  error_message?: string
  error?: string | { message?: string; code?: string }
  message?: string
  content?: SeedanceOutput | SeedanceOutput[]
  data?: { content?: SeedanceOutput | SeedanceOutput[] }
}

type VideoTaskJson = VideoTaskResponse

// ============================================================
// Seedance 引擎（火山方舟 · 内容生成任务 API）
// ============================================================

const SEEDANCE_DEFAULT_MODEL = "doubao-seedance-2-5-260628";

const SEEDANCE_DEFAULT_CONFIG: VideoEngineConfig = {
  apiKey: process.env.VOLCENGINE_API_KEY || "",
  baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
  timeout: 120000, // 2 分钟超时
};

/** Seedance contents/generations/tasks 请求的 content 项 */
export interface SeedanceContentItem {
  type: "text" | "image_url";
  text?: string;
  image_url?: { url: string };
  role?: 'first_frame';
}

interface SeedanceTaskBody {
  model: string
  content: SeedanceContentItem[]
  resolution?: '720p'
  ratio?: VideoGenerationRequest['aspectRatio'] | 'adaptive'
  duration?: VideoGenerationRequest['duration']
}

/** 提交包装器负责登记派发及回执。旧请求只用于匹配升级前已落盘的回执。 */
export type SeedanceSubmit = (
  body: SeedanceTaskBody,
  create: () => Promise<string>,
  previousBody?: SeedanceTaskBody,
) => Promise<string>

/**
 * 使用 Seedance 生成视频（火山方舟 contents/generations/tasks 接口）
 *
 * 创建任务：POST {baseUrl}/contents/generations/tasks
 *   返回 { id: "cgt-xxx" }
 * 查询任务：GET  {baseUrl}/contents/generations/tasks/{id}
 *   成功时 status=succeeded，方舟原生视频地址位于 content.video_url
 */
export async function generateVideoWithSeedance(
  request: VideoGenerationRequest,
  config: VideoEngineConfig = SEEDANCE_DEFAULT_CONFIG,
  submit?: SeedanceSubmit,
): Promise<VideoGenerationResult> {
  const startTime = Date.now();
  const model = request.model ?? SEEDANCE_DEFAULT_MODEL;

  try {
    const previousBody = { model, content: buildSeedanceContent(request) }
    // 受控作业显式传输规格。旧请求体只用于查找兼容回执。
    const content: SeedanceContentItem[] = [{ type: 'text', text: request.prompt }]
    if (request.method === 'image_to_video' && request.firstFrameImage) {
      content.push({ type: 'image_url', image_url: { url: request.firstFrameImage }, role: 'first_frame' })
    }
    const body: SeedanceTaskBody = submit
      ? { model, content, resolution: '720p', ratio: content.length === 2 ? 'adaptive' : request.aspectRatio, duration: request.duration }
      : previousBody
    const create = async (): Promise<string> => {
      const createResponse = await fetch(`${config.baseUrl}/contents/generations/tasks`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        ...(submit ? { redirect: 'error', signal: AbortSignal.timeout(30_000) } as const : {}),
      });
      if (!createResponse.ok) {
        if (submit) throw new Error(`Seedance API error: ${createResponse.status}`);
        throw new Error(`Seedance API error: ${createResponse.status} - ${await createResponse.text()}`);
      }

      const data = await createResponse.json() as VideoTaskJson;
      const taskId = data.id || data.task_id;
      if (!taskId || (submit && (createResponse.redirected || data.error || (data.id && data.task_id && data.id !== data.task_id)))) {
        throw new Error("Seedance API returned no reliable task id");
      }
      return taskId;
    };
    const taskId = submit ? await submit(body, create, body === previousBody ? undefined : previousBody) : await create();
    const result = await pollSeedanceTask(taskId, config, submit ? model : undefined, request);

    return {
      ...result,
      createdAt: startTime,
      completedAt: Date.now(),
    };
  } catch (error) {
    return {
      status: "failed",
      taskId: "",
      error: error instanceof Error ? error.message : String(error),
      engine: "seedance",
      createdAt: startTime,
    };
  }
}

/**
 * 组装 Seedance 文本提示词（prompt + 生成参数）
 *
 * 保留旧生成链路及历史回执中以 "--key value" 追加参数的请求格式：
 *   "...文案... --ratio 9:16 --fps 24 --resolution 720p --duration 5"
 */
function buildSeedanceTextPrompt(request: VideoGenerationRequest): string {
  const parts = [request.prompt];
  parts.push(`--ratio ${request.aspectRatio}`);
  parts.push("--fps 24");
  parts.push("--resolution 720p");
  parts.push(`--duration ${request.duration}`);
  return parts.join(" ");
}

/**
 * 组装 Seedance content 数组。
 *
 * - 文生视频（text_to_video）：仅含 text（提示词 + 生成参数）
 * - 图生视频（image_to_video）：在 text 后追加 image_url 首帧图
 * - 首帧图支持公网 URL 或 base64 data URL（data:image/<fmt>;base64,...）
 *
 * 注意：image_to_video 但未提供 firstFrameImage 时，不追加 image_url
 * （由调用方保证降级为 text_to_video，或在此处静默按文生视频处理）。
 */
export function buildSeedanceContent(request: VideoGenerationRequest): SeedanceContentItem[] {
  const content: SeedanceContentItem[] = [
    { type: "text", text: buildSeedanceTextPrompt(request) },
  ];
  if (request.method === "image_to_video" && request.firstFrameImage) {
    content.push({
      type: "image_url",
      image_url: { url: request.firstFrameImage },
    });
  }
  return content;
}

async function requestSeedanceTask(taskId: string, config: VideoEngineConfig, verifySource: boolean, signal?: AbortSignal) {
  const timeout = verifySource ? AbortSignal.timeout(30_000) : undefined
  return fetch(`${config.baseUrl}/contents/generations/tasks/${taskId}`, {
    headers: { Authorization: `Bearer ${config.apiKey}` },
    ...(timeout ? { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout } as const : {}),
  })
}

// 手动对账和受控轮询都必须认出同一任务、同一模型，别名同时出现时不能冲突。
function matchesSeedanceReceipt(data: VideoTaskJson | null, taskId: string, model: string): boolean {
  return !!data && (data.id ?? data.task_id) === taskId
    && (data.id === undefined || data.id === taskId)
    && (data.task_id === undefined || data.task_id === taskId)
    && data.model === model
}

/** 单次读取原任务。返回白名单字段，不向工作台传递签名链接和原始响应。 */
export async function readSeedanceTaskStatus(taskId: string, config: VideoEngineConfig, model: string): Promise<EditorialVideoProviderStatus> {
  if (!/^[\w-]{1,256}$/.test(taskId)) throw new Error('原任务号无效')
  const response = await requestSeedanceTask(taskId, config, true).catch(() => {
    throw new Error('无法连接方舟查询原任务')
  })
  if (!response.ok || response.redirected) throw new Error('方舟原任务查询失败（HTTP ' + response.status + '）')
  const data = await response.json().catch(() => null)
  if (!matchesSeedanceReceipt(data, taskId, model)) {
    throw new Error('方舟返回的任务号或模型与原记录不符')
  }

  const status = data.status === 'completed' ? 'succeeded' : data.status === 'canceled' ? 'cancelled' : data.status
  const known = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'expired']
  const positive = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
  const tokens = data.usage?.completion_tokens
  return {
    status: known.includes(status) ? status : 'unknown',
    ...(typeof data.resolution === 'string' && /^(480p|720p|1080p|4k)$/i.test(data.resolution) ? { resolution: data.resolution } : {}),
    ...(typeof data.ratio === 'string' && /^\d{1,2}:\d{1,2}$/.test(data.ratio) ? { ratio: data.ratio } : {}),
    duration: positive(data.duration),
    fps: positive(data.framespersecond),
    completionTokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : undefined,
    checkedAt: Date.now(),
  }
}

/**
 * 轮询 Seedance 视频生成任务
 * @param taskId 任务 ID
 * @param config 引擎配置
 * @param request 受控作业的权限与取消信号
 * @param maxAttempts 最大轮询次数（默认 60 次，每 5 秒一次，共 300 秒）
 */
async function pollSeedanceTask(
  taskId: string,
  config: VideoEngineConfig,
  expectedModel?: string,
  request?: VideoGenerationRequest,
  maxAttempts: number = 60,
): Promise<VideoGenerationResult> {
  const pollInterval = 5000; // 5 秒

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (!expectedModel || attempt > 0) await new Promise((resolve) => setTimeout(resolve, pollInterval));

    // 放在网络异常重试之外，撤权后不再自动查询。
    request?.assertAccess?.()
    try {
      const response = await requestSeedanceTask(taskId, config, Boolean(expectedModel), request?.signal);

      if (!response.ok) {
        console.warn(`Poll attempt ${attempt + 1} failed: ${response.status}`);
        continue;
      }

      const data = await response.json() as VideoTaskJson;
      if (expectedModel && (response.redirected || !matchesSeedanceReceipt(data, taskId, expectedModel))) {
        return { status: "failed", taskId, error: "Seedance 回执与原任务或模型不匹配", engine: "seedance", createdAt: Date.now() };
      }
      const status = data.status;

      if (status === "succeeded" || status === "completed") {
        const videoUrl = extractSeedanceVideoUrl(data);
        if (!videoUrl || (expectedModel && !videoUrl.startsWith("https://"))) {
          return {
            status: "failed",
            taskId,
            error: "任务成功但未找到视频 URL",
            engine: "seedance",
            createdAt: Date.now(),
          };
        }
        return {
          status: "success",
          taskId,
          videoUrl,
          engine: "seedance",
          createdAt: Date.now(),
        };
      }

      if (status === "failed" || (expectedModel && (status === "expired" || status === "cancelled" || status === "canceled"))) {
        return {
          status: "failed",
          taskId,
          error: typeof data.error === "string" ? data.error : (data.error?.message ?? "Unknown error"),
          engine: "seedance",
          createdAt: Date.now(),
        };
      }

      // 仍在处理中（queued / running / processing ...），继续轮询
      console.log(`Seedance task ${taskId} status: ${status}, attempt ${attempt + 1}/${maxAttempts}`);
    } catch (error) {
      request?.assertAccess?.()
      console.warn(`Poll error on attempt ${attempt + 1}:`, error);
    }
  }

  // 超时
  return {
    status: "failed",
    taskId,
    error: `Polling timeout after ${maxAttempts} attempts`,
    engine: "seedance",
    createdAt: Date.now(),
  };
}

/**
 * 从查询结果中提取视频 URL。
 * 兼容火山方舟标准结构（content[].video_url）与部分聚合商的兼容结构（result_url / data.content）。
 */
function extractSeedanceVideoUrl(data: VideoTaskJson): string | undefined {
  const outputs = [data.content, data.data?.content].flatMap(content => content ?? []);
  const contentUrl = outputs.map(item => item.video_url || item.url).find(url => typeof url === 'string' && url.length > 0);
  if (contentUrl) return contentUrl;

  // 顶层 result_url / output_url / video_url 兜底
  return data.result_url || data.output_url || data.video_url;
}

// ============================================================
// MiniMax H3 引擎
// ============================================================

const MINIMAX_DEFAULT_CONFIG: VideoEngineConfig = {
  apiKey: process.env.MINIMAX_API_KEY || "",
  baseUrl: "https://api.minimax.cn/v2",
  timeout: 120000,
};

/**
 * 使用 MiniMax H3（V2 协议）生成视频
 *
 * V2 契约（2026-10 官方文档核对）：
 *   创建  POST {base}/video_generation                 body: { model, content[], resolution, duration, ratio }
 *   查询  GET  {base}/query/video_generation/{task_id}  状态: queued|running|succeeded|failed|cancelled
 *   成片  task.content.url（查询响应直接给出，无需 files/retrieve）
 * baseUrl 必须为含 /v2 的根（resolver 已归一化；env 默认 https://api.minimax.cn/v2）
 */
export async function generateVideoWithMiniMax(
  request: VideoGenerationRequest,
  config: VideoEngineConfig = MINIMAX_DEFAULT_CONFIG
): Promise<VideoGenerationResult> {
  const startTime = Date.now();
  try {
    // 1. 创建任务：content 数组（text 必填）；首帧图 → image_url + role=first_frame
    const content: Array<Record<string, unknown>> = [{ type: "text", text: request.prompt }];
    if (request.firstFrameImage) {
      content.push({ type: "image_url", image_url: { url: request.firstFrameImage }, role: "first_frame" });
    }
    const body: Record<string, unknown> = {
      model: request.model ?? "MiniMax-H3",
      content,
      resolution: "768P",
      duration: request.duration,
    };
    // 文生视频 ratio 必填且不可 adaptive；图生视频由首帧图决定比例（不传，接口强制 adaptive）
    if (!request.firstFrameImage) body.ratio = request.aspectRatio;

    const createResponse = await fetch(`${config.baseUrl}/video_generation`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!createResponse.ok) {
      const errorText = await createResponse.text();
      throw new Error(`MiniMax V2 API error: ${createResponse.status} - ${errorText.slice(0, 300)}`);
    }
    const created = (await createResponse.json()) as { task_id?: string };
    const taskId = created.task_id;
    if (!taskId) throw new Error("MiniMax V2 API returned no task_id");

    // 2. 轮询：10s 间隔，最长 12 分钟（生成通常 2–6 分钟）
    const pollInterval = 10000;
    const maxAttempts = 72;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
      let task: { status?: string; content?: { url?: string }; error?: { message?: string } } | undefined;
      try {
        const res = await fetch(`${config.baseUrl}/query/video_generation/${taskId}`, {
          headers: { Authorization: `Bearer ${config.apiKey}` },
        });
        if (res.status === 401 || res.status === 403) {
          return {
            status: "failed",
            taskId,
            error: `鉴权失败（${res.status}）：key 无视频权限或已过期`,
            engine: "minimax-h3",
            createdAt: startTime,
          };
        }
        if (!res.ok) continue;
        task = (await res.json() as { task?: typeof task }).task;
      } catch (error) {
        console.warn(`[MiniMax V2] 轮询第 ${attempt} 次失败:`, error);
        continue;
      }
      if (task?.status === "succeeded") {
        const videoUrl = task.content?.url;
        if (!videoUrl) {
          return { status: "failed", taskId, error: "任务成功但响应缺少 content.url", engine: "minimax-h3", createdAt: startTime };
        }
        return { status: "success", taskId, videoUrl, engine: "minimax-h3", createdAt: startTime, completedAt: Date.now() };
      }
      if (task?.status === "failed" || task?.status === "cancelled") {
        return {
          status: "failed",
          taskId,
          error: task.error?.message ?? (task.status === "cancelled" ? "任务已取消" : "任务失败"),
          engine: "minimax-h3",
          createdAt: startTime,
        };
      }
      // queued / running → 继续等待
    }
    return {
      status: "failed",
      taskId,
      error: `轮询超时（${maxAttempts * (pollInterval / 1000)} 秒）`,
      engine: "minimax-h3",
      createdAt: startTime,
    };
  } catch (error) {
    return {
      status: "failed",
      taskId: "",
      error: error instanceof Error ? error.message : String(error),
      engine: "minimax-h3",
      createdAt: startTime,
    };
  }
}
// ============================================================
// 统一接口
// ============================================================

/**
 * 统一视频生成接口
 * 根据 request.engine 自动选择对应引擎；可注入 engineConfig（渠道凭据）。
 */
export async function generateVideo(
  request: VideoGenerationRequest,
  engineConfig?: VideoEngineConfig,
  seedanceSubmit?: SeedanceSubmit,
): Promise<VideoGenerationResult> {
  switch (request.engine) {
    case "seedance":
      return generateVideoWithSeedance(request, engineConfig, seedanceSubmit);
    case "minimax-h3":
      return generateVideoWithMiniMax(request, engineConfig);
    default:
      return {
        status: "failed",
        taskId: "",
        error: `Unsupported engine: ${request.engine}`,
        engine: request.engine,
        createdAt: Date.now(),
      };
  }
}

/**
 * 批量生成视频片段（用于多镜分镜）
 */
export async function generateVideoBatch(
  requests: VideoGenerationRequest[],
  engineConfig?: VideoEngineConfig
): Promise<VideoGenerationResult[]> {
  // 并行生成所有片段
  const results = await Promise.all(
    requests.map((req) => generateVideo(req, engineConfig))
  );
  return results;
}

// ============================================================
// 引擎选择策略
// ============================================================

export interface EngineSelectionCriteria {
  /** 是否包含人物出镜 */
  hasHuman?: boolean;
  /** 投放平台 */
  platform?: "douyin" | "xiaohongshu" | "bilibili" | "weibo";
  /** 运动类型 */
  motionType?: "static" | "dynamic" | "physics";
  /** 预算级别 */
  budget?: "low" | "medium" | "high";
}

/**
 * 根据场景推荐视频生成引擎
 */
export function recommendEngine(criteria: EngineSelectionCriteria): "seedance" | "minimax-h3" {
  const { hasHuman, platform, motionType } = criteria;

  // 人物出镜 → Seedance（字节人脸数据优势）
  if (hasHuman) return "seedance";

  // 抖音平台 → Seedance（原生优化）
  if (platform === "douyin") return "seedance";

  // 大运动/物理特效 → MiniMax H3
  if (motionType === "dynamic" || motionType === "physics") return "minimax-h3";

  // 默认推荐 Seedance
  return "seedance";
}

// ============================================================
// 工具函数
// ============================================================

/**
 * 下载视频到本地
 */
export async function downloadVideo(
  videoUrl: string,
  outputPath: string,
  signal?: AbortSignal,
): Promise<string> {
  const response = signal
    ? await fetch(videoUrl, { signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]) })
    : await fetch(videoUrl);

  if (!response.ok) {
    throw new Error(`Failed to download video: ${response.status}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer())
  signal?.throwIfAborted()
  await writeFile(outputPath, buffer, { signal })

  return outputPath;
}

/**
 * 检查引擎可用性
 */
export async function checkEngineHealth(engine: "seedance" | "minimax-h3"): Promise<boolean> {
  try {
    const config = engine === "seedance" ? SEEDANCE_DEFAULT_CONFIG : MINIMAX_DEFAULT_CONFIG;

    // 简单检查 API Key 是否配置
    if (!config.apiKey) return false;

    // TODO: 可以添加更完整的健康检查（如调用 list models API）
    return true;
  } catch {
    return false;
  }
}
