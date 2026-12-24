import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/** merge is tailwind-merge taught the kit's own font sizes, radii, shadows and fonts, so they override each other correctly. */
const merge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['2xs', 'num', 'md'],
      radius: ['pill'],
      shadow: ['pop', 'thumb', 'menu', 'dialog', 'drawer', 'sheet'],
      font: ['body', 'heading', 'numeric'],
    },
  },
})

/** cn joins class names and lets later Tailwind classes win over earlier ones, the shadcn way. */
export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs))
}

/** surfaceClass is the look of a component's outer card: the panel colour, the theme corner and a hairline when the stroke setting is on. */
export const surfaceClass = 'bg-panel text-ink rounded-lg stroked:ring-1 stroked:ring-inset stroked:ring-edge'
