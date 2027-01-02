import { ProjectError } from "./index.js";

export const readerLimits = {
  page: 50,
  pages: 100,
  path: 1024,
  depth: 12,
  text: 256 * 1024,
  image: 1024 * 1024,
  pixels: 4_000_000,
  request: 4096,
  response: 2 * 1024 * 1024,
  deadline: 6500,
} as const;
export type ReadQuery =
  | { kind: "open" }
  | {
      kind: "tree" | "history";
      repository: string;
      commit: string;
      path: string;
      page: number;
    }
  | {
      kind: "file" | "resolve";
      repository: string;
      commit: string;
      path: string;
    };
export interface ContextReference {
  project: string;
  repository: string;
  commit: string;
  path: string;
}
export interface TreeItem {
  name: string;
  kind: "directory" | "file" | "unsupported";
}
export interface HistoryItem {
  commit: string;
  message: string;
}
export type RepositoryRead =
  | { kind: "open"; reference: ContextReference }
  | {
      kind: "tree";
      reference: ContextReference;
      entries: TreeItem[];
      next: number | null;
    }
  | {
      kind: "history";
      reference: ContextReference;
      commits: HistoryItem[];
      next: number | null;
    }
  | { kind: "text"; reference: ContextReference; text: string }
  | {
      kind: "image";
      reference: ContextReference;
      mime: "image/png" | "image/jpeg" | "image/gif";
      base64: string;
    }
  | {
      kind: "missing" | "unsupported" | "oversized" | "incomplete";
      reference: ContextReference;
    };

export function gitSha(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value)
  ) {
    throw new ProjectError("invalid");
  }
  return value;
}
export function repositoryPath(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > readerLimits.path ||
    /[\\\p{Cc}]/u.test(value) ||
    (value !== "" &&
      (value.split("/").length > readerLimits.depth ||
        value
          .split("/")
          .some((part) => !part || part === "." || part === "..")))
  ) {
    throw new ProjectError("invalid");
  }
  return value;
}
export function parseRead(value: unknown): ReadQuery {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProjectError("invalid");
  }
  const x = value as Record<string, unknown>,
    kind = x.kind;
  if (kind === "open" && Object.keys(x).length === 1) {
    return { kind };
  }
  if (
    kind !== "tree" &&
    kind !== "history" &&
    kind !== "file" &&
    kind !== "resolve"
  ) {
    throw new ProjectError("invalid");
  }
  if (
    Object.keys(x).length !== (kind === "file" || kind === "resolve" ? 4 : 5) ||
    typeof x.repository !== "string" ||
    !/^[1-9]\d{0,18}$/u.test(x.repository)
  ) {
    throw new ProjectError("invalid");
  }
  const commit = gitSha(x.commit),
    path = repositoryPath(x.path),
    repository = x.repository;
  if (kind === "file" || kind === "resolve") {
    if (kind === "file" && !path) {
      throw new ProjectError("invalid");
    }
    return { kind, commit, path, repository };
  }
  if (
    typeof x.page !== "number" ||
    !Number.isInteger(x.page) ||
    x.page < 1 ||
    x.page > readerLimits.pages ||
    (kind === "history" && path !== "")
  ) {
    throw new ProjectError("invalid");
  }
  return { kind, commit, path, repository, page: x.page };
}

/** Relative links can be navigated only inside the selected revision. No URL or network resolution. */
export function relativeProjectPath(
  current: string,
  href: string,
): string | null {
  if (!href || /^[a-z][a-z\d+.-]*:|^\/|^\\|[?]/iu.test(href)) {
    return null;
  }
  try {
    const raw = href.split("#")[0] ?? "";
    if (!raw) {
      return current;
    }
    const target = decodeURIComponent(raw);
    if (/^[a-z][a-z\d+.-]*:|^\/|^\\|[?]/iu.test(target)) {
      return null;
    }
    const result = current.split("/").slice(0, -1);
    for (const part of target.split("/")) {
      if (!part || part === ".") {
        continue;
      }
      if (part === "..") {
        if (!result.length) {
          return null;
        }
        result.pop();
      } else {
        result.push(part);
      }
    }
    return repositoryPath(result.join("/"));
  } catch {
    return null;
  }
}
