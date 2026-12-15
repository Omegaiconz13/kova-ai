import { useEffect } from "react";
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform } from "motion/react";

interface AnimatedNumberProps {
  value: number;
  format?: (value: number) => string;
  className?: string;
  style?: React.CSSProperties;
}

const defaultFormat = (value: number) =>
  value.toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * A small rolling counter for metrics. The spring keeps changes quick, and
 * reduced-motion users get the final value at once.
 */
export function AnimatedNumber({ value, format = defaultFormat, className, style }: AnimatedNumberProps) {
  const reduce = useReducedMotion();
  const source = useMotionValue(value);
  const spring = useSpring(source, { stiffness: 180, damping: 24, mass: 0.35 });
  const display = useTransform(spring, (latest) => format(latest));

  useEffect(() => {
    if (reduce) {
      source.set(value);
      spring.jump(value);
      return;
    }
    source.set(value);
  }, [reduce, source, spring, value]);

  return (
    <motion.span className={className} style={{ fontVariantNumeric: "tabular-nums", ...style }}>
      {display}
    </motion.span>
  );
}
