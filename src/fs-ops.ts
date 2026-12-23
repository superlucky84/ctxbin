import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fail } from "./errors";
import { safeChmod } from "./chmod";

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** Replace a file through a sibling temp file. `mode` keeps the permissions of the file being replaced. */
export async function atomicWriteUtf8(filePath: string, content: string, mode?: number): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, content, { encoding: "utf8", mode });
    if (mode !== undefined) await safeChmod(tmp, mode);
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function copyDirContents(src: string, dest: string): Promise<void> {
  await ensureDir(dest);
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDirContents(srcPath, destPath);
      const stat = await fs.stat(srcPath);
      await safeChmod(destPath, stat.mode & 0o777);
      continue;
    }
    if (entry.isFile()) {
      await ensureDir(path.dirname(destPath));
      await fs.copyFile(srcPath, destPath);
      const stat = await fs.stat(srcPath);
      await safeChmod(destPath, stat.mode & 0o777);
      continue;
    }
    return fail("IO", `unsupported file type during copy: ${srcPath}`);
  }
}
