import { runPipeline } from "./pipeline.js";
import { err } from "./utils.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.log("Usage: npm run start \"<Chinese story seed>\"");
    console.log("Example: npm run start \"乌龟在草地上遇到兔子\"");
    process.exit(1);
  }

  const theme = args.join(" ").trim();

  if (theme.length > 50) {
    err("INPUT", "Story seed must be under 50 characters");
    process.exit(1);
  }

  console.log();
  console.log("🎬 AI儿童英语动画绘本短剧生成系统 v0.1");
  console.log(`📖 Theme: "${theme}"`);
  console.log();

  const startTime = Date.now();

  try {
    const finalPath = await runPipeline(theme);
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log();
    console.log(`✅ Done in ${elapsed}s → ${finalPath}`);
  } catch (e: any) {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log();
    err("FATAL", `Pipeline failed after ${elapsed}s: ${e.message}`);
    process.exit(1);
  }
}

main();
