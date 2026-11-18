import { useLayoutEffect, useRef } from 'react';

import type { BrowserDialog, BrowserFrame } from '../../shared/browser.ts';

import type { BrowserViewer } from '../hooks/browserViewer.ts';
import { useBrowserInput } from '../hooks/useBrowserInput.ts';

import { BrowserDialogControls, BrowserText } from './browserControls.tsx';

export function BrowserViewport({
  viewer,
  frame,
  dialog,
  enabled,
}: {
  viewer: BrowserViewer;
  frame: BrowserFrame;
  dialog?: BrowserDialog;
  enabled: boolean;
}) {
  const image = useRef<HTMLImageElement>(null);
  const input = useBrowserInput(viewer, image, !!dialog);
  const src = `data:image/jpeg;base64,${frame.jpeg}`;
  const loaded = () => {
    const node = image.current;
    if (
      node?.complete &&
      node.currentSrc === src &&
      node.naturalWidth === 1280 &&
      node.naturalHeight === 720
    )
      viewer.displayed(frame);
  };

  // Identical still frames reuse the loaded image and do not dispatch another load event.
  useLayoutEffect(loaded, [frame, viewer]);

  return (
    <>
      <div className="flex min-h-36 flex-1 justify-center [container-type:size]">
        <img
          ref={image}
          src={src}
          width={1280}
          height={720}
          alt="Bot browser viewport"
          draggable={false}
          tabIndex={enabled ? 0 : -1}
          aria-keyshortcuts="Shift+Escape"
          data-browser-input="true"
          className={`block h-auto w-[min(100%,177.777cqh)] self-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${enabled ? 'touch-none cursor-crosshair' : ''} ${dialog ? 'pointer-events-none' : ''}`}
          onLoad={loaded}
          onPointerDown={(event) => {
            if (!dialog) input.pointer(event, 'down');
          }}
          onPointerUp={(event) => input.pointer(event, 'up')}
          onPointerCancel={input.cancelPointer}
          onLostPointerCapture={input.cancelPointer}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (!dialog) input.key(event, 'down');
          }}
          onKeyUp={(event) => input.key(event, 'up')}
          onBlur={(event) => viewer.releaseHeld(event.currentTarget.getBoundingClientRect())}
          onCompositionStart={input.composition}
          onPaste={(event) => {
            if (dialog || !viewer.canInput()) return;
            event.preventDefault();
            viewer.input(
              { kind: 'text', text: event.clipboardData.getData('text/plain').slice(0, 4096) },
              event.currentTarget.getBoundingClientRect(),
            );
          }}
        />
      </div>
      {dialog && (
        <BrowserDialogControls
          key={`${frame.browserId}:${frame.generation}:${frame.targetId}:${dialog.id}`}
          dialog={dialog}
          viewer={viewer}
          image={image}
          enabled={enabled}
        />
      )}
      {enabled && !dialog && <BrowserText viewer={viewer} image={image} enabled={enabled} />}
      {input.notice && (
        <p role="status" className="px-4 text-xs text-warning">
          {input.notice}
        </p>
      )}
    </>
  );
}
