import { writeFileSync, appendFileSync } from "fs";
import { ensureDir } from "./utils.js";
import { dirname } from "path";

class PipelineLogger {
  private startTime = 0;
  private filePath = "";

  init(theme: string, logDir: string) {
    this.startTime = Date.now();
    this.filePath = `${logDir}/pipeline.log`;
    ensureDir(dirname(this.filePath));
    // 写入文件头
    writeFileSync(this.filePath, `# Pipeline Log — ${new Date().toISOString()}\n# Theme: ${theme}\n\n`, "utf-8");
  }

  /** 实时追加日志 — 同时写入文件和显示在命令行 */
  log(step: string, type: string, data: Record<string, any>) {
    const ts = new Date().toISOString().slice(11, 23);
    const line = `[${ts}] [${step}] [${type}] ${JSON.stringify(data)}`;
    // 写入文件（实时可见）
    try { appendFileSync(this.filePath, line + "\n", "utf-8"); } catch {}
    // 打印到命令行
    console.log(`  ${line}`);
  }

  /** 写最终汇总 */
  finalize() {
    const elapsed = ((Date.now() - this.startTime) / 1000).toFixed(1);
    const summary = `\n# Total: ${elapsed}s\n`;
    try { appendFileSync(this.filePath, summary, "utf-8"); } catch {}
  }

  get elapsed() {
    return ((Date.now() - this.startTime) / 1000).toFixed(1);
  }
}

export const plog = new PipelineLogger();
