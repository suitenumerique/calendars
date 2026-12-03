import type { CalDavCalendar } from "../services/dav/types/caldav-service";
import { compareCalendarGroups } from "./calendar-ownership";

/**
 * Compare by saved `calendar-order`, with a missing order last. Break
 * ties by group, then by name, then by URL. The URL keeps the order of
 * two calendars with the same name when the user hides one of them.
 */
const compareCalendars = (a: CalDavCalendar, b: CalDavCalendar): number => {
  const ao = a.order ?? Number.POSITIVE_INFINITY;
  const bo = b.order ?? Number.POSITIVE_INFINITY;
  if (ao !== bo) return ao - bo;
  return (
    compareCalendarGroups(a, b) ||
    a.displayName.localeCompare(b.displayName) ||
    a.url.localeCompare(b.url)
  );
};

export const sortCalendars = (calendars: CalDavCalendar[]): CalDavCalendar[] =>
  [...calendars].sort(compareCalendars);

/**
 * The calendar for a new event. It is the first calendar that is visible
 * and writable. If no visible calendar is writable, it is the first
 * writable calendar. If all calendars are read-only, it is the first one.
 * The list must be in display order. An empty list gives undefined.
 */
export const getDefaultCalendar = (
  calendars: CalDavCalendar[],
  visibleCalendarUrls: Set<string>,
): CalDavCalendar | undefined =>
  calendars.find((calendar) => !calendar.readOnly && visibleCalendarUrls.has(calendar.url)) ??
  calendars.find((calendar) => !calendar.readOnly) ??
  calendars[0];
