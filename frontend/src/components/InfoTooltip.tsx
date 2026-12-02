"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";

interface TooltipItem {
  label: string;
  detail: string;
}

interface InfoTooltipProps {
  title: string;
  description?: string;
  items?: TooltipItem[];
  align?: "left" | "right" | "center";
}

export function InfoTooltip({
  title,
  description,
  items,
  align = "center",
}: InfoTooltipProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const [mounted, setMounted] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const updatePosition = useCallback(() => {
    if (!btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    const tooltipWidth = items ? 320 : 280;
    const margin = 12;

    let left = rect.left + rect.width / 2 - tooltipWidth / 2;
    if (align === "left") left = rect.left;
    if (align === "right") left = rect.right - tooltipWidth;

    left = Math.max(margin, Math.min(window.innerWidth - tooltipWidth - margin, left));
    const top = rect.bottom + 10;

    setCoords({ top, left });
  }, [align, items]);

  const show = () => {
    updatePosition();
    setOpen(true);
  };

  const hide = () => setOpen(false);

  return (
    <span className="inline-flex items-center align-middle">
      <button
        ref={btnRef}
        type="button"
        aria-label={`Info: ${title}`}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={() => (open ? hide() : show())}
        className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-surface-container text-on-surface-variant hover:bg-secondary-container hover:text-on-secondary-container border border-outline-variant text-[10px] font-mono font-semibold transition-colors duration-state-change focus:outline-none focus:ring-1 focus:ring-primary"
      >
        i
      </button>

      {mounted &&
        open &&
        coords &&
        createPortal(
          <div
            role="tooltip"
            style={{ top: coords.top, left: coords.left, width: items ? 320 : 280 }}
            className="fixed z-[9999] pointer-events-none p-3.5 rounded-md bg-surface-container-lowest text-on-surface shadow-xl border border-outline-variant text-left"
          >
            <div className="flex items-center gap-1.5 pb-1.5 mb-2 border-b border-outline-variant">
              <span className="w-2 h-2 rounded-full bg-secondary shrink-0" />
              <span className="font-headline text-label-lg text-on-surface block">
                {title}
              </span>
            </div>

            {description && (
              <p className="font-body text-body-sm text-on-surface-variant leading-relaxed">
                {description}
              </p>
            )}

            {items && items.length > 0 && (
              <ol className="flex flex-col gap-2">
                {items.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-secondary-container text-on-secondary-container shrink-0">
                      {idx + 1}
                    </span>
                    <div className="font-body text-body-sm leading-snug">
                      <span className="font-semibold text-on-surface">{item.label}: </span>
                      <span className="text-on-surface-variant">{item.detail}</span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>,
          document.body
        )}
    </span>
  );
}
