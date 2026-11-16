import { useEffect, useState, type ReactNode } from 'react';

let nextDiagramId = 0;

const loadMermaid = () =>
  import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: 'neutral',
      // Mermaid inserts labels into the live document before sanitizing the final SVG.
      dompurifyConfig: { FORBID_TAGS: ['style'], FORBID_ATTR: ['style', 'class', 'id'] },
      secure: [
        ...mermaid.mermaidAPI.defaultConfig.secure!,
        'suppressErrorRendering',
        'themeCSS',
        'themeVariables',
        'dompurifyConfig',
      ],
    });

    return mermaid;
  });

let mermaidPromise: ReturnType<typeof loadMermaid> | undefined;

/** Render untrusted diagrams with Mermaid's strict sanitization and no event bindings. */
export function MermaidDiagram({ source, children }: { source: string; children: ReactNode }) {
  const [result, setResult] = useState({ source: '', svg: '', failed: false });

  useEffect(() => {
    let active = true;
    const id = `mermaid-${++nextDiagramId}`;

    mermaidPromise ??= loadMermaid().catch((error: Error) => {
      mermaidPromise = undefined;
      throw error;
    });

    void mermaidPromise
      .then((mermaid) => (active ? mermaid.render(id, source) : undefined))
      .then((rendered) => {
        if (active && rendered) setResult({ source, svg: rendered.svg, failed: false });
      })
      .catch(() => {
        if (active) setResult({ source, svg: '', failed: true });
      });

    return () => {
      active = false;
    };
  }, [source]);

  if (result.source !== source || !result.svg)
    return (
      <>
        {result.source === source && result.failed && (
          <p className="text-sm text-muted" role="status">
            Could not render Mermaid diagram. Source is shown below.
          </p>
        )}
        {children}
      </>
    );

  return (
    <figure className="my-3 overflow-x-auto rounded-lg bg-[#f3f3f3] p-3">
      <div
        role="img"
        aria-label="Mermaid diagram"
        dangerouslySetInnerHTML={{ __html: result.svg }}
      />
      <details className="mt-2 text-sm text-neutral-700">
        <summary>Diagram source</summary>
        {children}
      </details>
    </figure>
  );
}
