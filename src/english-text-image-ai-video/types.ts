/** 核心数据模型 — 全系统统一 */

export interface Character {
  name: string;
  type: string;
  visual_lock: string;
}

export interface Scene {
  id: number;
  story_cn: string;
  narration_en: string;
  image_prompt: string;
  video_prompt: string;
  image_path?: string;
  video_path?: string;
  audio_path?: string;
}

export interface Task {
  theme: string;
  title: string;
  characters: Character[];
  scenes: Scene[];
}

export interface StoryOutput {
  title: string;
  characters: Character[];
  scenes: SceneInput[];
}

export interface SceneInput {
  id: number;
  story_cn: string;
  narration_en: string;
  image_prompt: string;
  video_prompt: string;
}

/** 流水线模块结果 */
export interface ModuleResult {
  success: boolean;
  message: string;
  path?: string;
}

/** 流水线上下文 — 各模块间传递 */
export interface PipelineContext {
  theme: string;
  task: Task;
  outputDir: string;
  sceneFiles: SceneFile[];
}

export interface SceneFile {
  id: number;
  imagePath: string;
  videoPath: string;
  audioPath: string;
  finalPath: string;
  duration: number;
}
