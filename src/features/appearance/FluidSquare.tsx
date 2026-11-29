import { memo, type CSSProperties } from "react";
export interface FluidSquareProps {
  /** dua warna hasil ekstraksi cover (caller yang mengekstrak). */
  color1: string;
  color2: string;
  className?: string;
  style?: CSSProperties;
}

/**
 * Kotak 32px berisi 3 blob warna cover (blur 4-5px). Animasi pause
 * sampai hover (.group) — lihat .fluid-* di visual-system.css.
 */
export const FluidSquare = memo(function FluidSquare({
  color1,
  color2,
  className = "",
  style,
}: FluidSquareProps) {
  return (
    <div className={`fluid-square ${className}`} style={style}>
      <div className="fluid-base" style={{ backgroundColor: color1 }} />
      <div
        className="fluid-blob-br"
        style={{ backgroundColor: color2 }}
      />
      <div
        className="fluid-blob-center"
        style={{ backgroundColor: color2 }}
      />
      <div
        className="fluid-blob-tl"
        style={{ backgroundColor: color1 }}
      />
    </div>
  );
});
