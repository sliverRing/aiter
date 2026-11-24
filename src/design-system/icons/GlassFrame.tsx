import type { ReactNode } from 'react';

import type { SvgIconProps } from './types';

export interface GlassFrameProps extends SvgIconProps {
  children: ReactNode;
}

export function GlassFrame({
  size = 16,
  className,
  strokeWidth = 1.35,
  shapeRendering = 'geometricPrecision',
  children,
}: GlassFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      shapeRendering={shapeRendering}
      className={className}
      aria-hidden="true"
    >
      <title>icon</title>
      {children}
    </svg>
  );
}
