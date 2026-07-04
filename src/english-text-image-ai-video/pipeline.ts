import { join } from "path";
import { cfg } from "./config.js";
import { Task, PipelineContext, SceneFile } from "./types.js";
import { log, err, retry, ensureDir, saveJson } from "./utils.js";
import { generateStory } from "./story-engine.js";
import { generateImage } from "./image-gen.js";
import { generateVideo } from "./video-gen.js";
import { generateSpeechBatch, getAudioDuration, generateSubtitles } from "./tts.js";
import { mergeAudioVideo, burnSubtitles, concatScenes } from "./composer.js";
import { plog } from "./logger.js";
import { existsSync, readFileSync } from "fs";

/**
 * 流水线编排器 — 单任务完整流程
 *
 *  中文种子 → Story Engine → 6 Scene → Image Gen → Video Gen
 *  → TTS → 字幕 → 合成 → final.mp4
 */
export async function runPipeline(theme: string): Promise<string> {
  log("PIPELINE", `Starting: "${theme}"`);

  const safeTheme = theme.replace(/[\\/:*?"<>|]/g, "").slice(0, 40);
  const taskDir = join(cfg.output.root, safeTheme);
  ensureDir(taskDir);

  // ── Step 1: Story Engine（script.json 存在则跳过）──
  const scriptPath = join(taskDir, "script.json");
  let task: Task;

  if (existsSync(scriptPath)) {
    log("PIPELINE", "  Story: skip (script.json exists)");
    const loaded = JSON.parse(readFileSync(scriptPath, "utf-8")) as Task;
    task = loaded;
  } else {
    const story = await retry(
      () => generateStory(theme),
      "Story Engine",
    );
    task = {
      theme,
      title: story.title,
      characters: story.characters,
      scenes: story.scenes.map((s) => ({
        id: s.id,
        story_cn: s.story_cn,
        narration_en: s.narration_en,
        image_prompt: s.image_prompt,
        video_prompt: s.video_prompt,
      })),
    };
    saveJson(taskDir, "script.json", task);
    saveJson(taskDir, "characters.json", { title: task.title, characters: task.characters });
  }

  plog.init(theme, taskDir);
  plog.log("INPUT", "input", { theme });
  plog.log("STORY", "output", {
    title: task.title,
    characters: task.characters.map((c) => ({ name: c.name, type: c.type, visual_lock: c.visual_lock })),
    sceneCount: task.scenes.length,
  });
  log("PIPELINE", `Task: "${task.title}" — ${task.scenes.length} scenes, ${task.characters.length} characters`);
  plog.log("TASK", "info", {
    title: task.title,
    scenes: task.scenes.length,
    characters: task.characters.length,
  });

  // ── Step 2: 生成所有图片 ──
  const sceneFiles: SceneFile[] = [];
  let prevImagePath: string | undefined;

  for (const scene of task.scenes) {
    log("PIPELINE", `── Image ${scene.id}/${task.scenes.length} ──`);
    const base = join(taskDir, `scene_${scene.id}`);
    const imgPath = base + ".png";

    if (existsSync(imgPath)) {
      log("PIPELINE", `  Skip (exists) → ${imgPath}`);
    } else {
      const imgResult = await retry(
        () => generateImage(scene.image_prompt, imgPath, prevImagePath),
        `Image Gen scene_${scene.id}`,
      );
      if (!imgResult.success) throw new Error(`Scene ${scene.id} image failed: ${imgResult.message}`);
    }
    prevImagePath = imgPath;
    scene.image_path = imgPath;

    sceneFiles.push({
      id: scene.id,
      imagePath: imgPath,
      videoPath: base + ".mp4",
      audioPath: base + ".mp3",
      finalPath: base + "_final.mp4",
      duration: 0,
    });
  }

  // ── Step 3: 批量 TTS — 先生成语音，拿到时长 ──
  log("PIPELINE", "── Batch TTS (before video) ──");
  const allTts = task.scenes.map((s) => ({
    text: s.narration_en,
    outputPath: join(taskDir, `scene_${s.id}.mp3`),
  }));
  // 已有 mp3 但文字变了 → 也需要重新生成
  const newTts = allTts.filter((e) => {
    if (!existsSync(e.outputPath)) return true;
    const txtPath = e.outputPath.replace(/\.mp3$/, ".tts.txt");
    if (!existsSync(txtPath)) return true;
    try { return readFileSync(txtPath, "utf-8").trim() !== e.text.trim(); } catch { return true; }
  });
  let durationMap = new Map<string, number>();
  if (newTts.length > 0) {
    durationMap = await retry(
      () => generateSpeechBatch(newTts, cfg.wanxiang.duration),
      "Batch TTS",
    );
  }
  for (const e of allTts) {
    if (!durationMap.has(e.text)) durationMap.set(e.text, getAudioDuration(e.outputPath));
  }

  // 更新各场景时长（视频生成用）
  for (const sf of sceneFiles) {
    const s = task.scenes.find((x) => x.id === sf.id)!;
    sf.duration = durationMap.get(s.narration_en) || 5;
    log("PIPELINE", `  Scene ${sf.id} TTS: ${sf.duration.toFixed(1)}s — "${s.narration_en}"`);
  }

  // ── Step 4: 逐场景生成视频（用 TTS 时长）──
  for (const scene of task.scenes) {
    const sf = sceneFiles.find((f) => f.id === scene.id)!;
    const base = join(taskDir, `scene_${scene.id}`);
    const vidPath = base + ".mp4";

    if (existsSync(vidPath)) {
      log("PIPELINE", `  Video S${scene.id}: skip (exists)`);
      scene.video_path = vidPath;
    } else {
      log("PIPELINE", `── Video ${scene.id}/${task.scenes.length} (target ${sf.duration.toFixed(1)}s) ──`);
      const vidResult = await retry(
        () => generateVideo(scene.image_path!, scene.video_prompt, vidPath, sf.duration),
        `Video Gen scene_${scene.id}`,
      );
      if (!vidResult.success) throw new Error(`Scene ${scene.id} video failed: ${vidResult.message}`);
      scene.video_path = vidResult.path;
    }
  }
  plog.log("TTS_BATCH", "output", {
    scenes: sceneFiles.map((sf) => {
      const s = task.scenes.find((x) => x.id === sf.id)!;
      return { id: sf.id, text: s.narration_en, duration: sf.duration };
    }),
    totalDuration: sceneFiles.reduce((sum, sf) => sum + sf.duration, 0),
    targetPerScene: cfg.wanxiang.duration,
  });

  // ── Step 4: 逐场景音视频合成 ──
  for (const sf of sceneFiles) {
    const mergedPath = join(taskDir, `scene_${sf.id}_merged.mp4`);
    if (existsSync(mergedPath)) {
      log("PIPELINE", `  Merge S${sf.id}: skip (exists)`);
      sf.finalPath = mergedPath;
      sf.duration = getAudioDuration(mergedPath);
    } else {
      const mr = mergeAudioVideo(sf.videoPath, sf.audioPath, mergedPath);
      if (!mr.success) throw new Error(`Scene ${sf.id} merge failed: ${mr.message}`);
      sf.finalPath = mergedPath;
      sf.duration = getAudioDuration(mergedPath);
    }
  }

  // ── Step 5: 多场景拼接 ──
  const concatPath = join(taskDir, "merged_all.mp4");
  if (!existsSync(concatPath)) {
    const cr = concatScenes(sceneFiles, concatPath);
    if (!cr.success) throw new Error(`Concat failed: ${cr.message}`);
  } else {
    log("PIPELINE", "  Concat: skip (exists)");
  }
  plog.log("CONCAT", "info", {
    sceneCount: sceneFiles.length,
    totalDuration: sceneFiles.reduce((s, f) => s + f.duration, 0),
    output: concatPath,
  });

  // ── Step 6: 生成字幕 + 嵌入字幕 ──
  const subtitlePath = join(taskDir, "subtitle.ass");
  generateSubtitles(
    task.scenes.map((s) => ({ id: s.id, story_cn: s.story_cn, narration_en: s.narration_en })),
    sceneFiles.map((s) => s.duration),
    subtitlePath,
  );
  const subbedPath = join(taskDir, "subbed.mp4");
  if (!existsSync(subbedPath)) {
    const sr = burnSubtitles(concatPath, subtitlePath, subbedPath);
    if (!sr.success) throw new Error(`Subtitle burn failed: ${sr.message}`);
  } else {
    log("PIPELINE", "  Subtitle burn: skip (exists)");
  }
  plog.log("SUBTITLE", "info", {
    scenes: task.scenes.length,
    bilingual: true,
    font: cfg.subtitle.font,
  });

  // ── Step 7: 输出 final.mp4 ──
  const { renameSync } = await import("fs");
  const finalPath = join(taskDir, "final.mp4");
  renameSync(subbedPath, finalPath);

  // ── Summary ──
  const totalDuration = sceneFiles.reduce((s, f) => s + f.duration, 0);
  log("PIPELINE", `✓ Done: ${finalPath}`);
  log("PIPELINE", `  Duration: ~${totalDuration.toFixed(0)}s | Scenes: ${sceneFiles.length} | Title: "${task.title}"`);

  plog.log("OUTPUT", "output", {
    finalPath,
    totalDuration: `${totalDuration.toFixed(0)}s`,
    scenes: sceneFiles.length,
    title: task.title,
  });
  plog.log("METRIC", "metric", {
    elapsed: `${plog.elapsed}s`,
    sceneDurations: sceneFiles.map((sf) => sf.duration),
  });
  plog.finalize();

  return finalPath;
}
