import { spawn } from "node:child_process";
import process from "node:process";

export function openBrowser(url: string): boolean {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) {
    return false;
  }

  let command: string;
  let args: string[];
  if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else if (process.platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", url];
  } else {
    command = "xdg-open";
    args = [url];
  }

  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
