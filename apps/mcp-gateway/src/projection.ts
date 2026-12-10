export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type Project = (value: unknown) => unknown;

function project(value: unknown, fields: Record<string, Project>) {
  if (!isObject(value)) {
    return null;
  }
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([name]) => Object.hasOwn(value, name))
      .map(([name, select]) => [name, select(value[name])]),
  );
}

const text = (value: unknown) => (typeof value === "string" ? value : null);
const boolean = (value: unknown) => (typeof value === "boolean" ? value : null);
const textArray = (value: unknown) =>
  Array.isArray(value) ? value.map(text) : null;
const shapeOnly = (value: unknown) => (isObject(value) ? {} : null);
const ui = "io.modelcontextprotocol/ui";
const prefix = "io.modelcontextprotocol/";

export function clientInfo(value: unknown) {
  return project(value, {
    name: text,
    version: text,
    title: text,
    description: text,
    websiteUrl: text,
    icons: (value) =>
      Array.isArray(value)
        ? value.map((icon) =>
            project(icon, {
              src: text,
              mimeType: text,
              sizes: textArray,
              theme: text,
            }),
          )
        : null,
  });
}

function extensions(value: unknown) {
  if (
    !isObject(value) ||
    Object.entries(value).some(
      ([name, entry]) => name !== ui && !isObject(entry),
    )
  ) {
    return null;
  }
  return project(value, {
    [ui]: (entry) => project(entry, { mimeTypes: textArray }),
  });
}

function legacyTasks(value: unknown) {
  return project(value, {
    list: shapeOnly,
    cancel: shapeOnly,
    requests: (value) =>
      project(value, {
        sampling: (value) => project(value, { createMessage: shapeOnly }),
        elicitation: (value) => project(value, { create: shapeOnly }),
      }),
  });
}

export function capabilities(value: unknown, legacy = false) {
  const result = project(value, {
    roots: (value) => project(value, { listChanged: boolean }),
    sampling: (value) =>
      project(value, { context: shapeOnly, tools: shapeOnly }),
    elicitation: (value) =>
      project(value, {
        form: (value) => project(value, { applyDefaults: boolean }),
        url: shapeOnly,
      }),
    extensions,
    ...(legacy && { tasks: legacyTasks }),
  });
  if (result && isObject(value) && Object.hasOwn(value, "experimental")) {
    const experimental = value["experimental"];
    if (
      !isObject(experimental) ||
      Object.values(experimental).some((entry) => !isObject(entry))
    ) {
      result["experimental"] = null;
    }
  }
  return result;
}

export function metadata(value: unknown) {
  return project(value, {
    [`${prefix}protocolVersion`]: text,
    [`${prefix}clientInfo`]: clientInfo,
    [`${prefix}clientCapabilities`]: capabilities,
    [`${prefix}logLevel`]: text,
    progressToken: (value) =>
      typeof value === "number" && Number.isFinite(value) ? value : text(value),
  });
}
