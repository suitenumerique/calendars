import type { IcsEvent } from "ts-ics";

import type { CalDavService } from "../../../services/dav/CalDavService";
import { cutoffInstant, type RecurrencePositions } from "../../../services/dav/helpers/series";

/**
 * Give the positions that splitSeries needs: the positions of a rule with
 * COUNT around the cutoff, as the server counts them. A rule without
 * COUNT needs none, so this makes no request.
 */
export const fetchSplitPositions = async (
  caldavService: CalDavService,
  eventUrl: string,
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
  cutoff: Date,
): Promise<RecurrencePositions | undefined> => {
  if (!oldMaster.recurrenceRule?.count) return undefined;

  const result = await caldavService.fetchRecurrencePositions(eventUrl, {
    type: oldMaster.start.type,
    date: cutoffInstant(oldMaster, newMaster, cutoff),
  });
  if (!result.success || !result.data) {
    throw new Error(result.error || "Failed to count the positions");
  }
  return result.data;
};
