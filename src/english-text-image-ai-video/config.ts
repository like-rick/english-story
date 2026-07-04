import { config as dotenv } from "dotenv";
import { resolve } from "path";

dotenv();

export const cfg = {
  /** DeepSeek API */
  deepseek: {
    apiKey: process.env.DEEPSEEK_API_KEY || "",
    baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/v1",
    model: process.env.DEEPSEEK_MODEL || "deepseek-chat",
  },

  /** 硅基流动 文生图 API */
  siliconflow: {
    apiKey: process.env.SILICONFLOW_API_KEY || "",
    baseUrl: process.env.SILICONFLOW_BASE_URL || "https://api.siliconflow.cn/v1/images/generations",
    model: process.env.SILICONFLOW_MODEL || "",
    imageSize: process.env.SILICONFLOW_IMAGE_SIZE || "720x1280",
    batchSize: Number(process.env.SILICONFLOW_BATCH_SIZE) || 1,
    numInferenceSteps: Number(process.env.SILICONFLOW_STEPS) || 20,
    guidanceScale: Number(process.env.SILICONFLOW_GUIDANCE) || 7.5,
    seed: Number(process.env.SILICONFLOW_SEED) || 0,
  },

  /** 阿里万相 图生视频 API (DashScope) — 多模型容错链 */
  wanxiang: {
    apiKey: process.env.WANXIANG_API_KEY || "",
    baseUrl: process.env.WANXIANG_BASE_URL || "https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis",
    duration: Number(process.env.WANXIANG_DURATION) || 5,
    promptExtend: process.env.WANXIANG_PROMPT_EXTEND !== "false",
    pollIntervalMs: 8000,
    pollMaxAttempts: 60,
    /** 按优先级排列 — 当前模型额度用尽自动切换下一个 */
    models: [
      { name: "wan2.6-i2v-flash", resolution: "720P" },
      { name: "wan2.5-i2v-preview", resolution: "720P" },
      { name: "wan2.6-i2v", resolution: "720P" },
    ],
    /** 额度用尽日志文件 */
    quotaLogPath: resolve(process.cwd(), "output", "quota_exhausted.log"),
  },

  /** 视频规格 */
  video: {
    width: 720,
    height: 1280,
    fps: 24,
    sceneMinDuration: 7,
    sceneMaxDuration: 10,
    totalMinDuration: 45,
    totalMaxDuration: 60,
  },

  /** TTS */
  tts: {
    voice: process.env.TTS_VOICE || "en-US-AnaNeural",
    rate: process.env.TTS_RATE || "-10%",
  },

  /** 字幕 */
  subtitle: {
    font: "Fredoka One",
    fontSize: 48,
    primaryColor: "&H00FFFFFF",
    outlineColor: "&H00000000",
    outline: 3,
  },

  /** 输出 */
  output: {
    root: resolve(process.cwd(), "output"),
  },

  /** 重试 */
  retry: {
    maxAttempts: 3,
    delayMs: 2000,
  },

  /** 风格固定词 — 追加到所有 image_prompt */
  styleSuffix:
    "Pixar style, storybook illustration, cute characters, bright colors, children book, 3D cartoon, high quality, 9:16 vertical composition, anatomically correct, correct number of limbs",
};
