import { cfg } from "./config.js";
import { ModuleResult } from "./types.js";
import { log, err, sleep, ensureDir } from "./utils.js";
import { execSync } from "child_process";
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "fs";
import { basename, dirname } from "path";

/**
 * 图生视频模块 — 阿里万相 DashScope API（多模型容错链）
 *   依次尝试 cfg.wanxiang.models，额度用尽自动切换下一个
 */
export async function generateVideo(
  imagePath: string,
  videoPrompt: string,
  outputPath: string,
  targetDuration?: number,
): Promise<ModuleResult> {
  log("VIDEO", `Image: ${imagePath}`);
  log("VIDEO", `Prompt: ${videoPrompt.slice(0, 100)}`);

  if (!cfg.wanxiang.apiKey) {
    log("VIDEO", "WANXIANG_API_KEY not set, using placeholder");
    generateKenBurnsVideo(imagePath, outputPath, cfg.video.sceneMinDuration);
    return { success: true, message: "Placeholder video (Ken Burns)", path: outputPath };
  }

  // 上传图片一次，所有模型共用
  log("VIDEO", "Uploading image to DashScope OSS...");
  let imageUrl: string;
  try {
    imageUrl = await uploadToDashScope(imagePath);
  } catch (e: any) {
    err("VIDEO", `Upload failed: ${e.message}`);
    generateKenBurnsVideo(imagePath, outputPath, cfg.video.sceneMinDuration);
    return { success: true, message: "Placeholder video (Ken Burns)", path: outputPath };
  }

  // 依次尝试模型链
  for (const m of cfg.wanxiang.models) {
    log("VIDEO", `Trying model: ${m.name} (${m.resolution})`);
    try {
      const dur = Math.ceil(targetDuration || cfg.wanxiang.duration);
      await callWanxiang(imageUrl, videoPrompt, outputPath, m.name, m.resolution, dur);
      if (existsSync(outputPath)) {
        return { success: true, message: `Wanxiang (${m.name}, ${m.resolution})`, path: outputPath };
      }
    } catch (e: any) {
      const msg = e.message || "";

      // 参数/图片错误 → 不重试，直接失败
      if (/InvalidParameter|url error|Field required|resolution.*not supported|not exist/i.test(msg)) {
        err("VIDEO", `${m.name} failed (param): ${msg}`);
        // 只有模型不存在才继续尝试下一个
        if (/not exist/i.test(msg)) continue;
        break; // 参数错误，换模型也没用
      }

      // 额度/资源不足 → 记录日志，尝试下一个
      quotaLog(m.name, msg);
      err("VIDEO", `${m.name} quota exhausted: ${msg}`);
      continue;
    }
  }

  err("VIDEO", "All Wanxiang models exhausted, falling back to placeholder");
  generateKenBurnsVideo(imagePath, outputPath, cfg.video.sceneMinDuration);
  return { success: true, message: "Placeholder video (Ken Burns)", path: outputPath };
}

/** 记录额度用尽 */
function quotaLog(modelName: string, detail: string): void {
  try {
    ensureDir(dirname(cfg.wanxiang.quotaLogPath));
    const ts = new Date().toISOString();
    appendFileSync(cfg.wanxiang.quotaLogPath, `[${ts}] ${modelName} | ${detail}\n`, "utf-8");
  } catch { /* 日志失败不影响主流程 */ }
}

/** Step 1: 上传图片到 DashScope OSS */
async function uploadToDashScope(imagePath: string): Promise<string> {
  const imgBuffer = readFileSync(imagePath);
  const fileName = basename(imagePath);

  const policyRes = await fetch(
    `https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=${cfg.wanxiang.models[0].name}`,
    { headers: { Authorization: `Bearer ${cfg.wanxiang.apiKey}` } },
  );
  if (!policyRes.ok) throw new Error(`Upload policy error ${policyRes.status}`);

  const pd = (await policyRes.json() as any).data;
  const key = `${pd.upload_dir}/${fileName}`;

  const fd = new FormData();
  fd.append("OSSAccessKeyId", pd.oss_access_key_id);
  fd.append("Signature", pd.signature);
  fd.append("policy", pd.policy);
  fd.append("x-oss-object-acl", pd.x_oss_object_acl);
  fd.append("x-oss-forbid-overwrite", pd.x_oss_forbid_overwrite);
  fd.append("key", key);
  fd.append("success_action_status", "200");
  fd.append("file", new Blob([imgBuffer]), fileName);

  const upRes = await fetch(pd.upload_host, { method: "POST", body: fd });
  if (upRes.status !== 200) throw new Error(`OSS upload failed: ${upRes.status}`);

  const ossUrl = `oss://${key}`;
  log("VIDEO", `OSS URL: ${ossUrl}`);
  return ossUrl;
}

