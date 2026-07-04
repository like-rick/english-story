import { cfg } from "./config.js";
import { ModuleResult } from "./types.js";
import { log, err, ensureDir } from "./utils.js";
import { execSync } from "child_process";
import { existsSync, writeFileSync } from "fs";
import { join } from "path";

/**
 * TTS 模块 — 多策略语音合成 + 全局统一语速
 *   1. edge-tts CLI (微软在线 TTS，儿童音色)
 *   2. macOS `say` 命令 (本地 fallback)
 *   3. FFmpeg 静音 fallback
 */

/** 单场景 TTS 条目 */
export interface TtsEntry {
  text: string;
  outputPath: string;
}

/**
 * 批量生成语音 — 所有场景统一语速，保证全片一致
 *   1. 先用默认语速生成所有场景
 *   2. 计算全局语速 = 总目标时长 / 总实际时长
 *   3. 如需调整，用统一语速重新生成
 */
export async function generateSpeechBatch(
  entries: TtsEntry[],
  targetDurationPerScene: number,
): Promise<Map<string, number>> {
  const durationMap = new Map<string, number>();
  const totalTarget = entries.length * targetDurationPerScene;

  log("TTS", `Batch: ${entries.length} scenes, target=${targetDurationPerScene}s each, total=${totalTarget.toFixed(1)}s`);

  // Pass 1: 默认语速生成
  for (const e of entries) {
    ensureDir(join(e.outputPath, ".."));
    const ok = await generateWithRate(e.text, e.outputPath, cfg.tts.rate);
    if (!ok) throw new Error(`TTS failed for: ${e.text}`);
    const dur = getAudioDuration(e.outputPath);
    durationMap.set(e.text, dur);
    log("TTS", `  Pass 1: "${e.text.slice(0, 40)}..." → ${dur.toFixed(1)}s`);
  }

  // 计算全局语速
  const totalActual = [...durationMap.values()].reduce((s, d) => s + d, 0);
  const globalRate = calcGlobalRate(totalActual, totalTarget);

  if (globalRate === cfg.tts.rate) {
    log("TTS", `  No adjustment needed (total=${totalActual.toFixed(1)}s ≈ target=${totalTarget.toFixed(1)}s)`);
    return durationMap;
  }

  // Pass 2: 统一语速重新生成
  log("TTS", `  Adjusting: total ${totalActual.toFixed(1)}s → ${totalTarget.toFixed(1)}s, global rate=${globalRate}`);
  for (const e of entries) {
    const ok = await generateWithRate(e.text, e.outputPath, globalRate);
    if (!ok) throw new Error(`TTS retry failed for: ${e.text}`);
    const dur = getAudioDuration(e.outputPath);
    durationMap.set(e.text, dur);
    log("TTS", `  Pass 2: "${e.text.slice(0, 40)}..." → ${dur.toFixed(1)}s`);
  }

  // Pass 3: 单场景兜底 — 仍有超长的单独加速
  for (const e of entries) {
    let dur = durationMap.get(e.text) || 0;
    let rate = globalRate;
    for (let attempt = 0; attempt < 2 && dur > targetDurationPerScene + 0.5; attempt++) {
      const factor = dur / targetDurationPerScene;
      const pct = parseFloat(rate.replace("%", "")) || 0;
      rate = `+${Math.round(pct + (factor - 1) * 100)}%`;
      const ok = await generateWithRate(e.text, e.outputPath, rate);
      if (!ok) break;
      dur = getAudioDuration(e.outputPath);
      durationMap.set(e.text, dur);
      log("TTS", `  Pass 3: "${e.text.slice(0, 40)}..." rate=${rate} → ${dur.toFixed(1)}s`);
    }
  }

  // 写 .tts.txt 记录对应文字，下次跑可对比是否变化
  for (const e of entries) {
    try { writeFileSync(e.outputPath.replace(/\.mp3$/, ".tts.txt"), e.text, "utf-8"); } catch {}
  }

  return durationMap;
}

/**
 * 计算全局统一语速
 *   totalActual / totalTarget = 1.2  → 需要快 20% → "+20%"
 *   totalActual / totalTarget = 0.8  → 需要慢 20% → "-20%"
 */
