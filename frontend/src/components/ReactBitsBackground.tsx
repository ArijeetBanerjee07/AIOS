"use client";

import { useEffect, useRef } from "react";

/**
 * React Bits-inspired interactive Dot Grid + Aurora ambient background.
 * Renders a GPU-friendly HTML5 canvas dot matrix that reacts to pointer movement
 * layered over soft drifting crimson & teal aurora ribbons.
 */
export function ReactBitsBackground() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let animationFrameId = 0;
    let width = 0;
    let height = 0;
    const pointer = { x: -1000, y: -1000, active: false };

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = parent.clientWidth;
      height = parent.clientHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const onPointerMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.active =
        pointer.x >= 0 &&
        pointer.x <= rect.width &&
        pointer.y >= 0 &&
        pointer.y <= rect.height;
    };

    const onPointerLeave = () => {
      pointer.active = false;
    };

    resize();
    window.addEventListener("resize", resize);
    window.addEventListener("mousemove", onPointerMove, { passive: true });
    window.addEventListener("mouseleave", onPointerLeave);

    const gap = 28;
    let startTime = performance.now();

    const draw = (now: number) => {
      const t = (now - startTime) * 0.001;
      ctx.clearRect(0, 0, width, height);

      // Soft moving ambient spotlight when pointer is idle
      const idleX = width * (0.5 + 0.25 * Math.sin(t * 0.45));
      const idleY = height * (0.38 + 0.14 * Math.cos(t * 0.35));
      const focusX = pointer.active ? pointer.x : idleX;
      const focusY = pointer.active ? pointer.y : idleY;

      for (let x = gap / 2; x < width; x += gap) {
        for (let y = gap / 2; y < height; y += gap) {
          const dx = x - focusX;
          const dy = y - focusY;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const wave = Math.sin(x * 0.015 + y * 0.015 - t * 1.4) * 0.5 + 0.5;
          const proximity = Math.max(0, 1 - dist / 220);

          const radius = 1.15 + proximity * 1.65 + wave * 0.35;
          const alpha = 0.1 + wave * 0.07 + proximity * 0.42;

          // Blend between neutral slate, primary crimson, and secondary teal
          if (proximity > 0.12) {
            ctx.fillStyle =
              x < width * 0.55
                ? `rgba(149, 0, 42, ${alpha.toFixed(3)})`
                : `rgba(0, 106, 99, ${alpha.toFixed(3)})`;
          } else {
            ctx.fillStyle = `rgba(100, 116, 139, ${(alpha * 0.7).toFixed(3)})`;
          }

          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (!prefersReduced) {
        animationFrameId = requestAnimationFrame(draw);
      }
    };

    animationFrameId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("mousemove", onPointerMove);
      window.removeEventListener("mouseleave", onPointerLeave);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {/* Drifting Aurora Mesh Ribbons (React Bits Aurora style) */}
      <div
        className="absolute -top-36 left-[12%] h-[420px] w-[520px] rounded-full blur-3xl opacity-30 animate-aurora-slow"
        style={{
          background:
            "radial-gradient(circle at 40% 40%, rgba(190, 18, 60, 0.35), rgba(149, 0, 42, 0.08) 65%, transparent 80%)",
        }}
      />
      <div
        className="absolute -top-24 right-[10%] h-[400px] w-[480px] rounded-full blur-3xl opacity-30 animate-aurora-reverse"
        style={{
          background:
            "radial-gradient(circle at 60% 40%, rgba(0, 106, 99, 0.32), rgba(153, 239, 229, 0.14) 65%, transparent 80%)",
        }}
      />
      <div
        className="absolute top-44 left-1/2 -translate-x-1/2 h-[280px] w-[720px] rounded-full blur-3xl opacity-20 animate-pulse-slow"
        style={{
          background:
            "linear-gradient(90deg, rgba(149, 0, 42, 0.18), rgba(0, 106, 99, 0.18))",
        }}
      />

      {/* Interactive Dot Grid Canvas */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full [mask-image:radial-gradient(ellipse_at_center,black_45%,transparent_88%)]"
      />
    </div>
  );
}
