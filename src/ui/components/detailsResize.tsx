import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

function maximumWidth() {
  return Math.max(280, Math.min(560, window.innerWidth - 272 - 320));
}

export function DetailsResize({
  width,
  onResize,
}: {
  width: number;
  onResize: Dispatch<SetStateAction<number>>;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const maximum = maximumWidth();
  const resize = (value: number) => onResize(Math.max(280, Math.min(maximum, value)));

  useEffect(() => {
    const constrain = () => {
      if (window.innerWidth >= 900) onResize((current) => Math.min(current, maximumWidth()));
    };
    constrain();
    window.addEventListener('resize', constrain);

    return () => window.removeEventListener('resize', constrain);
  }, [onResize]);

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="Resize bot details"
      aria-controls="context-sidebar"
      aria-orientation="vertical"
      aria-valuemin={280}
      aria-valuemax={maximum}
      aria-valuenow={Math.min(width, maximum)}
      aria-valuetext={`${Math.min(width, maximum)} pixels`}
      title="Drag to resize. Use Left and Right arrow keys to adjust."
      className="absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize touch-none hover:bg-base-content/10 focus-visible:bg-base-content/10 focus-visible:outline-2 focus-visible:outline-primary max-[900px]:hidden"
      onPointerDown={(event) => {
        if (event.button !== 0) return;

        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: Math.min(width, maximum) };
      }}
      onPointerMove={(event) => {
        if (drag.current) resize(drag.current.width + drag.current.x - event.clientX);
      }}
      onPointerUp={(event) => {
        drag.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;

        event.preventDefault();
        const current = Math.min(width, maximum);
        if (event.key === 'Home') resize(280);
        else if (event.key === 'End') resize(maximum);
        else resize(current + (event.key === 'ArrowLeft' ? 16 : -16));
      }}
    />
  );
}