function calcGlobalRate(totalActual: number, totalTarget: number): string {
  const diff = Math.abs(totalActual - totalTarget) / totalTarget;
  if (diff < 0.05) return cfg.tts.rate; // 5% 误差内不调整

  // 只加速不减速：音频太长 → 加快；音频太短 → 保持默认语速
  if (totalActual <= totalTarget) return cfg.tts.rate;
  const speedFactor = totalActual / totalTarget;
  const currentPercent = parseFloat(cfg.tts.rate.replace("%", "")) || 0;
  const newPercent = Math.round(currentPercent + (speedFactor - 1) * 100);
  const clamped = Math.min(50, newPercent); // 最快 +50%
  return `+${clamped}%`;
}

/** 按指定语速生成单条语音 — 用 spawnSync 绕过 shell，避免转义问题 */
async function generateWithRate(text: string, outputPath: string, rate: string): Promise<boolean> {
  try {
    const { spawnSync } = await import("child_process");
    const r = spawnSync("/opt/homebrew/bin/edge-tts", [
      "--voice", cfg.tts.voice,
      `--rate=${rate}`,
      "--text", text,
      "--write-media", outputPath,
    ], { timeout: 30000 });
    return r.status === 0 && existsSync(outputPath);
  } catch {
    return false;
  }
}

/**
 * 生成语音（单场景，无 target 时不调整语速）
 */
export async function generateSpeech(
  text: string,
  outputPath: string,
  targetDuration = 0,
): Promise<ModuleResult> {
  log("TTS", `"${text}"`);
  ensureDir(join(outputPath, ".."));

  // 默认语速先试一次
  let rate = cfg.tts.rate;
  let bestResult: ModuleResult | null = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await tryEdgeTts(text, outputPath, rate);
    if (!result.success) break; // edge-tts 失败，走 fallback

    const dur = getAudioDuration(outputPath);
    log("TTS", `Attempt ${attempt + 1}: rate=${rate} → ${dur.toFixed(1)}s`);

    if (targetDuration <= 0 || Math.abs(dur - targetDuration) < 0.5) {
      return result; // 在容差内，直接返回
    }

    bestResult = result;

    // 计算新语速：需要加速/减速的比例
    const speedFactor = dur / targetDuration;
    const currentPercent = parseFloat(rate.replace("%", "")) || 0;
    const newPercent = Math.round(currentPercent + (speedFactor - 1) * 100);
    rate = `${newPercent > 0 ? "+" : ""}${newPercent}%`;

    // 安全边界：不超 ±80%
    const clamped = Math.max(-80, Math.min(80, newPercent));
    if (clamped !== newPercent) break;
    rate = `${clamped > 0 ? "+" : ""}${clamped}%`;
  }

  if (bestResult) return bestResult;

  // edge-tts 彻底失败 → 策略 2: macOS say
  return fallbackMacOsSay(text, outputPath);
}

/** 调用 edge-tts — spawnSync 绕过 shell，文本原样传递 */
async function tryEdgeTts(text: string, outputPath: string, rate: string): Promise<ModuleResult> {
  try {
    const { spawnSync } = await import("child_process");
    const r = spawnSync("/opt/homebrew/bin/edge-tts", [
      "--voice", cfg.tts.voice,
      `--rate=${rate}`,
      "--text", text,
      "--write-media", outputPath,
    ], { timeout: 30000 });
    if (r.status === 0 && existsSync(outputPath)) {
      return { success: true, message: `TTS (${cfg.tts.voice}, ${rate})`, path: outputPath };
    }
    return { success: false, message: "edge-tts output not found" };
  } catch (e: any) {
    err("TTS", `edge-tts failed: ${e.message}`);
    return { success: false, message: e.message };
  }
}

