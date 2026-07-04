import { mkdirSync, existsSync, writeFileSync } from "fs";
import { join } from "path";

export function ensureDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

export function log(step: string, msg: string): void {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] [${step}] ${msg}`);
}

export function err(step: string, msg: string): void {
  const ts = new Date().toISOString().slice(11, 19);
  console.error(`[${ts}] ERROR [${step}] ${msg}`);
}

export async function retry<T>(
  fn: () => Promise<T>,
  label: string,
  maxAttempts = 3,
  delayMs = 2000,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (e: any) {
      err(label, `Attempt ${attempt}/${maxAttempts} failed: ${e.message}`);
      if (attempt === maxAttempts) {
        throw new Error(`${label} failed after ${maxAttempts} attempts: ${e.message}`);
      }
      await sleep(delayMs * attempt);
    }
  }
  throw new Error("unreachable");
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function saveJson(dir: string, name: string, data: unknown): void {
  ensureDir(dir);
  writeFileSync(join(dir, name), JSON.stringify(data, null, 2), "utf-8");
}
