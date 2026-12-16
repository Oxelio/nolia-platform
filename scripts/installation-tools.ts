import { existsSync, lstatSync } from "node:fs";
import { win32 } from "node:path";

const windowsTools = {
  git: ["C:/Program Files/Git/cmd/git.exe", "C:/Program Files/Git/bin/git.exe"],
  docker: ["C:/Program Files/Docker/Docker/resources/bin/docker.exe"],
  powershell: [
    "C:/Program Files/PowerShell/7/pwsh.exe",
    "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
  ],
};

type Tool = keyof typeof windowsTools;
type Overrides = Partial<Record<Tool, string>>;
let overrides: Overrides = {};

// Only an explicit operator argument may designate a non-standard executable.
// Check the entire local path before allowing it to handle protected inputs.
export function windowsToolPath(
  tool: Tool,
  path: string,
  inspect: (path: string) => "directory" | "file" | undefined = (entry) => {
    const info = lstatSync(entry);
    if (info.isDirectory()) {
      return "directory";
    }
    return info.isFile() ? "file" : undefined;
  },
): string {
  const local = path.replaceAll("/", "\\");
  const parts = local.slice(3).split("\\");
  const filename = parts.at(-1)?.toLowerCase();
  const valid =
    /^[a-z]:\\/iu.test(local) &&
    parts.every(
      (part) =>
        part.length &&
        !/[\p{Cc}<>:"|?*]|(?:[. ]$)/u.test(part) &&
        !/^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:\.|$)/iu.test(part),
    ) &&
    windowsTools[tool].some(
      (candidate) => win32.basename(candidate) === filename,
    );
  if (!valid) {
    throw new Error("INVALID_WINDOWS_TOOL_PATH");
  }
  let cursor = local.slice(0, 3);
  for (const [i, part] of parts.entries()) {
    cursor = win32.join(cursor, part);
    if (inspect(cursor) !== (i === parts.length - 1 ? "file" : "directory")) {
      throw new Error("INVALID_WINDOWS_TOOL_PATH");
    }
  }
  return cursor;
}

export function configureInstallationTools(options: {
  "git-exe"?: string | undefined;
  "docker-exe"?: string | undefined;
  "powershell-exe"?: string | undefined;
}): void {
  const selected: Overrides = {};
  for (const tool of ["git", "docker", "powershell"] as const) {
    const path = options[(tool + "-exe") as keyof typeof options];
    if (path !== undefined) {
      if (process.platform !== "win32") {
        throw new Error("WINDOWS_TOOL_PATHS_ONLY");
      }
      selected[tool] = windowsToolPath(tool, path);
    }
  }
  overrides = selected;
}

// Never search the caller's working directory or inherited PATH.
export function installationTool(tool: keyof typeof windowsTools): string {
  if (overrides[tool]) {
    return overrides[tool];
  }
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
