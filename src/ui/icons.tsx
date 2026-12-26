import type { ReactNode } from 'react';

const icon = (path: ReactNode) =>
  function Icon({ size = 19 }: { size?: number }) {
    return (
      <svg
        width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      >
        {path}
      </svg>
    );
  };

export const Undo = icon(<path d="M8 5 4 9l4 4M4 9h9.5a5.5 5.5 0 0 1 0 11H9" />);
export const Redo = icon(<path d="m16 5 4 4-4 4m4-4h-9.5a5.5 5.5 0 0 0 0 11H15" />);
export const Clear = icon(<path d="M6 3h8l4 4v14H6zM14 3v4h4M10 12l4 4m0-4-4 4" />);
export const Snow = icon(
  <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.8 4.6 12 6.8l2.2-2.2M9.8 19.4l2.2-2.2 2.2 2.2M4 11l3-.8-.8-3M20 13l-3 .8.8 3M20 11l-3-.8.8-3M4 13l3 .8-.8 3" />,
);
export const Play = icon(<path d="M8 5.5v13l10.5-6.5z" />);
export const Record = icon(<><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3.5" fill="currentColor" /></>);
export const Stop = icon(<rect x="7" y="7" width="10" height="10" rx="1" />);
export const Share = icon(<path d="M12 15V4m-4 4 4-4 4 4M5 13v6h14v-6" />);
export const Gallery = icon(<path d="M5 3v18M19 3v18M5 6h14M5 18h14M9 10h6M9 14h4" />);
export const SoundOn = icon(<path d="M4 10v4h3.5L12 18V6L7.5 10zM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" />);
export const SoundOff = icon(<path d="M4 10v4h3.5L12 18V6L7.5 10zM16 10l4 4m0-4-4 4" />);
export const Close = icon(<path d="m6 6 12 12M18 6 6 18" />);
export const Fold = icon(<path d="m9 6 6 6-6 6" />);
export const Trash = icon(<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />);
export const Drop = icon(<path d="M12 4s6 6.6 6 10.5a6 6 0 0 1-12 0C6 10.6 12 4 12 4z" />);
