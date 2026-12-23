// Small inline icons for the Carwash sign-in (no icon library in this app).
function Svg({ children }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}
export function ArrowIcon() { return <Svg><path d="M5 12h14M13 6l6 6-6 6" /></Svg>; }
export function DropIcon() { return <Svg><path d="M2 8c3-3 5 3 8 0s5 3 8 0 3 0 4 0M2 15c3-3 5 3 8 0s5 3 8 0 3 0 4 0" /></Svg>; }
export function LockIcon() { return <Svg><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></Svg>; }
export function KeyIcon() { return <Svg><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M16 7l3 3" /></Svg>; }
export function EyeIcon({ off }) {
  return <Svg><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />{off ? <path d="M3 3l18 18" /> : null}</Svg>;
}
