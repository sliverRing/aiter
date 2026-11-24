import type { ReactNode } from 'react';

import type { FileIconKind } from './fileTypeResolver';

export function renderFileGlyphA(kind: FileIconKind): ReactNode | null {
  switch (kind) {
    case 'typescript':
      return (
        <>
          <rect
            x="2"
            y="2"
            width="12"
            height="12"
            rx="2.2"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M4.2 6.8h3.4M5.9 6.8v4.6M11.6 7.3a1.2 1.1 0 0 0-2 .6c0 .8 2 .8 2 1.8a1.2 1.1 0 0 1-2.1.6"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'react':
      return (
        <>
          <ellipse cx="8" cy="8" rx="6" ry="2.4" stroke="currentColor" strokeWidth="1.15" />
          <ellipse
            cx="8"
            cy="8"
            rx="6"
            ry="2.4"
            stroke="currentColor"
            strokeWidth="1.15"
            transform="rotate(60 8 8)"
          />
          <ellipse
            cx="8"
            cy="8"
            rx="6"
            ry="2.4"
            stroke="currentColor"
            strokeWidth="1.15"
            transform="rotate(-60 8 8)"
          />
          <circle cx="8" cy="8" r="1.25" fill="currentColor" />
        </>
      );
    case 'javascript':
      return (
        <>
          <rect
            x="2"
            y="2"
            width="12"
            height="12"
            rx="2.2"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M6.8 6.5v3.7a1.2 1.2 0 0 1-2.2.7M11.6 7.3a1.2 1.1 0 0 0-2 .6c0 .8 2 .8 2 1.8a1.2 1.1 0 0 1-2.1.6"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'html':
      return (
        <path
          d="M5.4 4.4 2.1 8l3.3 3.6M10.6 4.4 13.9 8l-3.3 3.6M9.1 3.6 6.9 12.4"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case 'css':
      return (
        <>
          <path
            d="M2.8 2.5h10.4l-.9 9.2L8 13.6l-4.3-1.9-.9-9.2Z"
            fill="currentColor"
            fillOpacity="0.15"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M5.2 5.6h5.6l-.4 3.7-2.4.8-2.3-.8"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'scss':
      return (
        <>
          <circle
            cx="8"
            cy="8"
            r="5.6"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M10.1 5.6c-1.8-.8-3.6.3-3.6 1.5 0 1.4 3.6 1.1 3.6 2.6 0 1.3-1.9 2.2-3.9 1.3"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        </>
      );
    case 'vue':
      return (
        <>
          <path
            d="M1.8 3.2 8 13.6 14.2 3.2h-2.6L8 9.2 4.4 3.2H1.8Z"
            fill="currentColor"
            fillOpacity="0.2"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M4.6 3.2 8 8.9 11.4 3.2"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'svelte':
      return (
        <path
          d="M11.6 3.9a2.7 2.4 0 0 0-3.4-.6L4.6 5.6a2.3 2.1 0 0 0-.6 3.2 2.4 2.1 0 0 0 3.3.5l2-1.3M4.4 12.1a2.7 2.4 0 0 0 3.4.6l3.6-2.3a2.3 2.1 0 0 0 .6-3.2 2.4 2.1 0 0 0-3.3-.5l-2 1.3"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      );
    case 'vite':
      return (
        <>
          <path
            d="M2.2 3.2 8 13.8 13.8 3.2 8 4.8 2.2 3.2Z"
            fill="currentColor"
            fillOpacity="0.15"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path d="M8.8 2.2 5.9 7.8h2.5l-1 4.1 3.7-5.6H8.6l.2-4.1Z" fill="currentColor" />
        </>
      );
    case 'tsconfig':
      return (
        <>
          <circle
            cx="8"
            cy="8"
            r="5.5"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeDasharray="2.3 1.4"
          />
          <path
            d="M5.4 6.5h3.2M7 6.5v3.9M11.1 7a1 1 0 0 0-1.7.5c0 .7 1.7.7 1.7 1.5a1 1 0 0 1-1.8.5"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'package':
      return (
        <>
          <path
            d="M8 2.1 13.4 5v6L8 13.9 2.6 11V5L8 2.1Z"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M2.6 5 8 7.9 13.4 5M8 7.9v6M5.3 3.5l5.4 2.9"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinejoin="round"
          />
        </>
      );
    case 'test':
      return (
        <>
          <path
            d="M5.8 2.3h4.4M6.6 2.3v3.8L3.3 12.1a1.2 1.2 0 0 0 1.1 1.7h7.2a1.2 1.2 0 0 0 1.1-1.7L9.4 6.1V2.3"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M4.6 10.1h6.8l1 1.9a.7.7 0 0 1-.6 1H4.2a.7.7 0 0 1-.6-1l1-1.9Z"
            fill="currentColor"
            fillOpacity="0.28"
          />
        </>
      );
    case 'rust':
      return (
        <>
          <circle
            cx="8"
            cy="8"
            r="4.6"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.35"
          />
          <path
            d="M8 1.6v1.4M8 13v1.4M1.6 8H3M13 8h1.4M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
          <path
            d="M6.4 10.2V5.8h2.2a1.2 1.2 0 0 1 0 2.4H6.4M8.3 8.2l1.4 2"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'cargo':
      return (
        <>
          <rect
            x="2.2"
            y="2.6"
            width="11.6"
            height="10.8"
            rx="1.6"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path d="M2.2 6.5h11.6M6 2.6v10.8M10 6.5v6.9" stroke="currentColor" strokeWidth="1.15" />
        </>
      );
    case 'python':
      return (
        <>
          <path
            d="M8 2.2c-2.3 0-2.6.9-2.6 2.1v1.4h4.2c1.2 0 2.2.8 2.2 2v.3H5c-1.5 0-2.7 1.1-2.7 2.5S3.5 13 5 13h1.2"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
          <path
            d="M8 13.8c2.3 0 2.6-.9 2.6-2.1v-1.4H6.4c-1.2 0-2.2-.8-2.2-2V8H11c1.5 0 2.7-1.1 2.7-2.5S12.5 3 11 3H9.8"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
          <circle cx="6.7" cy="4" r="0.65" fill="currentColor" />
          <circle cx="9.3" cy="12" r="0.65" fill="currentColor" />
        </>
      );
    case 'go':
      return (
        <>
          <path
            d="M1.8 6.4h2.5M1.4 8.2h2.2M2.1 10h2"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            d="M8.8 6.1a2.2 2.2 0 1 0 .2 3.8V8.1H7.6"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx="12.6"
            cy="8"
            r="2.1"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.3"
          />
        </>
      );
    case 'java':
      return (
        <>
          <path
            d="M3.4 7.4h7.1v2.9a3.5 3.5 0 0 1-7.1 0V7.4Z"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M10.5 8.1h1.3a1.4 1.4 0 0 1 0 2.8h-1.3M3.2 14h7.8M5.8 2.3c-.7.9.8 1.5.1 2.6M8.3 2.1c-.7.9.8 1.5.1 2.6"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </>
      );
    case 'c-cpp':
      return (
        <>
          <path
            d="M8 2 13.2 5v6L8 14 2.8 11V5L8 2Z"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M8.2 6.2a2.1 2.1 0 1 0 0 3.6M10.4 8h2M11.4 7v2"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'swift':
      return (
        <path
          d="M13.3 11.4c.5-2.6-.7-5.5-3.1-7.4 1 1.7 1.1 3.7.2 5.2-1.8-1.1-4.1-2.8-5.9-4.7 1.1 1.8 2.5 3.3 4 4.5-1.5-.4-3.3-1.2-4.8-2.4 1.3 1.9 3.3 3.4 5.5 4-1.5.8-3.6.9-5.8-.1 2.2 2.4 5.7 3.2 8.4 1.9.7.3 1.4.8 1.9 1.4.2-.8.1-1.6-.4-2.4Z"
          fill="currentColor"
          fillOpacity="0.22"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
      );
    case 'ruby':
      return (
        <>
          <path
            d="M4.6 3h6.8l2.5 3.4L8 13.4 2.1 6.4 4.6 3Z"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M2.1 6.4h11.8M5.8 3 4.9 6.4 8 13.4 11.1 6.4 10.2 3"
            stroke="currentColor"
            strokeWidth="1.05"
            strokeLinejoin="round"
          />
        </>
      );
    case 'php':
      return (
        <>
          <ellipse
            cx="8"
            cy="8"
            rx="6.1"
            ry="3.8"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M5.6 6.4 4 8l1.6 1.6M10.4 6.4 12 8l-1.6 1.6M7.2 9.6l1.6-3.2"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'dart':
      return (
        <path
          d="M3.2 6.5 6.5 3.2l5.8 1.7 1.5 5.9-4.5 2.7-6.1-7Zm1.9.2 4.3 4.3 2.7-1.6-1.1-3.9-5.9 1.2Z"
          fill="currentColor"
          fillOpacity="0.18"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      );
    case 'wasm':
      return (
        <>
          <path
            d="M2.6 3.5h3.5a1.9 1.9 0 0 0 3.8 0h3.5v9.8H2.6V3.5Z"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M4.7 7.6 5.8 11l1.2-2.6L8.2 11l1.1-3.4M10.5 11V7.6"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    default:
      return null;
  }
}
