import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import type { LiveResource } from "@/hooks/useLiveResource";
import type {
  AlphaListResponse,
  AlphaReadiness,
  AlphaRecord,
} from "@/lib/landingApi";
import { DataState } from "../primitives/DataState";
import { ScrollReveal } from "../primitives/ScrollReveal";
import { TiltPanel } from "../primitives/TiltPanel";

type EvidenceFieldProps = {
  alphas: LiveResource<AlphaListResponse>;
  readiness: LiveResource<AlphaReadiness>;
  templates: string[];
};

const ZOOS = ["gtja191", "qlib158", "alpha101", "fundamental", "academic"] as const;
const ZOO_LABELS: Record<string, string> = {
  gtja191: "GTJA 191",
  qlib158: "Qlib 158",
  alpha101: "Alpha101",
  fundamental: "Fundamental",
  academic: "Academic",
};

const UNIVERSE_LABELS: Record<string, string> = {
  sp500: "S&P 500",
  nifty100: "NIFTY 100",
  csi300: "CSI 300",
  "btc-usdt": "BTC-USDT",
  equity_us: "US equities",
  equity_cn: "A-shares",
  equity_hk: "HK equities",
  equity_in: "India equities",
  equity_kr: "Korea equities",
  crypto: "Crypto",
};

const PARTICLE_RED = "#E50914";
const PARTICLE_GREEN = "#4ADE80";
const PARTICLE_MUTED = "#8E8E95";
const PARTICLE_RED_RGB = "229, 9, 20";
const PARTICLE_GREEN_RGB = "74, 222, 128";
const PARTICLE_MUTED_RGB = "142, 142, 149";

const THEME_KEYS = ["momentum", "volume", "other"] as const;
type ThemeKey = (typeof THEME_KEYS)[number];
const THEME_LABELS: Record<ThemeKey, string> = {
  momentum: "Momentum",
  volume: "Volume",
  other: "Other",
};
const THEME_COLORS: Record<ThemeKey, string> = {
  momentum: PARTICLE_RED,
  volume: PARTICLE_GREEN,
  other: PARTICLE_MUTED,
};
const THEME_RGB: Record<ThemeKey, string> = {
  momentum: PARTICLE_RED_RGB,
  volume: PARTICLE_GREEN_RGB,
  other: PARTICLE_MUTED_RGB,
};

const HIDDEN_SIZES = [10, 10, 8] as const;
const LAYER_OFFSETS = [0, 5, 15, 25, 33] as const;

type NetworkNeuron = {
  layer: number;
  index: number;
  label?: string;
  count: number;
  color: string;
  rgb: string;
  alpha: AlphaRecord | null;
  seed: number;
};

type NetworkEdge = {
  from: number;
  to: number;
  layer: number;
  weight: number;
  strength: number;
  color: string;
  rgb: string;
};

type Network = {
  neurons: NetworkNeuron[];
  edges: NetworkEdge[];
  layers: number[][];
  maxCount: number;
};

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function toStrings(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value.filter(Boolean).map(String);
  return value ? [value] : [];
}

function formatZoo(zoo: string): string {
  return ZOO_LABELS[zoo] ?? zoo;
}

function formatThemes(value: string | string[] | undefined): string {
  const themes = toStrings(value).map((theme) => theme.charAt(0).toUpperCase() + theme.slice(1));
  return themes.length > 0 ? themes.join(", ") : "—";
}

