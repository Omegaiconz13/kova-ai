import { useEffect, useRef, type RefObject } from "react";

/**
 * A flock of little pointing-hand cursors that fly in and gather at the
 * fingertip of the hand in the hero. Drawn on one canvas: cream glyphs on the
 * night stage, ink outlines once the stage turns to paper.
 */

type CursorSwarmProps = {
  /** Paper stage: cursors switch from solid cream to ink outlines. */
  paper: boolean;
  reduce: boolean;
  /** The hand block. Its box (without transforms) sets the fingertip anchor. */
  anchorRef: RefObject<HTMLElement | null>;
  /** ms between mount and the first cursor arriving. */
  startDelay?: number;
  className?: string;
};

type Pointer = {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  size: number;
  rot: number;
  phase: number;
  delay: number;
  dur: number;
  bob: number;
};

type Layout = { w: number; h: number; dpr: number; pointers: Pointer[] };

/* Fingertip inside the hand crop (954 x 416). */
const TIP_X = 0.034;
const TIP_Y = 0.437;

/* Glyph box: 32 x 28 units, pointing right. */
const GLYPH_W = 32;
const GLYPH_H = 28;

const CREAM = [243, 238, 227] as const;
const NIGHT = [10, 10, 12] as const;
const INK = [20, 19, 17] as const;

const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, value));
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

