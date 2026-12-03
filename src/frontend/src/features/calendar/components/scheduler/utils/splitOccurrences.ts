import type { IcsEvent } from "ts-ics";

import type { CalDavService } from "../../../services/dav/CalDavService";

const YEAR_MS = 366 * 24 * 60 * 60 * 1000;
const EPOCH = 0;
const END_OF_TIME = new Date(Date.UTC(2200, 0, 1));

/**
 * Give a range that holds all the occurrences of the series, also the ones
 * that an override moves to an earlier date. It starts in 1970, or one
 * year before an older series.
 */
const rangeOf = (sourceEvent: IcsEvent) => ({
  start: new Date(Math.min(EPOCH, sourceEvent.start.date.getTime() - YEAR_MS)),
  end: END_OF_TIME,
});

/**
 * Give the occurrences that splitSeries needs: all the dates of a series
 * with COUNT, as the server expands them. A series without COUNT needs
 * none, so this makes no request.
 */
export const fetchSplitOccurrences = async (
  caldavService: CalDavService,
  eventUrl: string,
  sourceEvent: IcsEvent,
): Promise<Date[] | undefined> => {
  if (!sourceEvent.recurrenceRule?.count) return undefined;

  const result = await caldavService.fetchOccurrenceDates(
    eventUrl,
    sourceEvent.uid,
    rangeOf(sourceEvent),
  );
  if (!result.success || !result.data) {
    throw new Error(result.error || "Failed to expand series");
  }
  return result.data;
};
