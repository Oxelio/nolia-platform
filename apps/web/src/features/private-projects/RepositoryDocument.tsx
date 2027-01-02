import {
  type ContextReference,
  type ReadQuery,
  relativeProjectPath,
  type RepositoryRead,
} from "@nolia/project-workspaces";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";

import { DocumentAssetQueue } from "./asset-queue";

export type Read = (
  query: ReadQuery,
  signal: AbortSignal,
) => Promise<RepositoryRead>;
function Source({ source }: { source: string }) {
  return <pre className="whitespace-pre-wrap break-words">{source}</pre>;
}
function Mermaid({ source }: { source: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    // Terminating a separate Worker truly bounds parser/layout work; no DOM insertion of SVG.
    if (source.length > 8192 || typeof Worker === "undefined") {
      return;
    }
    const worker = new Worker(new URL("./mermaid.worker.ts", import.meta.url), {
      type: "module",
    });
    let generated = "",
      active = true;
    const stop = () => worker.terminate();
    const timer = setTimeout(stop, 3000);
    worker.onmessage = (event: MessageEvent<unknown>) => {
      stop();
      clearTimeout(timer);
      if (
        !active ||
        typeof event.data !== "string" ||
        event.data.length > 250000
      ) {
        return;
      }
      generated = URL.createObjectURL(
        new Blob([event.data], { type: "image/svg+xml" }),
      );
      setUrl(generated);
    };
    worker.onerror = () => {
      stop();
      clearTimeout(timer);
    };
    worker.postMessage(source);
    return () => {
      active = false;
      stop();
      clearTimeout(timer);
      if (generated) {
        URL.revokeObjectURL(generated);
      }
    };
  }, [source]);
  return url ? (
    <img src={url} alt="Mermaid diagram" />
  ) : (
    <Source source={source} />
  );
}
export function Raster({
  value,
  alt = "",
}: {
  value: Extract<RepositoryRead, { kind: "image" }>;
  alt?: string;
}) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const node = image.current;
    if (!node) {
      return;
    }
    const bytes = Uint8Array.from(atob(value.base64), (c) => c.charCodeAt(0));
    const local = URL.createObjectURL(new Blob([bytes], { type: value.mime }));
    node.src = local;
    return () => {
      node.removeAttribute("src");
      URL.revokeObjectURL(local);
    };
  }, [value]);
  return <img ref={image} alt={alt} />;
}
function LocalImage({
  reference,
  path,
  alt,
  read,
}: {
  reference: ContextReference;
  path: string;
  alt: string;
  read: Read;
}) {
  const [value, setValue] = useState<Extract<
    RepositoryRead,
    { kind: "image" }
  > | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    void read(
      {
        kind: "file",
        repository: reference.repository,
        commit: reference.commit,
        path,
      },
      abort.signal,
    ).then(
      (result) => {
        if (!abort.signal.aborted && result.kind === "image") {
          setValue(result);
        }
      },
      () => undefined,
    );
    return () => abort.abort();
  }, [read, reference, path]);
  return value ? <Raster value={value} alt={alt} /> : <span>{alt}</span>;
}
export default function RepositoryDocument({
  reference,
  source,
  read,
  open,
}: {
  reference: ContextReference;
  source: string;
  read: Read;
  open: (path: string) => void;
}) {
  const [raw, setRaw] = useState(false);
  const assetQueue = useMemo(() => new DocumentAssetQueue(read), [read]);
  // Keep the text accessible if a document exceeds the independent rendering budget.
  const sourceOnly =
    raw ||
    source.length > 65536 ||
    (source.match(/!\[/gu)?.length ?? 0) > 16 ||
    (source.match(/(?:^|\n)\s*(?:```|~~~)mermaid\s*\n/gu)?.length ?? 0) > 4;
  const text = (children: ReactNode) =>
    typeof children === "string" ? children : String(children ?? "");
  return (
    <section aria-label="Markdown documentation">
      <button type="button" onClick={() => setRaw((v) => !v)}>
        {raw ? "Markdown" : "Source"}
      </button>
      {sourceOnly ? (
        <Source source={source} />
      ) : (
        <Markdown
          skipHtml
          urlTransform={(value) => value}
          components={{
            a: ({ href, children }) => {
              const target = relativeProjectPath(reference.path, href ?? "");
              return target !== null ? (
                <button
                  type="button"
                  className="underline"
                  onClick={() => open(target)}
                >
                  {children}
                </button>
              ) : (
                <span>{children}</span>
              );
            },
            img: ({ src, alt }) => {
              const target = relativeProjectPath(reference.path, src ?? "");
              return target ? (
                <LocalImage
                  key={target}
                  reference={reference}
                  path={target}
                  alt={alt ?? ""}
                  read={assetQueue.read}
                />
              ) : (
                <span>{alt}</span>
              );
            },
            code: ({ className, children }) =>
              className === "language-mermaid" ? (
                <Mermaid source={text(children)} />
              ) : (
                <code>{children}</code>
              ),
          }}
        >
          {source}
        </Markdown>
      )}
    </section>
  );
}
