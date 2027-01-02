import mermaid from "mermaid";

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<string>) => void) | null;
  postMessage: (result: string | null) => void;
};
mermaid.initialize({
  startOnLoad: false,
  securityLevel: "stricter",
  deterministic: true,
  linkSchemes: [],
  limits: {
    maxSourceLength: 8192,
    maxEdges: 150,
    maxNodes: 100,
    maxDepth: 20,
    maxOutputLength: 250000,
    maxLayoutWork: 1000000,
  },
});
scope.onmessage = (event) => {
  void (async () => {
    try {
      const source = event.data;
      if (
        typeof source !== "string" ||
        source.length > 8192 ||
        !/^\s*(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram)\b/u.test(
          source,
        ) ||
        /%%\{|^\s*---|\b(?:click|href|callback)\b|https?:|data:|<\/?(?:img|script|iframe)|@import|\burl\s*\(/imu.test(
          source,
        )
      ) {
        scope.postMessage(null);
        return;
      }
      const result = await mermaid.render("project-diagram", source);
      if (result.svg.length > 250000) {
        scope.postMessage(null);
        return;
      }
      scope.postMessage(result.svg);
    } catch {
      scope.postMessage(null);
    }
  })();
};
