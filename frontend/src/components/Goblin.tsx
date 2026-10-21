/** MenuGoblin's original mascot: a small green goblin in a chef's hat. */
export default function Goblin({ className = "", mood = "happy" }: { className?: string; mood?: "happy" | "think" }) {
  return (
    <svg viewBox="0 0 120 120" className={className} aria-hidden="true">
      {/* hat */}
      <path d="M34 40c-8-2-12-10-8-17 4-6 12-7 17-3 2-8 10-12 17-11 7 1 12 7 12 13 6-4 14-2 17 4 4 7-1 15-9 16l-2 8H36z" fill="#fffcf6" stroke="#2b2116" strokeWidth="3" strokeLinejoin="round" />
      <rect x="36" y="44" width="48" height="8" rx="3" fill="#fffcf6" stroke="#2b2116" strokeWidth="3" />
      {/* ears */}
      <path d="M26 66 6 56c4 12 10 20 22 22z" fill="#5cbf7f" stroke="#2b2116" strokeWidth="3" strokeLinejoin="round" />
      <path d="m94 66 20-10c-4 12-10 20-22 22z" fill="#5cbf7f" stroke="#2b2116" strokeWidth="3" strokeLinejoin="round" />
      {/* face */}
      <ellipse cx="60" cy="76" rx="35" ry="30" fill="#6fcf8f" stroke="#2b2116" strokeWidth="3" />
      <ellipse cx="44" cy="84" rx="6" ry="4" fill="#f0832a" opacity=".35" />
      <ellipse cx="76" cy="84" rx="6" ry="4" fill="#f0832a" opacity=".35" />
      {mood === "happy" ? (
        <>
          <circle cx="47" cy="72" r="5" fill="#2b2116" />
          <circle cx="73" cy="72" r="5" fill="#2b2116" />
          <circle cx="48.5" cy="70.5" r="1.6" fill="#fff" />
          <circle cx="74.5" cy="70.5" r="1.6" fill="#fff" />
          <path d="M48 88c6 7 18 7 24 0" fill="none" stroke="#2b2116" strokeWidth="3" strokeLinecap="round" />
          <path d="m54 91 2 4 2-4" fill="#fffcf6" stroke="#2b2116" strokeWidth="1.5" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <path d="M42 72h10M68 72h10" stroke="#2b2116" strokeWidth="3.5" strokeLinecap="round" />
          <path d="M52 90c5-3 11-3 16 0" fill="none" stroke="#2b2116" strokeWidth="3" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}
