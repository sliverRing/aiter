import type { ReactNode } from 'react';

import type { DbTableIconKind } from './dbTableResolver';

export function renderDbTableGlyphA(kind: DbTableIconKind): ReactNode | null {
  switch (kind) {
    case 'view':
      return (
        <>
          <path
            d="M1.6 8s2.4-4.2 6.4-4.2S14.4 8 14.4 8s-2.4 4.2-6.4 4.2S1.6 8 1.6 8Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <circle cx="8" cy="8" r="1.8" stroke="currentColor" strokeWidth="1.25" />
        </>
      );
    case 'relation':
      return (
        <>
          <rect
            x="1.8"
            y="2.2"
            width="4.2"
            height="4.2"
            rx="1"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <rect
            x="10"
            y="9.6"
            width="4.2"
            height="4.2"
            rx="1"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <circle cx="12.1" cy="4.3" r="1.5" stroke="currentColor" strokeWidth="1.2" />
          <path
            d="M6 4.3h4.6M8 4.3v7.4h2"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'auth':
      return (
        <>
          <path
            d="M8 1.8 13.1 3.7v3.8c0 3.2-2.1 5.4-5.1 6.7-3-1.3-5.1-3.5-5.1-6.7V3.7L8 1.8Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <circle cx="8" cy="7.1" r="1.15" stroke="currentColor" strokeWidth="1.2" />
          <path d="M8 8.3v2.1" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        </>
      );
    case 'user':
      return (
        <>
          <circle
            cx="8"
            cy="5.1"
            r="2.4"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M3.1 13.6c0-2.4 2.1-4 4.9-4s4.9 1.6 4.9 4"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'org':
      return (
        <>
          <rect
            x="2.2"
            y="3.2"
            width="6.4"
            height="10.4"
            rx="1"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M8.6 6.8h5.2v6.8H8.6M4.4 6h2M4.4 8.6h2M10.4 9.4h1.6"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case 'alarm':
      return (
        <>
          <path
            d="M4.4 9.8V7.2a3.6 3.6 0 0 1 7.2 0v2.6"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M2.8 9.8h10.4M6 12.4h4M8 1.8v1M2.8 4.2l.8.7M13.2 4.2l-.8.7"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'iot_device':
      return (
        <>
          <rect
            x="4.2"
            y="4.2"
            width="7.6"
            height="7.6"
            rx="1.4"
            fill="currentColor"
            fillOpacity="0.15"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <rect x="6.4" y="6.4" width="3.2" height="3.2" rx="0.5" fill="currentColor" />
          <path
            d="M6.2 2.2v2M9.8 2.2v2M6.2 11.8v2M9.8 11.8v2M2.2 6.2h2M2.2 9.8h2M11.8 6.2h2M11.8 9.8h2"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </>
      );
    case 'vehicle':
      return (
        <>
          <path
            d="M2.1 9.1 3.5 5.3a1.2 1.2 0 0 1 1.1-.8h6.8a1.2 1.2 0 0 1 1.1.8l1.4 3.8v2.5H2.1V9.1Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <circle cx="4.8" cy="12" r="1.4" stroke="currentColor" strokeWidth="1.25" />
          <circle cx="11.2" cy="12" r="1.4" stroke="currentColor" strokeWidth="1.25" />
        </>
      );
    case 'location':
      return (
        <>
          <path
            d="M8 13.8s4.2-3.6 4.2-7a4.2 4.2 0 1 0-8.4 0c0 3.4 4.2 7 4.2 7Z"
            fill="currentColor"
            fillOpacity="0.15"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <circle cx="8" cy="6.6" r="1.4" fill="currentColor" />
        </>
      );
    case 'project':
      return (
        <>
          <rect
            x="2"
            y="4.6"
            width="12"
            height="8.8"
            rx="1.5"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M5.6 4.6V3.3a1 1 0 0 1 1-1h2.8a1 1 0 0 1 1 1v1.3M2 8.4h12"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'finance':
      return (
        <>
          <rect
            x="1.8"
            y="3.6"
            width="12.4"
            height="8.8"
            rx="1.6"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
          />
          <path
            d="M1.8 6.6h12.4M4.2 9.8h2.6M10.8 9.8h1.2"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    case 'commerce':
      return (
        <>
          <path
            d="M3.2 5.4h9.6l-.8 7.8a1.2 1.2 0 0 1-1.2 1H5.2a1.2 1.2 0 0 1-1.2-1l-.8-7.8Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M5.7 5.4V4.2a2.3 2.3 0 0 1 4.6 0v1.2"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </>
      );
    default:
      return null;
  }
}
