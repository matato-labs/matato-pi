export function WorkingJuggler() {
  return (
    <div className="flex w-fit items-center gap-1.5 text-xs">
      <svg
        aria-hidden="true"
        width="36"
        height="24"
        viewBox="0 0 60 40"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="working-juggler"
      >
        <g fill="currentColor" stroke="none">
          <circle cx="30" cy="26" r="2.05" transform="translate(-13 -7)" />
          <circle cx="30" cy="26" r="2.05" transform="translate(0 -15)" />
          <circle cx="30" cy="26" r="2.05" transform="translate(13 -7)" />
        </g>
        <g className="juggler-body">
          <path d="M21 32Q19 27 23 22Q26 18 31 19Q38 19 39 27Q41 34 35 35H27Q23 35 21 32Z" />
          <path d="M21 30Q16 32 14 26M39 30Q44 32 46 27M27 24v1.5m5-1.5v1.5" />
          <path d="M28.5 29q1.5 1.4 3 0M25 35l-1 2h-2M34 35l1 2h2" />
        </g>
      </svg>
      <span>Working</span>
    </div>
  );
}
