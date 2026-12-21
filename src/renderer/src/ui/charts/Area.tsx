import { LineChart } from './Line';
import type { ChartData } from './scale';

/** Lines with a soft fill down to 0; series overlap (they are not stacked) and a null value breaks the area. */
export function Area(p: ChartData) {
  return <LineChart {...p} fill />;
}
