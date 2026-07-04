import { cfg } from "./config.js";
import { ModuleResult, SceneFile } from "./types.js";
import { log, err, ensureDir } from "./utils.js";
import { execSync } from "child_process";
import { existsSync, writeFileSync } from "fs";
import { join } from "path";

/**
 * 视频合成模块 — FFmpeg 操作
 */
export function mergeAudioVideo(
  videoPath: string,
  audioPath: string,
  outputPath: string,
): ModuleResult {
  log("COMPOSE", `Merging: ${videoPath} + ${audioPath}`);

  if (!existsSync(videoPath)) return fail("Video not found: " + videoPath);
  if (!existsSync(audioPath)) return fail("Audio not found: " + audioPath);

  ensureDir(join(outputPath, ".."));

  try {
    const scaleFilter =
      `scale=${cfg.video.width}:${cfg.video.height}:force_original_aspect_ratio=decrease,` +
      `pad=${cfg.video.width}:${cfg.video.height}:(ow-iw)/2:(oh-ih)/2`;

    execSync(
      `ffmpeg -y -i "${videoPath}" -i "${audioPath}" ` +
        `-map 0:v -map 1:a ` +
        `-c:v libx264 -preset fast -pix_fmt yuv420p ` +
        `-c:a aac -b:a 128k -shortest ` +
        `-vf "${scaleFilter}" ` +
        `"${outputPath}" 2>/dev/null`,
      { timeout: 30000 },
    );

    const actualDur = getDuration(outputPath);
    return { success: true, message: `Merged (${actualDur.toFixed(1)}s)`, path: outputPath };
  } catch (e: any) {
    return fail("Merge failed: " + e.message);
  }
}

function getDuration(filePath: string): number {
  try {
    const out = execSync(
      `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`,
      { timeout: 5000, encoding: "utf-8" },
    );
    return parseFloat(out.trim()) || 5;
  } catch {
    return 5;
  }
}

export function burnSubtitles(
  videoPath: string,
  subtitlePath: string,
  outputPath: string,
): ModuleResult {
  log("COMPOSE", `Burning subtitles: ${subtitlePath}`);

  if (!existsSync(videoPath)) return fail("Video not found: " + videoPath);
  if (!existsSync(subtitlePath)) return fail("Subtitle not found: " + subtitlePath);

  ensureDir(join(outputPath, ".."));

  try {
    execSync(
      `ffmpeg -y -i "${videoPath}" ` +
        `-vf "ass='${subtitlePath}'" ` +
        `-c:v libx264 -preset fast -pix_fmt yuv420p ` +
        `-c:a copy ` +
        `"${outputPath}" 2>/dev/null`,
      { timeout: 30000 },
    );

    return { success: true, message: "Subtitles burned", path: outputPath };
  } catch (e: any) {
    return fail("Subtitle burn failed: " + e.message);
  }
}

export function concatScenes(
  sceneFiles: SceneFile[],
  outputPath: string,
): ModuleResult {
  log("COMPOSE", `Concatenating ${sceneFiles.length} scenes`);

  ensureDir(join(outputPath, ".."));

  // 创建文件列表 — 用绝对路径避免 FFmpeg concat 路径解析问题
  const concatFile = join(join(outputPath, ".."), "concat_list.txt");
  const lines = sceneFiles
    .filter((s) => existsSync(s.finalPath))
    .map((s) => {
      const p = s.finalPath.startsWith("/") ? s.finalPath : join(process.cwd(), s.finalPath);
      return `file '${p}'`;
    })
    .join("\n");
  writeFileSync(concatFile, lines, "utf-8");

  try {
    execSync(
      `ffmpeg -y -f concat -safe 0 -i "${concatFile}" ` +
        `-c:v libx264 -preset fast -pix_fmt yuv420p ` +
        `-c:a aac -b:a 128k ` +
        `"${outputPath}" 2>/dev/null`,
      { timeout: 60000 },
    );

    return { success: true, message: "Scenes concatenated", path: outputPath };
  } catch (e: any) {
    return fail("Concat failed: " + e.message);
  }
}

export function addBgm(
  videoPath: string,
  bgmPath: string,
  outputPath: string,
  volume = 0.12,
): ModuleResult {
  log("COMPOSE", `Adding BGM: ${bgmPath}`);

  if (!existsSync(videoPath)) return fail("Video not found: " + videoPath);
  if (!existsSync(bgmPath)) {
    log("COMPOSE", "BGM not found, skipping");
    return { success: true, message: "BGM skipped (not found)", path: videoPath };
  }

  ensureDir(join(outputPath, ".."));

  try {
    // 混合 BGM: 主音频保持原始音量，BGM 降低到 12%
    execSync(
      `ffmpeg -y -i "${videoPath}" -i "${bgmPath}" ` +
        `-filter_complex "[1:a]volume=${volume}[bgm];[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2" ` +
        `-c:v copy ` +
        `"${outputPath}" 2>/dev/null`,
      { timeout: 30000 },
    );

    return { success: true, message: "BGM added", path: outputPath };
  } catch (e: any) {
    return fail("BGM add failed: " + e.message);
  }
}

function fail(msg: string): ModuleResult {
  err("COMPOSE", msg);
  return { success: false, message: msg };
}