/** Step 2-4: 提交任务 + 轮询 + 下载 */
async function callWanxiang(
  imageUrl: string,
  videoPrompt: string,
  outputPath: string,
  model: string,
  resolution: string,
  duration: number,
): Promise<void> {
  const body = {
    model,
    input: { img_url: imageUrl, prompt: videoPrompt },
    parameters: {
      resolution,
      duration,
      prompt_extend: cfg.wanxiang.promptExtend,
      audio: false,
    },
  };

  log("VIDEO", `Submitting to ${model}...`);

  const submitRes = await fetch(cfg.wanxiang.baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.wanxiang.apiKey}`,
      "X-DashScope-Async": "enable",
      "X-DashScope-OssResourceResolve": "enable",
    },
    body: JSON.stringify(body),
  });

  if (!submitRes.ok) {
    const text = await submitRes.text();
    throw new Error(`Submit ${submitRes.status}: ${text}`);
  }

  const submitData = await submitRes.json() as any;

  // 检查提交响应中的错误
  if (submitData.code === "InvalidParameter" || submitData.code === "InvalidApiKey") {
    throw new Error(`InvalidParameter: ${submitData.message}`);
  }

  const taskId = submitData.output?.task_id;
  if (!taskId) {
    // 可能是余额不足等
    throw new Error(`No task_id: ${JSON.stringify(submitData).slice(0, 300)}`);
  }

  log("VIDEO", `Task: ${taskId} — polling...`);

  const taskUrl = `https://dashscope.aliyuncs.com/api/v1/tasks/${taskId}`;
  for (let i = 0; i < cfg.wanxiang.pollMaxAttempts; i++) {
    await sleep(cfg.wanxiang.pollIntervalMs);

    const pollRes = await fetch(taskUrl, {
      headers: { Authorization: `Bearer ${cfg.wanxiang.apiKey}` },
    });
    if (!pollRes.ok) throw new Error(`Poll error ${pollRes.status}`);

    const pollData = await pollRes.json() as any;
    const status = pollData.output?.task_status;

    if (status === "SUCCEEDED") {
      const videoUrl =
        pollData.output?.results?.video_url ||
        pollData.output?.video_url ||
        pollData.output?.results?.url ||
        pollData.output?.url;

      if (!videoUrl) {
        log("VIDEO", `Full response: ${JSON.stringify(pollData.output).slice(0, 500)}`);
        throw new Error("SUCCEEDED but no video_url");
      }

      log("VIDEO", "Downloading video...");
      const videoRes = await fetch(videoUrl);
      if (!videoRes.ok) throw new Error(`Video download failed: ${videoRes.status}`);

      const buffer = Buffer.from(await videoRes.arrayBuffer());
      writeFileSync(outputPath, buffer);
      log("VIDEO", `Saved: ${outputPath} (${(buffer.length / 1024).toFixed(0)}KB)`);
      return;
    }

    if (status === "FAILED" || status === "ERROR") {
      throw new Error(
        `Task failed: ${pollData.output?.message || JSON.stringify(pollData.output).slice(0, 300)}`,
      );
    }

    log("VIDEO", `  ${status} (attempt ${i + 1}/${cfg.wanxiang.pollMaxAttempts})`);
  }

  throw new Error(`Task ${taskId} timed out`);
}

/** Ken Burns 占位视频 */
function generateKenBurnsVideo(
  imagePath: string,
  outputPath: string,
  duration: number,
): void {
  const W = cfg.video.width;
  const H = cfg.video.height;
  const fps = cfg.video.fps;
  const frames = Math.ceil(duration * fps);

  // 简化版 Ken Burns — 只做微缩放，不用三角函数，兼容性更好
  execSync(
    `ffmpeg -y -loop 1 -i "${imagePath}" ` +
      `-vf "zoompan=z='min(1.1,1.0+0.1*on/${frames})':d=${frames}:s=${W}x${H}:fps=${fps}" ` +
      `-t ${duration.toFixed(1)} -c:v libx264 -preset fast -pix_fmt yuv420p "${outputPath}" 2>/dev/null`,
    { timeout: 30000 },
  );
}
