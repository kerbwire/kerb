import { filterAndSortTape, filterTapeGap, searchTape, type AfterHoursTape } from './afterHoursModel';
import type { TapeSettings } from './tapeViewStore';

export type TapeSource = { markets: AfterHoursTape; saved: AfterHoursTape };

// The active table, its CSV and saved previews share the same selection pipeline.
export function tapeSelection(source: TapeSource, settings: TapeSettings) {
  const tape = settings.savedOnly ? source.saved : source.markets;
  const ranked = filterAndSortTape(tape.rows, settings.filter);
  const visibleRows = filterTapeGap(searchTape(ranked, settings.search), settings.minimumGap);
  return { tape, ranked, visibleRows };
}

export function viewMatches(source: TapeSource, settings: TapeSettings) {
  const { visibleRows } = tapeSelection(source, settings);
  const tickers = visibleRows.slice(0, 3).map(row => row.ticker);
  return {
    tickers, count: visibleRows.length, more: visibleRows.length - tickers.length,
    missing: visibleRows.filter(row => row.bestBuyPerShare === null).length,
  };
}
