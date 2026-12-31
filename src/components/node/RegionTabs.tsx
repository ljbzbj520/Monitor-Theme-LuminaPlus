import { useMemo } from "react";
import { Flag } from "@/components/ui/Flag";
import { useDragReorder } from "@/hooks/useDragReorder";
import { HOME_ALL_REGION, type HomeRegionOption } from "@/utils/homeNodes";

export function RegionTabs({
  regions,
  selectedRegion,
  onSelectRegion,
  onReorder,
}: {
  regions: HomeRegionOption[];
  selectedRegion: string;
  onSelectRegion: (region: string) => void;
  onReorder?: (codes: string[]) => void;
}) {
  const codes = useMemo(() => regions.map((region) => region.code), [regions]);
  const byCode = useMemo(
    () => new Map(regions.map((region) => [region.code, region])),
    [regions],
  );
  const { containerRef, order, draggingCode, itemRef, itemHandlers, shouldIgnoreClick } =
    useDragReorder({ codes, onReorder });

  return (
    <section className="home-region-bar" aria-label="地区筛选">
      <div
        ref={containerRef}
        className="home-region-chips"
        role="group"
        data-reordering={draggingCode ? "true" : undefined}
      >
        {order.map((code) => {
          const region = byCode.get(code);
          if (!region) return null;
          const active = selectedRegion === code;
          return (
            <button
              key={code}
              ref={itemRef(code)}
              type="button"
              className="home-region-chip"
              data-active={active ? "true" : "false"}
              data-dragging={draggingCode === code ? "true" : undefined}
              aria-pressed={active}
              {...itemHandlers(code)}
              onClick={() => {
                if (shouldIgnoreClick()) return;
                onSelectRegion(active ? HOME_ALL_REGION : code);
              }}
              title={code}
            >
              <Flag region={code} size={14} />
              <span className="home-region-chip-code">{code}</span>
              <span className="home-region-chip-count">{region.count}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
