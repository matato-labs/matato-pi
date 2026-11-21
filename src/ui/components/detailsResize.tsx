import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

function maximumWidth(variant: 'details' | 'browser') {
  if (variant === 'browser') return Math.max(320, window.innerWidth - 184 - 288);

  return Math.max(280, Math.min(560, window.innerWidth - 272 - 320));
}

export function DetailsResize({
  width,
  onResize,
  variant = 'details',
}: {
  width: number;
  onResize: Dispatch<SetStateAction<number>>;
  variant?: 'details' | 'browser';
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const minimum = variant === 'browser' ? 320 : 280;
  const maximum = maximumWidth(variant);
  const resize = (value: number) => onResize(Math.max(minimum, Math.min(maximum, value)));

  useEffect(() => {
    const constrain = () => {
      if (window.innerWidth >= 900)
        onResize((current) => Math.max(minimum, Math.min(current, maximumWidth(variant))));
    };
    constrain();
    window.addEventListener('resize', constrain);

    return () => window.removeEventListener('resize', constrain);
  }, [onResize, variant, minimum]);

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={variant === 'browser' ? 'Resize browser' : 'Resize bot details'}
      aria-controls={variant === 'browser' ? 'browser-panel' : 'context-sidebar'}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={Math.min(width, maximum)}
      aria-valuetext={`${Math.min(width, maximum)} pixels`}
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
        if (event.key === 'Home') resize(minimum);
        else if (event.key === 'End') resize(maximum);
        else resize(current + (event.key === 'ArrowLeft' ? 16 : -16));
      }}
    />
  );
}