/** macOS say fallback */
function fallbackMacOsSay(text: string, outputPath: string): ModuleResult {
  try {
    const aiffPath = outputPath.replace(/\.[^.]+$/, ".aiff");
    execSync(
      `say -v Samantha -r 150 -o "${aiffPath}" "${escapeForShell(text)}"`,
      { timeout: 15000, stdio: "pipe" },
    );
    execSync(
      `ffmpeg -y -i "${aiffPath}" -acodec libmp3lame -ab 128k "${outputPath}" 2>/dev/null`,
      { timeout: 10000, stdio: "pipe" },
    );
    if (existsSync(outputPath)) {
      return { success: true, message: "TTS (macOS say)", path: outputPath };
    }
  } catch (e: any) {
    err("TTS", `macOS say failed: ${e.message}`);
  }
  return silentFallback(outputPath);
}

function silentFallback(outputPath: string): ModuleResult {
  execSync(
    `ffmpeg -y -f lavfi -i "anullsrc=r=24000:cl=mono" -t 8 "${outputPath}" 2>/dev/null`,
    { timeout: 10000, stdio: "pipe" },
  );
  return { success: true, message: "Silent audio fallback", path: outputPath };
}

function escapeForShell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/`/g, "\\`")
    .replace(/\$/g, "\\$").replace(/!/g, "\\!");
}

export function getAudioDuration(audioPath: string): number {
  try {
    const out = execSync(
      `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${audioPath}"`,
      { timeout: 5000, encoding: "utf-8", stdio: "pipe" },
    );
    return parseFloat(out.trim()) || 8;
  } catch {
    return 8;
  }
}

/**
 * 字幕模块 — 生成 ASS 格式字幕
 */
export function generateSubtitles(
  scenes: { id: number; story_cn: string; narration_en: string }[],
  durations: number[],
  outputPath: string,
): ModuleResult {
  log("SUB", `Generating bilingual ASS subtitle with ${scenes.length} entries`);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${cfg.video.width}
PlayResY: ${cfg.video.height}
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${cfg.subtitle.font},${cfg.subtitle.fontSize},${cfg.subtitle.primaryColor},&H00000000,${cfg.subtitle.outlineColor},&H00000000,1,0,0,0,100,100,0,0,1,${cfg.subtitle.outline},1,2,40,40,50,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  let lines = header;
  let startSec = 0;

  for (let i = 0; i < scenes.length; i++) {
    const dur = durations[i] || 8;
    const endSec = startSec + dur;
    const start = secToAssTime(startSec);
    const end = secToAssTime(endSec);

    // 双语：英文在上，中文在下，自动换行后转义
    const rawEn = wrapEn(scenes[i].narration_en);
    const rawCn = wrapCn(scenes[i].story_cn);
    const en = escapeAss(rawEn);
    const cn = escapeAss(rawCn);
    const text = `${en}\\N${cn}`;

    lines += `Dialogue: 0,${start},${end},Default,,0,0,0,,${text}\n`;
    startSec = endSec;
  }

  writeFileSync(outputPath, lines, "utf-8");
  log("SUB", `Written: ${outputPath}`);
  return { success: true, message: "ASS bilingual subtitle generated", path: outputPath };
}

const NL = "\x00"; // 占位符，escape 后替换为 \N

/** 英文换行：按单词拆分，每行不超过 maxChars */
function wrapEn(text: string, maxChars = 28): string {
  const words = text.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    const trial = current ? `${current} ${w}` : w;
    if (trial.length > maxChars && current) {
      lines.push(current);
      current = w;
    } else {
      current = trial;
    }
  }
  if (current) lines.push(current);
  return lines.join(NL);
}

/** 中文换行：按字符拆分，每行不超过 maxChars */
function wrapCn(text: string, maxChars = 12): string {
  if (text.length <= maxChars) return text;
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += maxChars) {
    lines.push(text.slice(i, i + maxChars));
  }
  return lines.join(NL);
}

/** ASS 特殊字符转义 + 换行占位符还原 */
function escapeAss(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\x00/g, "\\N");
}

function secToAssTime(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${pad(h)}:${pad(m)}:${pad2(s)}`;
}

function pad(n: number): string { return String(n).padStart(2, "0"); }
function pad2(n: number): string {
  const sec = Math.floor(n);
  const cs = Math.round((n - sec) * 100);
  return `${String(sec).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}
