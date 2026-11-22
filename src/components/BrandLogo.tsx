import "./BrandLogo.css";

/**
 * Official Gmusic brand asset (transparent PNGs derived from the supplied
 * logo; never approximate it with CSS or icon-library substitutes). The
 * white-detail variant is the default for dark surfaces; the light theme
 * swaps to the dark-ink variant so the wordmark and folder keep contrast.
 */
export function BrandLogo({ variant = "full", className }: { variant?: "full" | "mark"; className?: string }) {
  const base = variant === "mark" ? "/brand/logo-mark" : "/brand/logo-full";
  return (
    <span className={`brand-logo brand-logo--${variant}${className ? ` ${className}` : ""}`} aria-hidden="true">
      <img src={`${base}.png`} alt="" className="brand-logo__img brand-logo__img--dark" draggable={false} />
      <img src={`${base}-light.png`} alt="" className="brand-logo__img brand-logo__img--light" draggable={false} />
    </span>
  );
}
