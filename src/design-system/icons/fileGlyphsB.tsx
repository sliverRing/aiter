import type { ReactNode } from 'react';

import type { FileIconKind } from './fileTypeResolver';

export function renderFileGlyphB(kind: FileIconKind): ReactNode {
  switch (kind) {
    case 'shell':
      return (
        <>
          <rect
            x="1.8"
            y="2.5"
            width="12.4"
            height="11"
            rx="2"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M4.4 6.2 6.8 8 4.4 9.8M8 10.2h3.4"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'docker':
      return (
        <>
          <path
            d="M2 9.1c.2 2.9 2.2 4.4 5.4 4.4 3.5 0 5.9-1.9 6.5-4.7-.9.2-1.8-.1-2.2-.7-.5.6-1.4 1-2.5 1H2Z"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M3.6 6.4h2v2.1h-2Zm2.8 0h2v2.1h-2Zm2.8 0h2v2.1h-2Zm-2.8-2.6h2v2h-2Z"
            fill="currentColor"
            fillOpacity="0.26"
            stroke="currentColor"
            strokeWidth="1.05"
          />
        </>
      );
    case 'git':
      return (
        <>
          <circle
            cx="5"
            cy="4"
            r="1.45"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <circle
            cx="5"
            cy="12"
            r="1.45"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <circle
            cx="11.2"
            cy="6.2"
            r="1.45"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <path
            d="M5 5.5v5M5 10.5c0-1.9 6.2-1.1 6.2-2.8"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'json':
      return (
        <>
          <path
            d="M5.6 3c-1.1 0-1.6.6-1.6 1.6v1.9c0 .8-.5 1.3-1.2 1.5.7.2 1.2.7 1.2 1.5v1.9c0 1 .5 1.6 1.6 1.6M10.4 3c1.1 0 1.6.6 1.6 1.6v1.9c0 .8.5 1.3 1.2 1.5-.7.2-1.2.7-1.2 1.5v1.9c0 1-.5 1.6-1.6 1.6"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="7.9" cy="6.4" r="0.85" fill="currentColor" />
          <circle cx="7.9" cy="9.7" r="0.85" fill="currentColor" />
        </>
      );
    case 'yaml':
      return (
        <>
          <path
            d="M3 4.2h4M6 7.8h7M6 11.4h5"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
          <path
            d="M3.5 5.8v5.6h1"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx="11.5"
            cy="4.2"
            r="1.2"
            fill="currentColor"
            fillOpacity="0.3"
            stroke="currentColor"
            strokeWidth="1.1"
          />
        </>
      );
    case 'toml':
      return (
        <>
          <path
            d="M4.6 3H2.8v10h1.8M11.4 3h1.8v10h-1.8"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M5.6 6.2h4.8M5.6 9.8h3.2"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'xml':
      return (
        <path
          d="M4.6 5.2 1.9 8l2.7 2.8M11.4 5.2 14.1 8l-2.7 2.8M9.4 4.2 6.6 11.8"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case 'env':
      return (
        <>
          <path
            d="M2.5 5.2h11M2.5 10.8h11"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
          <circle
            cx="10.2"
            cy="5.2"
            r="1.7"
            fill="currentColor"
            fillOpacity="0.24"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <circle
            cx="5.8"
            cy="10.8"
            r="1.7"
            fill="currentColor"
            fillOpacity="0.24"
            stroke="currentColor"
            strokeWidth="1.2"
          />
        </>
      );
    case 'lint':
      return (
        <>
          <path
            d="M8 2 9.4 6.6 14 8 9.4 9.4 8 14 6.6 9.4 2 8l4.6-1.4L8 2Z"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <circle cx="12.6" cy="3.4" r="0.9" fill="currentColor" />
        </>
      );
    case 'lock':
      return (
        <>
          <rect
            x="3.2"
            y="6.8"
            width="9.6"
            height="6.8"
            rx="1.6"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M5.3 6.8V5.1a2.7 2.7 0 0 1 5.4 0v1.7"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
          <circle cx="8" cy="10.1" r="0.95" fill="currentColor" />
        </>
      );
    case 'sql':
      return (
        <>
          <ellipse
            cx="8"
            cy="4.2"
            rx="4.9"
            ry="1.8"
            fill="currentColor"
            fillOpacity="0.2"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <path
            d="M3.1 4.2v7.6c0 1 2.2 1.8 4.9 1.8s4.9-.8 4.9-1.8V4.2M3.1 8c0 1 2.2 1.8 4.9 1.8s4.9-.8 4.9-1.8"
            stroke="currentColor"
            strokeWidth="1.2"
          />
        </>
      );
    case 'csv':
      return (
        <>
          <rect
            x="2.2"
            y="2.8"
            width="11.6"
            height="10.4"
            rx="1.5"
            fill="currentColor"
            fillOpacity="0.12"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <path
            d="M2.2 6h11.6v-1.7a1.5 1.5 0 0 0-1.5-1.5H3.7a1.5 1.5 0 0 0-1.5 1.5V6Z"
            fill="currentColor"
            fillOpacity="0.22"
          />
          <path d="M2.2 9.4h11.6M6 6v7.2M10 6v7.2" stroke="currentColor" strokeWidth="1.1" />
        </>
      );
    case 'markdown':
      return (
        <>
          <rect
            x="1.8"
            y="3.2"
            width="12.4"
            height="9.6"
            rx="1.7"
            fill="currentColor"
            fillOpacity="0.15"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M4.1 10.1V5.9l1.9 2.2 1.9-2.2v4.2M11 5.9v4.2m0 0-1.3-1.4M11 10.1l1.3-1.4"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'license':
      return (
        <>
          <circle
            cx="8"
            cy="6.1"
            r="3.6"
            fill="currentColor"
            fillOpacity="0.18"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M5.7 9.1 4.6 13.8 8 12.1l3.4 1.7-1.1-4.7"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'svg':
      return (
        <>
          <path
            d="M3.2 12.2C4.2 5.2 11.8 10.8 12.8 3.8"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
          <rect x="2" y="11" width="2.4" height="2.4" rx="0.4" fill="currentColor" />
          <rect x="11.6" y="2.6" width="2.4" height="2.4" rx="0.4" fill="currentColor" />
          <circle
            cx="8"
            cy="8"
            r="1.35"
            fill="currentColor"
            fillOpacity="0.3"
            stroke="currentColor"
            strokeWidth="1.1"
          />
        </>
      );
    case 'image':
      return (
        <>
          <rect
            x="2.1"
            y="2.6"
            width="11.8"
            height="10.8"
            rx="1.8"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <circle cx="5.4" cy="5.8" r="1.15" fill="currentColor" />
          <path
            d="m3.3 12 3.2-3.4 2.1 2 1.8-1.7 2.4 3.1"
            fill="currentColor"
            fillOpacity="0.22"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'media':
      return (
        <>
          <rect
            x="2"
            y="2.8"
            width="12"
            height="10.4"
            rx="2"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path d="M6.4 5.5 11 8l-4.6 2.5V5.5Z" fill="currentColor" />
        </>
      );
    case 'font':
      return (
        <>
          <path
            d="M3.4 12.8 7.5 3.2h1l4.1 9.6M5.1 9.6h5.8M2.5 12.8h2.6M10.9 12.8h2.6"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'pdf':
      return (
        <>
          <path
            d="M3.2 2.2h6.3l3.3 3.3v8.3H3.2V2.2Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M6.2 11.4c1.6-2.4 2-4.6 1.5-5-.6-.5-1.1 1 .2 2.9 1.2 1.6 2.7 1.8 2.9 1.1.2-.7-1.9-.6-4.6 1Z"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'archive':
      return (
        <>
          <rect
            x="2.6"
            y="2.4"
            width="10.8"
            height="11.2"
            rx="1.6"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M8 2.4v6.2M6.8 4.1h1.2M8 5.6h1.2M6.8 7.1h1.2"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
          <rect x="6.5" y="8.8" width="3" height="2.4" rx="0.6" fill="currentColor" />
        </>
      );
    case 'text':
      return (
        <>
          <path
            d="M3.2 2.2h6.3l3.3 3.3v8.3H3.2V2.2Z"
            fill="currentColor"
            fillOpacity="0.1"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M5.2 7.2h5.6M5.2 9.5h5.6M5.2 11.7h3.6"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        </>
      );
    case 'generic':
      return (
        <>
          <path
            d="M3.2 2.2h6.3l3.3 3.3v8.3H3.2V2.2Z"
            fill="currentColor"
            fillOpacity="0.08"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path
            d="M9.5 2.2v3.3h3.3"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinejoin="round"
          />
        </>
      );
  }
}
