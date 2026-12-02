"use client";

interface InfoTooltipProps {
  title: string;
  description: string;
  align?: "left" | "right" | "center";
}

export function InfoTooltip({ title, description, align = "center" }: InfoTooltipProps) {
  const alignClasses =
    align === "left"
      ? "left-0"
      : align === "right"
      ? "right-0"
      : "left-1/2 -translate-x-1/2";

  return (
    <span className="relative inline-flex items-center group align-middle">
      <button
        type="button"
        aria-label={`Info: ${title}`}
        className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-surface-container text-on-surface-variant hover:bg-secondary-container hover:text-on-secondary-container border border-outline-variant text-[10px] font-mono font-semibold transition-colors duration-state-change focus:outline-none focus:ring-1 focus:ring-primary"
      >
        i
      </button>

      <span
        role="tooltip"
        className={`pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 absolute top-full mt-1.5 z-50 w-64 p-2.5 rounded bg-inverse-surface text-inverse-on-surface shadow-lg border border-outline/30 text-left ${alignClasses}`}
      >
        <span className="font-body text-label-md font-semibold block text-white mb-0.5">
          {title}
        </span>
        <span className="font-body text-body-sm text-surface-dim block leading-relaxed font-normal normal-case">
          {description}
        </span>
      </span>
    </span>
  );
}
