/**
 * Calm initialization placeholder shown while the library store hydrates
 * from IndexedDB, so pages never flash their empty state during startup
 * (Phase 8C). Uses existing surface tokens; the pulse animation is killed
 * by the global reduced-motion rule, leaving static blocks.
 */
export function PageSkeleton({ rows = 5, tiles = 0 }: { rows?: number; tiles?: number }) {
  return (
    <div role="status" aria-label="Loading your library" className="space-y-6">
      {tiles > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {Array.from({ length: tiles }).map((_, index) => (
            <div key={index} className="aspect-square animate-pulse skeleton-shimmer rounded-tile bg-surface-hover" />
          ))}
        </div>
      )}
      <div className="space-y-2">
        {Array.from({ length: rows }).map((_, index) => (
          <div key={index} className="h-14 animate-pulse skeleton-shimmer rounded-lg bg-surface-hover" />
        ))}
      </div>
    </div>
  );
}
