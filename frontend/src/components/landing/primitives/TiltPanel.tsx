import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform, type HTMLMotionProps } from "motion/react";

type TiltPanelProps = Omit<HTMLMotionProps<"div">, "children" | "onPointerMove" | "onPointerLeave"> & {
  children: ReactNode;
  delay?: number;
  tilt?: number;
};

export function TiltPanel({
  children,
  className = "",
  delay = 0,
  tilt = 4,
  ...rest
}: TiltPanelProps) {
  const reduce = useReducedMotion();
  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const spring = { stiffness: 180, damping: 22, mass: 0.6 };
  const rotateX = useSpring(useTransform(py, [-0.5, 0.5], [tilt, -tilt]), spring);
  const rotateY = useSpring(useTransform(px, [-0.5, 0.5], [-tilt, tilt]), spring);

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (reduce) return;
    const rect = event.currentTarget.getBoundingClientRect();
    px.set((event.clientX - rect.left) / rect.width - 0.5);
    py.set((event.clientY - rect.top) / rect.height - 0.5);
  };

  const onPointerLeave = () => {
    px.set(0);
    py.set(0);
  };

  return (
    <motion.div
      className={className}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      initial={reduce ? undefined : { opacity: 0, y: 24 }}
      whileInView={reduce ? undefined : { opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.12 }}
      transition={{ duration: 0.6, delay, ease: [0.22, 1, 0.36, 1] }}
      style={reduce ? undefined : { rotateX, rotateY, transformPerspective: 1100 }}
      {...rest}
    >
      {children}
    </motion.div>
  );
}
