import type { ReactNode } from 'react';

import type { SvgIconProps } from './types';

export interface SkinFrameProps extends SvgIconProps {
  children: ReactNode;
}

export function ArcadeFrame({
  size = 16,
  className,
  strokeWidth = 1.45,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="square"
      strokeLinejoin="miter"
      shapeRendering={shapeRendering}
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function PixelFrame({ size = 16, className, children }: SkinFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      stroke="none"
      shapeRendering="crispEdges"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function NeonFrame({
  size = 16,
  className,
  strokeWidth = 1.3,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="square"
      strokeLinejoin="bevel"
      shapeRendering={shapeRendering}
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function CrtFrame({
  size = 16,
  className,
  strokeWidth = 1.25,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="square"
      strokeLinejoin="miter"
      shapeRendering={shapeRendering}
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function FieldFrame({
  size = 16,
  className,
  strokeWidth = 1.35,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="butt"
      strokeLinejoin="bevel"
      shapeRendering={shapeRendering}
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function PaperFrame({
  size = 16,
  className,
  strokeWidth = 1.4,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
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
      {children}
    </svg>
  );
}

export function FrostFrame({
  size = 16,
  className,
  strokeWidth = 1.35,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="miter"
      shapeRendering={shapeRendering}
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function MossFrame({
  size = 16,
  className,
  strokeWidth = 1.4,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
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
      {children}
    </svg>
  );
}

export function DuskFrame({
  size = 16,
  className,
  strokeWidth = 1.4,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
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
      {children}
    </svg>
  );
}

export function EinkFrame({
  size = 16,
  className,
  strokeWidth = 1.35,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="butt"
      strokeLinejoin="miter"
      shapeRendering={shapeRendering}
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function CeramicFrame({
  size = 16,
  className,
  strokeWidth = 1.35,
  shapeRendering = 'geometricPrecision',
  children,
}: SkinFrameProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="square"
      strokeLinejoin="round"
      shapeRendering={shapeRendering}
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}