function formatUniverse(value: string | string[] | undefined): string {
  const universes = toStrings(value).map((universe) => UNIVERSE_LABELS[universe] ?? universe.replace(/_/g, " "));
  return universes.length > 0 ? universes.join(", ") : "—";
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function themeOf(alpha: AlphaRecord): ThemeKey {
  const themes = toStrings(alpha.theme);
  if (themes.includes("momentum")) return "momentum";
  if (themes.includes("volume")) return "volume";
  return "other";
}

function dominantTheme(alphas: AlphaRecord[]): ThemeKey {
  if (alphas.length === 0) return "other";
  const counts: Record<ThemeKey, number> = { momentum: 0, volume: 0, other: 0 };
  for (const alpha of alphas) counts[themeOf(alpha)] += 1;
  if (counts.momentum >= counts.volume && counts.momentum >= counts.other) return "momentum";
  if (counts.volume >= counts.other) return "volume";
  return "other";
}

function zooIndexOf(alpha: AlphaRecord): number {
  const index = ZOOS.indexOf(alpha.zoo as (typeof ZOOS)[number]);
  return index >= 0 ? index : 0;
}

function themeIndexOf(alpha: AlphaRecord): number {
  return THEME_KEYS.indexOf(themeOf(alpha));
}

function hiddenBucket(alpha: AlphaRecord, layerIndex: number): number {
  return hashString(`${alpha.id}:h${layerIndex + 1}`) % HIDDEN_SIZES[layerIndex];
}

function alphaPath(alpha: AlphaRecord): number[] {
  return [
    LAYER_OFFSETS[0] + zooIndexOf(alpha),
    LAYER_OFFSETS[1] + hiddenBucket(alpha, 0),
    LAYER_OFFSETS[2] + hiddenBucket(alpha, 1),
    LAYER_OFFSETS[3] + hiddenBucket(alpha, 2),
    LAYER_OFFSETS[4] + themeIndexOf(alpha),
  ];
}

function buildNetwork(alphas: AlphaRecord[]): Network {
  const neurons: NetworkNeuron[] = [];
  const layers: number[][] = [[], [], [], [], []];

  const addNeuron = (layer: number, index: number, props: Omit<NetworkNeuron, "layer" | "index">) => {
    const id = neurons.length;
    neurons.push({ layer, index, ...props });
    layers[layer].push(id);
    return id;
  };

  for (let index = 0; index < ZOOS.length; index += 1) {
    const zoo = ZOOS[index];
    const members = alphas.filter((alpha) => alpha.zoo === zoo);
    const theme = dominantTheme(members);
    addNeuron(0, index, {
      label: formatZoo(zoo),
      count: members.length,
      color: THEME_COLORS[theme],
      rgb: THEME_RGB[theme],
      alpha: members[0] ?? null,
      seed: hashString(`zoo:${zoo}`),
    });
  }

  const buckets: AlphaRecord[][][] = HIDDEN_SIZES.map((size) =>
    Array.from({ length: size }, () => []),
  );
  for (const alpha of alphas) {
    for (let layerIndex = 0; layerIndex < HIDDEN_SIZES.length; layerIndex += 1) {
      buckets[layerIndex][hiddenBucket(alpha, layerIndex)].push(alpha);
    }
  }
  for (let layerIndex = 0; layerIndex < HIDDEN_SIZES.length; layerIndex += 1) {
    for (let bucket = 0; bucket < HIDDEN_SIZES[layerIndex]; bucket += 1) {
      const members = buckets[layerIndex][bucket];
      const theme = dominantTheme(members);
      addNeuron(layerIndex + 1, bucket, {
        count: members.length,
        color: THEME_COLORS[theme],
        rgb: THEME_RGB[theme],
        alpha: members[0] ?? null,
        seed: hashString(`h${layerIndex}:${bucket}`),
      });
    }
  }

  for (let index = 0; index < THEME_KEYS.length; index += 1) {
    const key = THEME_KEYS[index];
    const members = alphas.filter((alpha) => themeOf(alpha) === key);
    addNeuron(4, index, {
      label: THEME_LABELS[key],
      count: members.length,
      color: THEME_COLORS[key],
      rgb: THEME_RGB[key],
      alpha: members[0] ?? null,
      seed: hashString(`out:${key}`),
    });
  }

  const edgeMaps: Array<Map<string, number>> = [new Map(), new Map(), new Map(), new Map()];
  const bump = (map: Map<string, number>, from: number, to: number) => {
    const key = `${from}:${to}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (const alpha of alphas) {
    const path = alphaPath(alpha);
    for (let layerIndex = 0; layerIndex < 4; layerIndex += 1) {
      bump(edgeMaps[layerIndex], path[layerIndex], path[layerIndex + 1]);
    }
  }

  const edges: NetworkEdge[] = [];
  for (let layerIndex = 0; layerIndex < 4; layerIndex += 1) {
    const map = edgeMaps[layerIndex];
    let maxWeight = 1;
    for (const weight of map.values()) {
      if (weight > maxWeight) maxWeight = weight;
    }
    for (const [key, weight] of map) {
      const [fromValue, toValue] = key.split(":");
      const from = Number(fromValue);
      const to = Number(toValue);
      const source = neurons[from];
      const target = neurons[to];
      let color = source.color;
      let rgb = source.rgb;
      if (source.color !== target.color) {
        if (source.color === PARTICLE_MUTED) {
          color = target.color;
          rgb = target.rgb;
        } else if (target.color === PARTICLE_MUTED) {
          color = source.color;
          rgb = source.rgb;
        } else {
          color = "#F5F5F7";
          rgb = "245, 245, 247";
        }
      }
      edges.push({
        from,
        to,
        layer: layerIndex,
        weight,
        strength: weight / maxWeight,
        color,
        rgb,
      });
    }
  }

  const maxCount = Math.max(1, ...neurons.map((neuron) => neuron.count));
  return { neurons, edges, layers, maxCount };
}

function buildAnchors(templates: string[]) {
  return templates.map((_, index) => {
    const angle = (index / Math.max(1, templates.length)) * Math.PI * 2;
    return {
      shape: index % 6,
      phase: angle,
      speed: 0.7 + (index % 5) * 0.18,
      tone: index % 4,
    };
  });
}

export function EvidenceField({ alphas, readiness, templates }: EvidenceFieldProps) {
  const reduce = useReducedMotion();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hovered, setHovered] = useState<AlphaRecord | null>(null);
  const [selected, setSelected] = useState<AlphaRecord | null>(null);

  const alphaList = useMemo(() => alphas.data?.alphas ?? [], [alphas.data]);
  const network = useMemo(() => buildNetwork(alphaList), [alphaList]);
  const anchors = useMemo(() => buildAnchors(templates), [templates]);
  const selectedRef = useRef<AlphaRecord | null>(null);
  const hoveredRef = useRef<AlphaRecord | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const projectedRef = useRef<Array<{ alpha: AlphaRecord; x: number; y: number }>>([]);
  const rotationRef = useRef(0);
  const timeRef = useRef(0);
  const pointerRef = useRef({ x: 0, y: 0, active: false });
  const reduceRef = useRef(reduce);

  selectedRef.current = selected;
  hoveredRef.current = hovered;
  reduceRef.current = reduce;

  useEffect(() => {
    if (alphaList.length === 0) {
      setSelected(null);
      return;
    }
    setSelected((current) => {
      if (current && alphaList.some((alpha) => alpha.id === current.id)) return current;
      return alphaList[0];
    });
  }, [alphaList]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const drawArtifact = (
      shape: number,
      px: number,
      py: number,
      size: number,
      rotation: number,
      color: string,
      alpha: number,
    ) => {
      const kind = ((shape % 6) + 6) % 6;
      context.save();
      context.translate(px, py);
      context.rotate(rotation);
      context.globalAlpha = alpha;
      context.strokeStyle = color;
      context.fillStyle = color;
      context.lineWidth = 1;
      context.beginPath();
      if (kind === 0) {
        context.moveTo(0, -size);
        context.lineTo(size * 0.82, 0);
        context.lineTo(0, size);
        context.lineTo(-size * 0.82, 0);
        context.closePath();
        context.globalAlpha = alpha * 0.24;
        context.fill();
        context.globalAlpha = alpha;
        context.stroke();
        context.beginPath();
        context.arc(0, 0, size * 0.24, 0, Math.PI * 2);
        context.fill();
      } else if (kind === 1) {
        for (let corner = 0; corner < 6; corner += 1) {
          const angle = (corner / 6) * Math.PI * 2 - Math.PI / 2;
          const x = Math.cos(angle) * size;
          const y = Math.sin(angle) * size;
          if (corner === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        }
        context.closePath();
        context.globalAlpha = alpha * 0.2;
        context.fill();
        context.globalAlpha = alpha;
        context.stroke();
        context.beginPath();
        context.arc(0, 0, size * 0.28, 0, Math.PI * 2);
        context.fill();
      } else if (kind === 2) {
        context.moveTo(0, -size);
        context.lineTo(size * 0.92, size * 0.7);
        context.lineTo(-size * 0.92, size * 0.7);
        context.closePath();
        context.globalAlpha = alpha * 0.2;
        context.fill();
        context.globalAlpha = alpha;
        context.stroke();
        context.beginPath();
        context.moveTo(0, -size * 0.35);
        context.lineTo(size * 0.34, size * 0.36);
        context.lineTo(-size * 0.34, size * 0.36);
        context.closePath();
        context.fill();
      } else if (kind === 3) {
        context.arc(0, 0, size * 0.88, 0, Math.PI * 2);
        context.stroke();
        context.beginPath();
        context.arc(0, 0, size * 0.3, 0, Math.PI * 2);
        context.fill();
        context.beginPath();
        context.moveTo(-size * 1.3, 0);
        context.lineTo(-size * 0.55, 0);
        context.moveTo(size * 0.55, 0);
        context.lineTo(size * 1.3, 0);
        context.stroke();
      } else if (kind === 4) {
        const inner = size * 0.3;
        context.moveTo(0, -size);
        context.lineTo(inner, -inner);
        context.lineTo(size, 0);
        context.lineTo(inner, inner);
        context.lineTo(0, size);
        context.lineTo(-inner, inner);
        context.lineTo(-size, 0);
        context.lineTo(-inner, -inner);
        context.closePath();
        context.globalAlpha = alpha * 0.22;
        context.fill();
        context.globalAlpha = alpha;
        context.stroke();
        context.beginPath();
        context.arc(0, 0, size * 0.2, 0, Math.PI * 2);
        context.fill();
      } else {
        context.moveTo(-size * 0.85, size * 0.58);
        context.lineTo(0, -size * 0.75);
        context.lineTo(size * 0.85, size * 0.58);
        context.lineTo(size * 0.4, size * 0.58);
        context.lineTo(0, -size * 0.12);
        context.lineTo(-size * 0.4, size * 0.58);
        context.closePath();
        context.globalAlpha = alpha * 0.24;
        context.fill();
        context.globalAlpha = alpha;
        context.stroke();
      }
      context.restore();
    };

    const draw = () => {
      const rect = stage.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);

      const compact = width < 520;
      const animate = !reduceRef.current;
      const time = timeRef.current / 1000;
      const pointer = pointerRef.current;
      const active = hoveredRef.current ?? selectedRef.current;
      const activePath = active ? alphaPath(active) : null;
      const pathNodes = activePath ? new Set(activePath) : null;
      const pathEdges = activePath
        ? new Set(activePath.slice(0, -1).map((from, index) => `${from}:${activePath[index + 1]}`))
        : null;
      const hoveredActive = Boolean(hoveredRef.current);

      const topY = compact ? 104 : 86;
      const bottomY = height - 64;
      const centerY = (topY + bottomY) / 2;
      const layerX = compact
        ? [width * 0.22, width * 0.36, width * 0.5, width * 0.64, width * 0.8]
        : [-2.2, -1.1, 0, 1.1, 2.2];
      const orbitCenterX = width / 2;
      const orbitCenterY = centerY;
      const orbitRadiusX = width * (compact ? 0.3 : 0.44);
      const orbitRadiusY = (bottomY - topY) * (compact ? 0.55 : 0.5);

      const wave = animate ? (time * 0.34) % 1 : 0;
      const yaw = animate
        ? Math.sin(time * 0.16) * 0.16 + (pointer.active ? (pointer.x / width - 0.5) * 0.22 : 0)
        : -0.14;
      const pitch = animate
        ? -0.1 + (pointer.active ? (pointer.y / height - 0.5) * 0.1 : 0)
        : -0.1;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      const project3D = (x: number, y: number, z: number) => {
        const rx = x * cosY + z * sinY;
        const rz = -x * sinY + z * cosY;
        const ry = y * cosP - rz * sinP;
        const rz2 = y * sinP + rz * cosP;
        const depth = rz2 + 7.4;
        const f = 3.6 / depth;
        return {
          x: width / 2 + rx * f * width * 0.27,
          y: centerY - ry * f * height * 0.62,
          f,
        };
      };

      const positions = network.neurons.map((neuron) => {
        const layer = network.layers[neuron.layer];
        const count = layer.length;
        const yNorm = count <= 1 ? 0 : 1 - (2 * neuron.index) / (count - 1);
        if (!compact) {
          const bob = animate ? Math.sin(time * 0.8 + neuron.seed * 0.001) * 0.015 : 0;
          const projected = project3D(layerX[neuron.layer], yNorm + bob, 0);
          return { x: projected.x, y: projected.y, f: projected.f };
        }
        const y = count <= 1 ? centerY : topY + ((bottomY - topY) * neuron.index) / (count - 1);
        const bob = animate ? Math.sin(time * 0.8 + neuron.seed * 0.001) * 0.6 : 0;
        return { x: layerX[neuron.layer], y: y + bob, f: 1 };
      });
      projectedRef.current = network.neurons.flatMap((neuron, index) =>
        neuron.alpha ? [{ alpha: neuron.alpha, x: positions[index].x, y: positions[index].y }] : [],
      );

      context.save();
      context.strokeStyle = "rgba(142, 142, 149, 0.2)";
      context.lineWidth = 1;
      context.setLineDash([2, 6]);
      context.beginPath();
      context.ellipse(orbitCenterX, orbitCenterY, orbitRadiusX, orbitRadiusY, 0, 0, Math.PI * 2);
      context.stroke();
      context.restore();

      for (const anchor of anchors) {
        const angle = anchor.phase + rotationRef.current;
        const x = orbitCenterX + Math.cos(angle) * orbitRadiusX;
        const y = orbitCenterY + Math.sin(angle) * orbitRadiusY;
        const bob = animate ? Math.sin(time * 1.7 + anchor.phase) * (compact ? 1.2 : 2) : 0;
        const pulse = animate ? 1 + Math.sin(time * 1.9 + anchor.phase) * 0.14 : 1;
        const size = (compact ? 2.6 : 3.2) * pulse;
        const tone =
          anchor.tone === 0
            ? PARTICLE_RED
            : anchor.tone === 1
              ? PARTICLE_GREEN
              : anchor.tone === 2
                ? "#F5F5F7"
                : PARTICLE_GREEN;
        const spin = anchor.phase + time * anchor.speed;
        drawArtifact(anchor.shape, x, y + bob, size, spin, tone, compact ? 0.62 : 0.7);
      }

      for (let layerIndex = 0; layerIndex < 5; layerIndex += 1) {
        const layerPhase = wave * 5 - layerIndex;
        const activeLayer = animate && layerPhase > 0 && layerPhase < 1;
        const layerOnPath = activePath?.some((id) => network.neurons[id].layer === layerIndex) ?? false;
        if (compact) {
          const x = layerX[layerIndex];
          const slabWidth = 28;
          const slabTop = topY - 18;
          const slabBottom = bottomY + 18;
          context.save();
          context.beginPath();
          context.roundRect(x - slabWidth / 2, slabTop, slabWidth, slabBottom - slabTop, 9);
          context.fillStyle = activeLayer
            ? "rgba(56, 189, 248, 0.06)"
            : layerOnPath
              ? "rgba(245, 245, 247, 0.035)"
              : "rgba(255, 255, 255, 0.018)";
          context.fill();
          context.strokeStyle = activeLayer
            ? "rgba(56, 189, 248, 0.32)"
            : layerOnPath
              ? "rgba(245, 245, 247, 0.16)"
              : "rgba(255, 255, 255, 0.07)";
          context.lineWidth = 1;
          context.stroke();
          context.restore();
        } else {
          const x = layerX[layerIndex];
          const corners = [
            project3D(x, 1.05, -0.55),
            project3D(x, 1.05, 0.55),
            project3D(x, -1.05, 0.55),
            project3D(x, -1.05, -0.55),
          ];
          context.save();
          context.beginPath();
          context.moveTo(corners[0].x, corners[0].y);
          for (let corner = 1; corner < corners.length; corner += 1) {
            context.lineTo(corners[corner].x, corners[corner].y);
          }
          context.closePath();
          context.fillStyle = activeLayer
            ? "rgba(56, 189, 248, 0.06)"
            : layerOnPath
              ? "rgba(245, 245, 247, 0.035)"
              : "rgba(255, 255, 255, 0.018)";
          context.fill();
          context.strokeStyle = activeLayer
            ? "rgba(56, 189, 248, 0.32)"
            : layerOnPath
              ? "rgba(245, 245, 247, 0.16)"
              : "rgba(255, 255, 255, 0.07)";
          context.lineWidth = 1;
          context.stroke();
          context.strokeStyle = "rgba(255, 255, 255, 0.035)";
          context.lineWidth = 0.7;
          for (const z of [-0.55, 0, 0.55]) {
            const a = project3D(x, 1.05, z);
            const b = project3D(x, -1.05, z);
            context.beginPath();
            context.moveTo(a.x, a.y);
            context.lineTo(b.x, b.y);
            context.stroke();
          }
          for (const y of [-0.5, 0, 0.5]) {
            const a = project3D(x, y, -0.55);
            const b = project3D(x, y, 0.55);
            context.beginPath();
            context.moveTo(a.x, a.y);
            context.lineTo(b.x, b.y);
            context.stroke();
          }
          context.restore();
        }
      }

      const pointerNear = (x: number, y: number) =>
        pointer.active ? Math.max(0, 1 - Math.hypot(x - pointer.x, y - pointer.y) / 130) : 0;
      const baseRadiusFor = (neuron: NetworkNeuron) =>
        neuron.layer === 0 || neuron.layer === 4
          ? (compact ? 6.2 : 9.2) + Math.sqrt(neuron.count / network.maxCount) * (compact ? 2.4 : 4)
          : (compact ? 4.2 : 6.2) + Math.sqrt(neuron.count / network.maxCount) * (compact ? 2.6 : 4.2);
      const radiusFor = (neuron: NetworkNeuron, index: number, activation = 0, near = 0) => {
        const scale = compact ? 1 : Math.min(1.22, Math.max(0.76, positions[index].f * 2.1));
        return baseRadiusFor(neuron) * scale * (1 + activation * 0.12 + near * 0.16);
      };

      context.lineCap = "round";
      for (const edge of network.edges) {
        const from = positions[edge.from];
        const to = positions[edge.to];
        const midX = (from.x + to.x) / 2;
        const midY = (from.y + to.y) / 2;
        const near = pointerNear(midX, midY);
        const isPath = pathEdges?.has(`${edge.from}:${edge.to}`) ?? false;
        const depthScale = compact ? 1 : Math.min(1.1, Math.max(0.72, ((from.f + to.f) / 2) * 2.05));
        let alpha = Math.min(0.58, (0.09 + edge.strength * 0.34 + near * 0.18) * depthScale);
        if (pathEdges && !isPath) alpha *= 0.5;
        let rgb = edge.rgb;
        let lineWidth = (0.55 + edge.strength * 1.7) * depthScale;
        if (isPath) {
          rgb = hoveredActive ? PARTICLE_GREEN_RGB : "245, 245, 247";
          alpha = 0.9;
          lineWidth = 1.7 + edge.strength * 1.2;
        }
        context.strokeStyle = `rgba(${rgb}, ${alpha})`;
        context.lineWidth = lineWidth;
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
        if (isPath) {
          context.strokeStyle = `rgba(${rgb}, 0.16)`;
          context.lineWidth = lineWidth + 4;
          context.beginPath();
          context.moveTo(from.x, from.y);
          context.lineTo(to.x, to.y);
          context.stroke();
        }
      }

      if (animate) {
        context.save();
        context.globalCompositeOperation = "lighter";
        for (const edge of network.edges) {
          const delay = ((edge.from * 7 + edge.to * 11) % 9) * 0.012;
          const local = wave * 5 - edge.layer - delay;
          if (local <= 0 || local >= 1) continue;
          const from = positions[edge.from];
          const to = positions[edge.to];
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const headX = from.x + dx * local;
          const headY = from.y + dy * local;
          const tailT = Math.max(0, local - 0.12);
          const tailX = from.x + dx * tailT;
          const tailY = from.y + dy * tailT;
          const pulseAlpha = Math.sin(Math.PI * local);
          context.strokeStyle = `rgba(${edge.rgb}, ${pulseAlpha * 0.5})`;
          context.lineWidth = 1.4 + edge.strength * 1.1;
          context.beginPath();
          context.moveTo(tailX, tailY);
          context.lineTo(headX, headY);
          context.stroke();
          context.fillStyle = `rgba(${edge.rgb}, ${pulseAlpha * 0.2})`;
          context.beginPath();
          context.arc(headX, headY, 4.2 + edge.strength * 1.6, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = `rgba(${edge.rgb}, ${pulseAlpha * 0.95})`;
          context.beginPath();
          context.arc(headX, headY, 1.6 + edge.strength * 0.7, 0, Math.PI * 2);
          context.fill();
        }
        context.restore();
      }

      context.textAlign = "center";
      context.textBaseline = "middle";
      for (let index = 0; index < network.neurons.length; index += 1) {
        const neuron = network.neurons[index];
        const { x, y } = positions[index];
        const near = pointerNear(x, y);
        const isPath = pathNodes?.has(index) ?? false;
        const layerPhase = wave * 5 - neuron.layer;
        const activation = animate ? Math.sin(Math.PI * Math.min(1, Math.max(0, layerPhase))) : 0;
        const radius = radiusFor(neuron, index, activation, near);
        const dim = neuron.count === 0 ? 0.35 : 1;
        const glow = Math.min(1, activation * 0.55 + near * 0.35 + (isPath ? 0.35 : 0));
        if (glow > 0.03) {
          context.globalAlpha = glow * 0.22 * dim;
          context.fillStyle = neuron.color;
          context.beginPath();
          context.arc(x, y, radius * (2.4 + activation * 0.8), 0, Math.PI * 2);
          context.fill();
        }
        context.globalAlpha = Math.min(1, (0.62 + activation * 0.38 + near * 0.25) * dim);
        context.fillStyle = neuron.color;
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fill();
        context.globalAlpha = 1;
        if (activation > 0.05) {
          context.strokeStyle = neuron.color;
          context.globalAlpha = activation * 0.55 * dim;
          context.lineWidth = 1;
          context.beginPath();
          context.arc(x, y, radius + 4 + (1 - activation) * 9, 0, Math.PI * 2);
          context.stroke();
          context.globalAlpha = 1;
        }
        if (isPath) {
          context.strokeStyle = hoveredActive ? PARTICLE_GREEN : "#F5F5F7";
          context.globalAlpha = 0.95;
          context.lineWidth = 1.6;
          context.beginPath();
          context.arc(x, y, radius + 4.5, 0, Math.PI * 2);
          context.stroke();
          context.globalAlpha = 1;
        } else {
          context.strokeStyle = "rgba(245, 245, 247, 0.2)";
          context.lineWidth = 0.9;
          context.beginPath();
          context.arc(x, y, radius + 2.6, 0, Math.PI * 2);
          context.stroke();
        }
        if (neuron.layer >= 1 && neuron.layer <= 3 && neuron.count > 0) {
          if (radius >= (compact ? 5.2 : 6.4)) {
            context.font = `${compact ? 8 : 9}px 'JetBrains Mono', ui-monospace, monospace`;
            context.fillStyle = "#050505";
            context.fillText(String(neuron.count), x, y + 0.5);
          }
        }
      }

      context.font = `${compact ? 9 : 10}px 'JetBrains Mono', ui-monospace, monospace`;
      context.textBaseline = "middle";
      for (let layer = 0; layer < 5; layer += 1) {
        const label = compact
          ? ["In", "H1", "H2", "H3", "Out"][layer]
          : ["Input", "Hidden 1", "Hidden 2", "Hidden 3", "Output"][layer];
        const layerPhase = wave * 5 - layer;
        const activeLayer = animate && layerPhase > 0 && layerPhase < 1;
        context.fillStyle = activeLayer ? "#F5F5F7" : "#8E8E95";
        context.textAlign = "center";
        if (compact) {
          context.fillText(label, layerX[layer], topY - 20);
        } else {
          const projected = project3D(layerX[layer], 1.28, 0);
          context.fillText(label, projected.x, projected.y);
        }
      }
      for (const neuron of network.neurons) {
        if (neuron.layer !== 0 && neuron.layer !== 4) continue;
        const id = neuron.layer === 0 ? neuron.index : LAYER_OFFSETS[4] + neuron.index;
        const { x, y } = positions[id];
        const radius = radiusFor(neuron, id);
        const isPath = pathNodes?.has(id) ?? false;
        context.font = `${compact ? 9 : 10}px 'JetBrains Mono', ui-monospace, monospace`;
        context.fillStyle = isPath ? (hoveredActive ? PARTICLE_GREEN : "#F5F5F7") : "#A1A1AA";
        context.textAlign = neuron.layer === 0 ? "right" : "left";
        const labelX = neuron.layer === 0 ? x - radius - (compact ? 7 : 12) : x + radius + (compact ? 7 : 12);
        context.fillText(neuron.label ?? "", labelX, y - 5);
        context.fillStyle = isPath ? "#F5F5F7" : "#8E8E95";
        context.fillText(String(neuron.count), labelX, y + 7);
      }

      if (animate && pointer.active) {
        context.save();
        context.strokeStyle = "rgba(245, 245, 247, 0.14)";
        context.lineWidth = 1;
        context.setLineDash([3, 5]);
        context.beginPath();
        context.arc(pointer.x, pointer.y, 24, 0, Math.PI * 2);
        context.stroke();
        context.restore();
      }
    };

    drawRef.current = draw;

    const findNearest = (clientX: number, clientY: number) => {
      const rect = stage.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      let best: { alpha: AlphaRecord; distance: number } | null = null;
      for (const point of projectedRef.current) {
        const distance = Math.hypot(point.x - x, point.y - y);
        if (distance <= 22 && (!best || distance < best.distance)) {
          best = { alpha: point.alpha, distance };
        }
      }
      return best?.alpha ?? null;
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        pointerRef.current.active = false;
        return;
      }
      const rect = stage.getBoundingClientRect();
      pointerRef.current.x = event.clientX - rect.left;
      pointerRef.current.y = event.clientY - rect.top;
      pointerRef.current.active = true;
      setHovered(findNearest(event.clientX, event.clientY));
    };

    const onPointerLeave = () => {
      pointerRef.current.active = false;
      setHovered(null);
    };

    const onClick = (event: MouseEvent) => {
      const nearest = findNearest(event.clientX, event.clientY);
      if (nearest) setSelected(nearest);
    };

    const resizeObserver = new ResizeObserver(draw);
    resizeObserver.observe(stage);

    stage.addEventListener("pointermove", onPointerMove);
    stage.addEventListener("pointerleave", onPointerLeave);
    stage.addEventListener("click", onClick);

    draw();

    return () => {
      resizeObserver.disconnect();
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerleave", onPointerLeave);
      stage.removeEventListener("click", onClick);
      drawRef.current = () => {};
    };
  }, [anchors, network]);

  useEffect(() => {
    const stage = stageRef.current;
    if (reduce || !stage || typeof requestAnimationFrame === "undefined") return;

    let frame = 0;
    let visible = true;
    let last = performance.now();
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              visible = entries[0]?.isIntersecting ?? true;
            },
            { threshold: 0.05 },
          );
    observer?.observe(stage);

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (!visible) {
        last = now;
        return;
      }
      const delta = Math.min(Math.max(now - last, 0), 64);
      last = now;
      rotationRef.current = (rotationRef.current + delta * 0.00026) % (Math.PI * 2);
      timeRef.current += delta;
      drawRef.current();
    };
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [reduce]);

  useEffect(() => {
    drawRef.current();
  }, [hovered, selected]);

  const active = hovered ?? selected;
  const totalAlphas = alphas.data?.total ?? alphaList.length;
  const zooCount = new Set(alphaList.map((alpha) => alpha.zoo)).size;
  const zooCounts = readiness.data?.zoo_counts ?? {};
  const zooRows = Object.entries(zooCounts)
    .map(([zoo, count]) => ({ zoo, count: Number(count) }))
    .filter((row) => Number.isFinite(row.count) && row.count > 0)
    .sort((a, b) => b.count - a.count);
  const maxZooCount = Math.max(1, ...zooRows.map((row) => row.count));
  const themeCounts: Record<ThemeKey, number> = { momentum: 0, volume: 0, other: 0 };
  for (const alpha of alphaList) themeCounts[themeOf(alpha)] += 1;
  const themeTotal = Math.max(1, alphaList.length);
  const ringRadius = 46;
  const ringCircumference = 2 * Math.PI * ringRadius;
  let ringOffset = 0;
  const ringSegments = THEME_KEYS.map((key) => {
    const length = (themeCounts[key] / themeTotal) * ringCircumference;
    const dashOffset = -ringOffset;
    ringOffset += length;
    return { key, length, dashOffset };
  });
  const activeTheme = active ? themeOf(active) : null;
  const activeRoute = active
    ? [formatZoo(active.zoo), "H1", "H2", "H3", THEME_LABELS[themeOf(active)]]
    : [];

  return (
    <section className="landing-section" id="evidence" aria-labelledby="evidence-title">
      <div className="landing-wrap">
        <ScrollReveal className="section-head">
          <span className="landing-kicker">The library</span>
          <h2 id="evidence-title" className="landing-h2">
            Alphas plotted by zoo
          </h2>
          <p className="landing-lede">
            A live research console for the running alpha library. Every neuron is a real alpha,
            wired from its zoo through three hidden layers to its theme. Select a route, inspect a
            node, or open the index below.
          </p>
        </ScrollReveal>

        <div className="ev-grid">
          <div className="ev-main">
            <div className="ev-stage" ref={stageRef}>
              <canvas ref={canvasRef} className="ev-canvas" aria-hidden="true" />
              <div className="ev-stage-top">
                <div className="ev-stage-status">
                  <span className="ev-live-badge">
                    <i aria-hidden="true" />
                    Live library
                  </span>
                  <span className="ev-stage-counts">
                    <span>
                      {alphas.status === "unavailable"
                        ? "Alphas unavailable"
                        : totalAlphas > 0
                          ? countLabel(totalAlphas, "alpha")
                          : "Loading alphas…"}
                    </span>
                    <span>{zooCount > 0 ? countLabel(zooCount, "zoo") : "—"}</span>
                    <span>{templates.length > 0 ? countLabel(templates.length, "workflow") : "—"}</span>
                  </span>
                </div>
                <span className="ev-legend">
                  <span><i className="ev-swatch is-momentum" />Momentum</span>
                  <span><i className="ev-swatch is-volume" />Volume</span>
                  <span><i className="ev-swatch is-other" />Other</span>
                  <span><i className="ev-swatch is-anchor" />Workflow anchor</span>
                </span>
              </div>
              <div className="ev-stage-bottom">
                <span className="ev-layer-rail" aria-hidden="true">
                  <span>Input</span>
                  <i />
                  <span>Hidden 1</span>
                  <i />
                  <span>Hidden 2</span>
                  <i />
                  <span>Hidden 3</span>
                  <i />
                  <span>Output</span>
                </span>
                <span className="ev-stage-hint">Hover a neuron · click to inspect</span>
              </div>
            </div>
          </div>

          <aside className="ev-side">
            <TiltPanel className="ev-inspector" aria-live="polite" tilt={3}>
              {active ? (
                <>
                  <div className="ev-inspector-top">
                    <span className="ev-inspector-kicker">
                      {formatZoo(active.zoo)}
                      <span>{formatThemes(active.theme)}</span>
                    </span>
                    <span className="ev-inspector-universe">{formatUniverse(active.universe)}</span>
                  </div>
                  <strong className="ev-inspector-name">{active.nickname || active.id}</strong>
                  <code className="ev-inspector-id">{active.id}</code>
                  <dl className="ev-inspector-facts">
                    <div>
                      <dt>Decay horizon</dt>
                      <dd>{active.decay_horizon ?? "—"}</dd>
                    </div>
                    <div>
                      <dt>Min warm-up</dt>
                      <dd>{active.min_warmup_bars ?? "—"}</dd>
                    </div>
                  </dl>
                  <div className="ev-route" aria-label="Selected alpha route">
                    <span className="ev-route-label">Route</span>
                    {activeRoute.map((label, index) => (
                      <span key={`${label}-${index}`} className="ev-route-step">
                        <i
                          className={`ev-route-dot ${
                            index === 0
                              ? "is-input"
                              : index === 4 && activeTheme
                                ? `is-${activeTheme}`
                                : ""
                          }`}
                        />
                        {label}
                        {index < activeRoute.length - 1 ? (
                          <span className="ev-route-arrow" aria-hidden="true">→</span>
                        ) : null}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <div className="ev-inspector-empty">
                  <strong>Select an alpha</strong>
                  <p>Hover a neuron or open the index below.</p>
                </div>
              )}
            </TiltPanel>

            <TiltPanel className="ev-zoos" delay={0.08} tilt={3}>
              <div className="ev-card-head">
                <h3 className="ev-side-title">Zoo counts</h3>
                <span className="ev-card-meta">{zooCount > 0 ? countLabel(zooCount, "zoo") : "—"}</span>
              </div>
              <DataState
                status={readiness.status}
                onRetry={readiness.retry}
                loadingLabel="Loading zoo counts…"
                unavailableLabel="Zoo counts unavailable"
              >
                {zooRows.length > 0 ? (
                  <ul className="ev-zoo-list">
                    {zooRows.map(({ zoo, count }) => (
                      <li key={zoo}>
                        <span className="ev-zoo-name">{formatZoo(zoo)}</span>
                        <span className="ev-zoo-count">{count}</span>
                        <span className="ev-zoo-bar" aria-hidden="true">
                          <i style={{ width: `${(count / maxZooCount) * 100}%` }} />
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="ev-browse-state">No zoo counts returned.</p>
                )}
              </DataState>
            </TiltPanel>

            <TiltPanel className="ev-split" delay={0.12} tilt={3}>
              <div className="ev-card-head">
                <h3 className="ev-side-title">Theme split</h3>
                <span className="ev-card-meta">
                  {totalAlphas > 0 ? countLabel(totalAlphas, "alpha") : "—"}
                </span>
              </div>
              <div className="ev-split-body">
                <svg className="ev-split-ring" viewBox="0 0 120 120" aria-hidden="true">
                  <circle className="ev-split-track" cx="60" cy="60" r={ringRadius} />
                  {ringSegments.map((segment) =>
                    segment.length > 0 ? (
                      <circle
                        key={segment.key}
                        className={`ev-split-seg is-${segment.key}`}
                        cx="60"
                        cy="60"
                        r={ringRadius}
                        strokeDasharray={`${segment.length} ${ringCircumference - segment.length}`}
                        strokeDashoffset={segment.dashOffset}
                      />
                    ) : null,
                  )}
                  <text className="ev-split-total" x="60" y="56" textAnchor="middle">
                    {totalAlphas}
                  </text>
                  <text className="ev-split-unit" x="60" y="72" textAnchor="middle">
                    alphas
                  </text>
                </svg>
                <ul className="ev-split-legend">
                  {THEME_KEYS.map((key) => (
                    <li key={key}>
                      <i className={`ev-swatch is-${key}`} />
                      <span>{THEME_LABELS[key]}</span>
                      <strong>{themeCounts[key]}</strong>
                    </li>
                  ))}
                </ul>
              </div>
            </TiltPanel>
          </aside>

          <details className="ev-browse">
            <summary>
              Browse all {totalAlphas > 0 ? countLabel(totalAlphas, "alpha") : "alphas"}
            </summary>
            {alphas.status === "loading" ? (
              <p className="ev-browse-state">Loading alphas…</p>
            ) : alphas.status === "unavailable" ? (
              <div className="ev-browse-state">
                <span>Alpha catalog unavailable.</span>
                <button type="button" className="landing-link-btn" onClick={alphas.retry}>
                  Retry
                </button>
              </div>
            ) : (
              <ul className="ev-list">
                {alphaList.map((alpha) => (
                  <li key={alpha.id}>
                    <button
                      type="button"
                      className="ev-list-btn"
                      aria-pressed={selected?.id === alpha.id}
                      onClick={() => setSelected(alpha)}
                    >
                      <span className="ev-list-name">{alpha.nickname || alpha.id}</span>
                      <span className="ev-list-meta">
                        {formatZoo(alpha.zoo)}
                        <span>{formatThemes(alpha.theme)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </div>
      </div>
    </section>
  );
}
