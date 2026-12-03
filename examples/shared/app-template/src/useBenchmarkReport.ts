import { useEffect } from 'react';
import { markInteractive } from './metrics';

/**
 * SPA: call from the component that makes a route usable (after its data has
 * rendered). Effects run after React commits and wires its event delegation,
 * so this is when the page first responds to input. Pass null to opt out (Astro
 * islands: the page script reports once every island has hydrated).
 */
export function useBenchmarkReport(variant: string | null | undefined): void {
  useEffect(() => {
    if (variant) markInteractive(variant, performance.now());
  }, [variant]);
}
