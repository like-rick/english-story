import { cfg } from "./config.js";
import { ModuleResult } from "./types.js";
import { log, err, ensureDir } from "./utils.js";
import { execSync } from "child_process";
import { existsSync, writeFileSync, readFileSync } from "fs";
import { dirname } from "path";

/**
 * 图片生成模块 — 硅基流动 API
 *   POST https://api.siliconflow.cn/v1/images/generations
 *   文档: https://docs.siliconflow.cn/api-reference/images/images-generations
 *
 *   支持可选参考图 (image 字段) 用于保持角色一致性
 */
export async function generateImage(
  imagePrompt: string,
  outputPath: string,
  referenceImagePath?: string,
): Promise<ModuleResult> {
  const hasStyle = imagePrompt.includes("Pixar style");
  const prompt = imagePrompt + (hasStyle ? ", anatomically correct, correct number of limbs" : ", " + cfg.styleSuffix);
  log("IMAGE", `Generating: ${outputPath}`);
  log("IMAGE", `Prompt: ${prompt.slice(0, 120)}...`);
  if (referenceImagePath) {
    log("IMAGE", `Reference: ${referenceImagePath}`);
  }

  if (cfg.siliconflow.apiKey && cfg.siliconflow.model) {
    try {
      await callSiliconFlow(prompt, outputPath, referenceImagePath);
      if (existsSync(outputPath)) {
        const label = referenceImagePath ? "SiliconFlow (with reference)" : "SiliconFlow image generated";
        return { success: true, message: label, path: outputPath };
      }
    } catch (e: any) {
      err("IMAGE", `SiliconFlow failed: ${e.message}, falling back to placeholder`);
    }
  } else {
    log("IMAGE", "SILICONFLOW_API_KEY or SILICONFLOW_MODEL not set, using placeholder");
  }

  generatePlaceholderImage(prompt, outputPath);
  return { success: true, message: "Placeholder image generated", path: outputPath };
}

async function callSiliconFlow(
  prompt: string,
  outputPath: string,
  referenceImagePath?: string,
): Promise<void> {
  const body: Record<string, any> = {
    model: cfg.siliconflow.model,
    prompt,
    image_size: cfg.siliconflow.imageSize,
    batch_size: cfg.siliconflow.batchSize,
    num_inference_steps: cfg.siliconflow.numInferenceSteps,
    guidance_scale: cfg.siliconflow.guidanceScale,
  };

  if (cfg.siliconflow.seed > 0) {
    body.seed = cfg.siliconflow.seed;
  }

  // 参考图: 读取为 base64 传入
  if (referenceImagePath && existsSync(referenceImagePath)) {
    const refBuffer = readFileSync(referenceImagePath);
    const ext = referenceImagePath.split(".").pop()?.toLowerCase() || "png";
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/png";
    body.image = `data:${mime};base64,${refBuffer.toString("base64")}`;
  }

  const response = await fetch(cfg.siliconflow.baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.siliconflow.apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`SiliconFlow API error ${response.status}: ${text}`);
  }

  const data = await response.json() as any;
  const imageUrl = data.images?.[0]?.url;

  if (!imageUrl) {
    throw new Error(`SiliconFlow returned no image URL: ${JSON.stringify(data)}`);
  }

  log("IMAGE", `Downloading from: ${imageUrl.slice(0, 60)}...`);

  const imageRes = await fetch(imageUrl);
  if (!imageRes.ok) {
    throw new Error(`Image download failed: ${imageRes.status}`);
  }

  const buffer = Buffer.from(await imageRes.arrayBuffer());
  ensureDir(dirname(outputPath));
  writeFileSync(outputPath, buffer);
  log("IMAGE", `Saved: ${outputPath} (${buffer.length} bytes)`);
}

/** FFmpeg 生成彩色占位图 + 场景文字 */
function generatePlaceholderImage(prompt: string, outputPath: string): void {
  const W = cfg.video.width;
  const H = cfg.video.height;
  const shortDesc = prompt.split(",")[0].slice(0, 60);
  const hash = prompt.split("").reduce((a, c) => a + c.charCodeAt(0), 0);
  const hue = hash % 360;
  const bgColor = `hsl(${hue}, 60%, 75%)`;
  const escapedText = shortDesc.replace(/'/g, "'\\\\''");

  try {
    execSync(
      `ffmpeg -y -f lavfi -i "color=c=${bgColor.replace(/:/g, "\\\\:")}:s=${W}x${H}:d=1" ` +
        `-vf "drawtext=text='${escapedText}':fontsize=36:fontcolor=white:box=1:boxcolor=black@0.5:boxborderw=10:x=(w-text_w)/2:y=(h-text_h)/2" ` +
        `-frames:v 1 "${outputPath}" 2>/dev/null`,
      { timeout: 10000 },
    );
  } catch {
    execSync(
      `ffmpeg -y -f lavfi -i "color=c=0x88AACC:s=${W}x${H}:d=1" -frames:v 1 "${outputPath}" 2>/dev/null`,
      { timeout: 10000 },
    );
  }
}
