import { existsSync } from "node:fs";

const windowsTools = {
  git: ["C:/Program Files/Git/cmd/git.exe", "C:/Program Files/Git/bin/git.exe"],
  docker: ["C:/Program Files/Docker/Docker/resources/bin/docker.exe"],
  powershell: [
    "C:/Program Files/PowerShell/7/pwsh.exe",
    "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
  ],
};

// Never search the caller's working directory or inherited PATH.
export function installationTool(tool: keyof typeof windowsTools): string {
  const paths =
    process.platform === "win32"
      ? windowsTools[tool]
      : ["/usr/bin/" + tool, "/usr/local/bin/" + tool, "/bin/" + tool];
  const path = paths.find((candidate) => existsSync(candidate));
  if (!path) {
    throw new Error("INSTALLATION_TOOL_NOT_FOUND_" + tool.toUpperCase());
  }
  return path;
}
