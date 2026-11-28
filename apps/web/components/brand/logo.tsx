import { useId } from "react";
import { cn } from "../ui";

/**
 * The ModelXpert mark: an M whose middle strokes cross into an X.
 * Two variants cross; the one that goes over lands on the green result dot (the winner).
 * Source artwork: design/logo/modelxpert-mark.svg (keep the two in sync).
 */
export function LogoMark({ size = 32, className, title }: { size?: number; className?: string; title?: string }) {
  const id = useId().replace(/:/g, "");
  const bg = `mxbg${id}`, shine = `mxsh${id}`;
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" role={title ? "img" : undefined} aria-label={title}
      aria-hidden={title ? undefined : true} className={cn("flex-none", className)}>
      <defs>
        <linearGradient id={bg} x1="4" y1="2" x2="44" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#9a7bff" /><stop offset=".55" stopColor="#6d63f2" /><stop offset="1" stopColor="#3f8cff" />
        </linearGradient>
        <linearGradient id={shine} x1="24" y1="0" x2="24" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff" stopOpacity=".2" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="12" fill={`url(#${bg})`} />
      <rect width="48" height="48" rx="12" fill={`url(#${shine})`} />
      <g strokeLinecap="round" strokeWidth="4.2">
        <path d="M11 35V13M37 35V13" stroke="#fff" />
        <path d="M37 13 18 32" stroke="#fff" />
        <path d="M20 22 28.5 30.5" stroke={`url(#${bg})`} strokeWidth="7.6" />
        <path d="M11 13 30 32" stroke="#fff" />
      </g>
      <circle cx="30" cy="32" r="3.7" fill="#34d3a8" stroke="#fff" strokeWidth="2" />
    </svg>
  );
}

/** "ModelXpert" with the X picked out in the brand gradient. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("font-semibold tracking-tight", className)}>
      Model<span className="bg-gradient-to-br from-[#9a7bff] to-[#3f8cff] bg-clip-text font-bold text-transparent">X</span>pert
    </span>
  );
}

export function Logo({ size = 32, className, textClassName }: { size?: number; className?: string; textClassName?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <LogoMark size={size} />
      <Wordmark className={textClassName} />
    </span>
  );
}
