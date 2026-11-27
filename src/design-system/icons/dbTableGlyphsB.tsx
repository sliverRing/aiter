import type { ReactNode } from 'react';

import type { DbTableIconKind } from './dbTableResolver';

export function renderDbTableGlyphB(kind: DbTableIconKind): ReactNode | null {
  switch (kind) {
    case 'schedule':
      return (
        <>
          <rect
            x="2.2"
            y="3.2"
            width="11.6"
            height="10.4"
            rx="1.5"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M5.2 1.8v2.4M10.8 1.8v2.4M2.2 6.4h11.6M5.8 9.8l1.4 1.4 3-3"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'message':
      return (
        <>
          <path
            d="M2.6 3.2h10.8a1.2 1.2 0 0 1 1.2 1.2v5.8a1.2 1.2 0 0 1-1.2 1.2H6.4l-2.8 2.4v-2.4H2.6a1.2 1.2 0 0 1-1.2-1.2V4.4a1.2 1.2 0 0 1 1.2-1.2Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M5 6.4h6M5 8.6h3.8"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'content':
      return (
        <>
          <path
            d="M3.4 2.2h6.2l3 3v8.6a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M9.4 2.2v3.2h3.2M5 8.2h5M5 10.6h3.6"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'media':
      return (
        <>
          <rect
            x="2.2"
            y="2.6"
            width="11.6"
            height="10.8"
            rx="1.6"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <circle cx="5.6" cy="5.8" r="1.1" fill="currentColor" />
          <path
            d="m2.8 12.2 3.2-3.2 2.2 2.2 2.2-2.6 2.8 3.6"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'log_event':
      return (
        <>
          <rect
            x="2"
            y="2.4"
            width="12"
            height="11.2"
            rx="1.8"
            fill="currentColor"
            fillOpacity="0.12"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M3.6 8h2l1.3-2.8 1.9 5.6 1.3-2.8h2.3"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'analytics':
      return (
        <>
          <path
            d="M2.2 13.4h11.6M4.4 13.4V9M8 13.4V5.8M11.6 13.4V3.4"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </>
      );
    case 'config':
      return (
        <>
          <path
            d="M2.4 4.8h11.2M2.4 8h11.2M2.4 11.2h11.2"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <circle cx="5.6" cy="4.8" r="1.35" fill="currentColor" />
          <circle cx="10.6" cy="8" r="1.35" fill="currentColor" />
          <circle cx="6.8" cy="11.2" r="1.35" fill="currentColor" />
        </>
      );
    case 'tag_category':
      return (
        <>
          <path
            d="M2.4 2.4h5.1l6.1 6.1a1.2 1.2 0 0 1 0 1.7l-3.4 3.4a1.2 1.2 0 0 1-1.7 0L2.4 7.5V2.4Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <circle cx="5.3" cy="5.3" r="1" fill="currentColor" />
        </>
      );
    case 'ai_vector':
      return (
        <>
          <path
            d="M8 1.8 9.5 6.5 14.2 8 9.5 9.5 8 14.2 6.5 9.5 1.8 8 6.5 6.5 8 1.8Z"
            fill="currentColor"
            fillOpacity="0.15"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <circle cx="12.6" cy="3.4" r="0.9" fill="currentColor" />
        </>
      );
    case 'migration_sys':
      return (
        <path
          d="M3.2 5.2h8.6M9.6 3l2.4 2.2-2.4 2.2M12.8 10.8H4.2M6.4 8.6 4 10.8 6.4 13"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case 'archive_partition':
      return (
        <>
          <rect
            x="2"
            y="2.6"
            width="12"
            height="3"
            rx="0.8"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M3 5.6v7a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-7M6.4 8.6h3.2"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    default:
      return (
        <>
          <rect
            x="2.2"
            y="2.6"
            width="11.6"
            height="10.8"
            rx="1.5"
            fill="currentColor"
            fillOpacity="0.12"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path d="M2.2 6h11.6M6.2 6v7.4" stroke="currentColor" strokeWidth="1.2" />
        </>
      );
  }
}