function rgbMix(a: readonly number[], b: readonly number[], k: number) {
  const r = Math.round(a[0] + (b[0] - a[0]) * k);
  const g = Math.round(a[1] + (b[1] - a[1]) * k);
  const bl = Math.round(a[2] + (b[2] - a[2]) * k);
  return `rgb(${r}, ${g}, ${bl})`;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundedRect(path: Path2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  path.moveTo(x + rr, y);
  path.lineTo(x + w - rr, y);
  path.arcTo(x + w, y, x + w, y + rr, rr);
  path.lineTo(x + w, y + h - rr);
  path.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  path.lineTo(x + rr, y + h);
  path.arcTo(x, y + h, x, y + h - rr, rr);
  path.lineTo(x, y + rr);
  path.arcTo(x, y, x + rr, y, rr);
  path.closePath();
}

type Glyph = { hand: Path2D; creases: Array<[number, number, number, number]> };

function buildGlyph(): Glyph | null {
  if (typeof Path2D === "undefined") return null;
  const hand = new Path2D();
  roundedRect(hand, 1.2, 9.6, 4.4, 12.8, 1); // cuff
  roundedRect(hand, 5, 7.4, 11.4, 16.2, 3.2); // fist
  roundedRect(hand, 9.6, 3.8, 6.4, 6, 2.8); // thumb
  roundedRect(hand, 13.4, 7.5, 17.2, 4.4, 2.2); // index finger
  const creases: Glyph["creases"] = [
    [6.2, 10.4, 6.2, 21.6],
    [16.2, 11.8, 16.2, 22.2],
    [17.4, 16.4, 21.6, 16.4],
    [17.4, 19.4, 21.2, 19.4],
  ];
  return { hand, creases };
}

export default function CursorSwarm({
  paper,
  reduce,
  anchorRef,
  startDelay = 900,
  className,
}: CursorSwarmProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paperRef = useRef(paper ? 1 : 0);
  const reduceRef = useRef(reduce);
  const mixRef = useRef(paper ? 1 : 0);
  const layoutRef = useRef<Layout>({ w: 0, h: 0, dpr: 1, pointers: [] });
  const startedRef = useRef(0);
  const visibleRef = useRef(true);
  const dirtyRef = useRef(true);

  useEffect(() => {
    paperRef.current = paper ? 1 : 0;
    reduceRef.current = reduce;
    dirtyRef.current = true;
  }, [paper, reduce]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const glyph = buildGlyph();
    if (!ctx || !glyph) return;

    const build = () => {
      const anchor = anchorRef.current;
      const box = canvas.getBoundingClientRect();
      const w = box.width;
      const h = box.height;
      if (!anchor || w < 2 || h < 2) {
        layoutRef.current = { w: 0, h: 0, dpr: 1, pointers: [] };
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const tipX = rect.left - box.left + rect.width * TIP_X;
      const tipY = rect.top - box.top + rect.height * TIP_Y;

      const narrow = w < 820;
      const count = narrow ? 18 : 36;
      const rng = mulberry32(0x4b0a + (narrow ? 17 : 3));
      const base = narrow ? (250 * Math.PI) / 180 : Math.PI;
      const spread = narrow ? (46 * Math.PI) / 180 : (32 * Math.PI) / 180;
      const reach = narrow
        ? Math.min(w * 0.46, Math.max(tipX, 60) * 1.2, 230)
        : Math.min(w * 0.4, 760);
      const baseSize = narrow ? 17 : clamp(w * 0.0138, 19, 27);

      const pointers: Pointer[] = [];
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const far = clamp(Math.pow(t, 1.1) * (0.92 + rng() * 0.16), narrow ? 0.14 : 0.03, 1);
        const dist = reach * far;
        const angle = base + (rng() - 0.5) * spread;
        const tx = clamp(tipX + Math.cos(angle) * dist, 16, w - 16);
        const ty = clamp(tipY + Math.sin(angle) * dist, 16, h - 16);
        pointers.push({
          tx,
          ty,
          sx: Math.cos(angle) * (80 + rng() * 75),
          sy: Math.sin(angle) * (36 + rng() * 30) + (rng() - 0.5) * 40,
          size: baseSize * (0.82 + rng() * 0.26),
          rot: (rng() - 0.5) * 0.22,
          phase: rng() * Math.PI * 2,
          delay: (1 - far) * 1.15 + rng() * 0.32,
          dur: 0.9 + rng() * 0.5,
          bob: (narrow ? 1.4 : 2.2) * (0.6 + rng() * 0.8),
        });
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      layoutRef.current = { w, h, dpr, pointers };
      if (!startedRef.current) startedRef.current = performance.now() + startDelay;
      dirtyRef.current = true;
    };

    const draw = (now: number) => {
      const { w, h, dpr, pointers } = layoutRef.current;
      if (!w || !h) return;
      const calm = reduceRef.current;
      const mix = clamp(mixRef.current, 0, 1);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (!pointers.length) return;

      const creaseColor = rgbMix(NIGHT, INK, mix);
      const seconds = now / 1000;
      const started = startedRef.current;

      for (const p of pointers) {
        let prog = 1;
        let alpha = 1;
        if (!calm) {
          const t = (now - started) / 1000 - p.delay;
          if (t <= 0) continue;
          prog = easeOutCubic(Math.min(1, t / p.dur));
          alpha = Math.min(1, t / 0.28);
        }
        const idle = calm ? 0 : prog;
        const px = p.tx + p.sx * (1 - prog) + Math.sin(seconds * 0.9 + p.phase) * p.bob * idle;
        const py =
          p.ty + p.sy * (1 - prog) + Math.cos(seconds * 0.75 + p.phase * 1.3) * p.bob * 0.8 * idle;
        const rot = p.rot + Math.sin(seconds * 0.6 + p.phase) * 0.06 * idle;
        const scale = (p.size / GLYPH_W) * (0.8 + 0.2 * prog);

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(px, py);
        ctx.rotate(rot);
        ctx.scale(scale, scale);
        ctx.translate(-GLYPH_W / 2, -GLYPH_H / 2);

        ctx.fillStyle = `rgb(${CREAM[0]}, ${CREAM[1]}, ${CREAM[2]})`;
        ctx.fill(glyph.hand);

        ctx.strokeStyle = creaseColor;
        ctx.lineWidth = 1.35;
        ctx.lineCap = "round";
        ctx.beginPath();
        for (const [x1, y1, x2, y2] of glyph.creases) {
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
        }
        ctx.stroke();

        if (mix > 0.01) {
          ctx.globalAlpha = alpha * mix;
          ctx.strokeStyle = "#141311";
          ctx.lineWidth = 1.5;
          ctx.lineJoin = "round";
          ctx.stroke(glyph.hand);
        }
        ctx.restore();
      }
    };

    build();

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => build())
        : null;
    observer?.observe(canvas);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    window.addEventListener("resize", build);

    let intersection: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersection = new IntersectionObserver(
        (entries) => {
          visibleRef.current = entries.some((entry) => entry.isIntersecting);
        },
        { rootMargin: "80px 0px" },
      );
      intersection.observe(canvas);
    }

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      if (reduceRef.current) {
        mixRef.current = 1;
      } else {
        const target = paperRef.current;
        const diff = target - mixRef.current;
        if (Math.abs(diff) > 0.002) {
          mixRef.current += diff * (1 - Math.exp(-dt / 0.2));
          dirtyRef.current = true;
        } else {
          mixRef.current = target;
        }
      }
      if (!visibleRef.current) return;
      if (reduceRef.current && !dirtyRef.current) return;
      draw(now);
      dirtyRef.current = false;
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", build);
      observer?.disconnect();
      intersection?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- anchorRef is a stable ref
  }, [anchorRef, startDelay]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
