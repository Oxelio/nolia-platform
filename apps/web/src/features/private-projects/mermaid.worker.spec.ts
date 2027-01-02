import { afterAll, beforeAll, expect, it, vi } from "vitest";

interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
}
const scope = globalThis as unknown as WorkerScope;
const post = vi.fn<(result: string | null) => void>();
beforeAll(async () => {
  vi.stubGlobal("onmessage", null);
  vi.stubGlobal("postMessage", post);
  await import("./mermaid.worker");
});
afterAll(() => vi.unstubAllGlobals());

async function render(input: unknown) {
  post.mockClear();
  expect(scope.onmessage).toBeTypeOf("function");
  scope.onmessage?.(new MessageEvent("message", { data: input }));
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  return post.mock.calls[0]?.[0];
}

it("renders an allowed diagram through the installed, local Mermaid implementation", async () => {
  const result = await render("flowchart LR\nOverview --> Details");
  expect(result).toContain("<svg");
  expect(result).toContain("Overview");
  expect(result).toContain("Details");
});
it.each([
  ["a diagram not supported in the private viewer", "mindmap\n root((Plan))"],
  ["input beyond the parser budget", "flowchart LR\n" + "A".repeat(8192)],
  ["an invalid worker message", null],
  ["malformed syntax in an allowed diagram", "flowchart LR\n [ "],
])("returns the source-only signal for %s", async (_reason, input) => {
  expect(await render(input)).toBeNull();
});
