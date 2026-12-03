import {
  getEventEnd,
  type IcsAttendee,
  type IcsDateObject,
  type IcsEvent,
  type IcsRecurrenceRule,
} from "ts-ics";

import { fromWallClock, toWallClock } from "./timezone";

const emailsOf = (attendees: IcsAttendee[] | undefined): Set<string> =>
  new Set(attendees?.map((a) => a.email.toLowerCase()));

/**
 * Give each attendee that `source` lists the PARTSTAT that `source` has.
 * The other attendees keep their PARTSTAT.
 */
export const withPartstatsFrom = (
  attendees: IcsAttendee[] | undefined,
  source: IcsEvent,
): IcsAttendee[] | undefined =>
  attendees?.map((a) => {
    const email = a.email.toLowerCase();
    const known = source.attendees?.find((s) => s.email.toLowerCase() === email);
    return known ? { ...a, partstat: known.partstat } : a;
  });

/**
 * Apply to an override the attendee change from `oldMaster` to
 * `newMaster`. Remove the attendees that the new master removes. Add the
 * attendees that the new master adds, except to a cancelled override.
 */
const withSeriesAttendeeChange = (
  override: IcsEvent,
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
): IcsEvent => {
  const before = emailsOf(oldMaster.attendees);
  const after = emailsOf(newMaster.attendees);
  const present = emailsOf(override.attendees);

  const kept = (override.attendees ?? []).filter((a) => {
    const email = a.email.toLowerCase();
    return !before.has(email) || after.has(email);
  });
  const added =
    override.status === "CANCELLED"
      ? []
      : (newMaster.attendees ?? []).filter((a) => {
          const email = a.email.toLowerCase();
          return !before.has(email) && !present.has(email);
        });

  const attendees = [...kept, ...added];
  return { ...override, attendees: attendees.length > 0 ? attendees : undefined };
};

const DETAILS = ["summary", "location", "description", "url", "class", "timeTransparent"] as const;

type Detail = (typeof DETAILS)[number];

/** The value that a missing detail has in RFC 5545. */
const DEFAULTS: Partial<Record<Detail, string>> = { class: "PUBLIC", timeTransparent: "OPAQUE" };

const detailOf = (event: IcsEvent, key: Detail) => event[key] ?? DEFAULTS[key];

/**
 * Give the edited details of `newMaster` for each detail that `override`
 * inherits from `oldMaster`. The override keeps its own details.
 */
const inheritedDetails = (
  override: IcsEvent,
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
): Partial<Pick<IcsEvent, Detail>> =>
  Object.fromEntries(
    DETAILS.filter((key) => detailOf(override, key) === detailOf(oldMaster, key)).map((key) => [
      key,
      newMaster[key],
    ]),
  );

/**
 * Apply to an override the change from `oldMaster` to `newMaster`: the
 * attendee change, and the details that the override inherits.
 */
export const withSeriesChange = (
  override: IcsEvent,
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
): IcsEvent => ({
  ...withSeriesAttendeeChange(override, oldMaster, newMaster),
  ...inheritedDetails(override, oldMaster, newMaster),
});

/** The VEVENTs of a new series: the master and its overrides. */
export interface SplitSeries {
  master: IcsEvent;
  overrides: IcsEvent[];
}

/**
 * Give the wall-clock time of a date in the timezone ("fake UTC"). A
 * date, or no timezone, keeps the value.
 */
const wallClock = (value: IcsDateObject, timezone: string | undefined): Date => {
  if (!timezone || value.type === "DATE") return value.date;
  if (value.local?.timezone === timezone) return value.local.date;
  return toWallClock(value.date, timezone);
};

/**
 * Give the duration of an event. A DTEND gives a wall-clock duration, so
 * a date over a DST change compares well. No DTEND and no DURATION gives
 * undefined.
 */
const durationOf = (event: IcsEvent, zone: string | undefined): number | undefined => {
  if (event.end) {
    return wallClock(event.end, zone).getTime() - wallClock(event.start, zone).getTime();
  }
  if (!event.duration) return undefined;
  return getEventEnd(event).getTime() - event.start.date.getTime();
};

/**
 * Give the parts of a rule that place its dates, in a stable order. The
 * bounds (COUNT and UNTIL) and the default interval are left out.
 */
const patternOf = (rule: IcsRecurrenceRule): [string, unknown][] => {
  const { count: _count, until: _until, ...parts } = rule;
  return Object.entries({ ...parts, interval: parts.interval ?? 1 })
    .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0))
    .sort(([a], [b]) => a.localeCompare(b));
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Give the number of calendar days from `from` to `to`, two wall-clock times. */
const daysBetween = (from: Date, to: Date): number =>
  Math.floor(to.getTime() / DAY_MS) - Math.floor(from.getTime() / DAY_MS);

/**
 * Tell if a fixed offset from `from` to `to` maps each date of the old
 * rule to the date at the same position in the new rule. The rules must
 * match. Then any rule keeps its positions when the edit keeps the day.
 * A daily or weekly rule keeps them when the edit moves whole weeks, as
 * the weekdays stay the same. With no BY parts, the day comes from the
 * start, so any move keeps them.
 */
const offsetKeepsPositions = (
  oldRule: IcsRecurrenceRule | undefined,
  newRule: IcsRecurrenceRule | undefined,
  from: Date,
  to: Date,
): boolean => {
  if (!oldRule || !newRule) return false;
  const pattern = patternOf(oldRule);
  if (JSON.stringify(pattern) !== JSON.stringify(patternOf(newRule))) return false;
  const days = daysBetween(from, to);
  if (days === 0) return true;
  if (oldRule.frequency !== "DAILY" && oldRule.frequency !== "WEEKLY") return false;
  const byParts = pattern
    .map(([key]) => key)
    .filter((key) => !["frequency", "interval", "workweekStart"].includes(key));
  if (byParts.length === 0) return true;
  return days % 7 === 0 && byParts.every((key) => key === "byDay");
};

/** Give a date at the wall-clock time, in the format of the start of the master. */
const atWallClock = (master: IcsEvent, wall: Date): IcsDateObject => ({
  date: wall,
  type: master.start.type,
  local: master.start.local && { ...master.start.local, date: wall },
});

/**
 * Give the rule of the new series. A rule with COUNT ends with UNTIL on
 * the last of the `remaining` dates, moved by `shift`. When the move does
 * not keep the positions, the rule keeps a COUNT of the remaining dates.
 * An UNTIL with a time is in UTC, as RFC 5545 requires with a TZID.
 */
const boundedRule = (
  newMaster: IcsEvent,
  remaining: IcsDateObject[] | undefined,
  keepsPositions: boolean,
  shift: (value: IcsDateObject) => IcsDateObject,
): IcsRecurrenceRule | undefined => {
  const rule = newMaster.recurrenceRule;
  if (!rule?.count || !remaining?.length) return rule;
  if (!keepsPositions) return { ...rule, count: remaining.length };

  const last = remaining.reduce((a, b) => (b.date > a.date ? b : a));
  const end = shift(last);
  const timezone = end.local?.timezone;
  const date = end.type === "DATE" || !timezone ? end.date : fromWallClock(end.date, timezone);
  return { ...rule, count: undefined, until: { type: end.type, date } };
};

/**
 * Build the new series of a "this and future" edit.
 *
 * `newMaster` is the edited occurrence, with the UID and the RRULE of the
 * new series. `cutoff` is the original time of the edited occurrence, as
 * wall-clock time in the timezone of `oldMaster`, or of the edit when
 * `oldMaster` has no timezone.
 *
 * The attendees keep the PARTSTAT of the old master, not the answer for
 * one date. The overrides and EXDATEs after the cutoff move to the new
 * series. Their RECURRENCE-ID moves with the new start. They are dropped
 * when this move does not give the matching date of the new rule (see
 * offsetKeepsPositions), or gives a date after its UNTIL. An override
 * that does not move its date moves with the new start too. The
 * overrides get the attendee change and the organizer of the edit. They
 * get the edited title, location, description, video link, visibility
 * and availability where they inherit the old ones. An answer for the
 * edited occurrence stays on the first date of the new series.
 *
 * A rule with COUNT needs `occurrences`, the instants of the dates of the
 * old series as the server expands them. The new series ends on the last
 * of these dates, moved with the new start. When the move does not keep
 * the positions, the new series gets a COUNT of the dates from the
 * cutoff instead. So the user sees the same number of dates.
 */
export const splitSeries = (
  source: IcsEvent[],
  oldMaster: IcsEvent,
  newMaster: IcsEvent,
  cutoff: Date,
  occurrences?: Date[],
): SplitSeries => {
  // `zone` is the timezone of the old dates. With no TZID, they are in
  // UTC, and the cutoff (in the timezone of the edit) moves to UTC too.
  const zone = oldMaster.start.local?.timezone;
  const editZone =
    newMaster.start.local?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const allDay = oldMaster.start.type === "DATE";
  const cutoffInZone = zone || allDay ? cutoff : fromWallClock(cutoff, editZone);
  const newStart = newMaster.start.local?.date ?? newMaster.start.date;
  const fromCutoff = (value: IcsDateObject): number =>
    wallClock(value, zone).getTime() - cutoffInZone.getTime();
  const keepsPositions = offsetKeepsPositions(
    oldMaster.recurrenceRule,
    newMaster.recurrenceRule,
    cutoff,
    newStart,
  );
  const shift = (value: IcsDateObject): IcsDateObject =>
    atWallClock(newMaster, new Date(newStart.getTime() + fromCutoff(value)));
  const recurrenceRule = boundedRule(
    newMaster,
    occurrences
      ?.map((date): IcsDateObject => ({ date, type: oldMaster.start.type }))
      .filter((value) => fromCutoff(value) >= 0),
    keepsPositions,
    shift,
  );
  const until = recurrenceRule?.until;
  const untilWall = until && wallClock(until, newMaster.start.local?.timezone);
  const untilEnd = untilWall && untilWall.getTime() + (until.type === "DATE" ? DAY_MS : 1);
  /** Tell if a date after the cutoff moves to a date of the new series. */
  const movesToNewSeries = (value: IcsDateObject): boolean =>
    keepsPositions &&
    fromCutoff(value) > 0 &&
    (untilEnd === undefined || shift(value).date.getTime() < untilEnd);

  const exceptionDates = oldMaster.exceptionDates?.filter(movesToNewSeries).map(shift);
  const master: IcsEvent = {
    ...newMaster,
    recurrenceRule,
    attendees: withPartstatsFrom(newMaster.attendees, oldMaster),
    exceptionDates: exceptionDates?.length ? exceptionDates : undefined,
  };

  const overrides = source.filter((e) => e.uid === oldMaster.uid && e.recurrenceId);
  const moveOverride = (override: IcsEvent): IcsEvent => {
    const recurrenceId = override.recurrenceId!;
    const carried = {
      ...withSeriesChange(override, oldMaster, master),
      // SabreDAV refuses a series whose components have other organizers.
      organizer: master.organizer ?? override.organizer,
      uid: master.uid,
      recurrenceId: { ...recurrenceId, value: shift(recurrenceId.value) },
    };
    const ownTime = fromCutoff(override.start) !== fromCutoff(recurrenceId.value);
    if (ownTime) return carried;
    const start = shift(override.start);
    // An override with the duration of the old master takes the new one.
    if (durationOf(override, zone) !== durationOf(oldMaster, zone)) {
      return { ...carried, start, ...(override.end && { end: shift(override.end) }) } as IcsEvent;
    }
    if (newMaster.duration) {
      return { ...carried, start, end: undefined, duration: newMaster.duration } as IcsEvent;
    }
    const newDuration = durationOf(newMaster, newMaster.start.local?.timezone);
    if (newDuration === undefined) return { ...carried, start } as IcsEvent;
    const end = atWallClock(newMaster, new Date(start.date.getTime() + newDuration));
    return { ...carried, start, end, duration: undefined } as IcsEvent;
  };
  const moved = overrides.filter((e) => movesToNewSeries(e.recurrenceId!.value)).map(moveOverride);

  const edited = overrides.find((e) => fromCutoff(e.recurrenceId!.value) === 0);
  const answers = edited && withPartstatsFrom(master.attendees, edited);
  const answered = answers?.some((a, i) => a.partstat !== master.attendees?.[i].partstat);
  if (!answered) return { master, overrides: moved };

  const first: IcsEvent = {
    ...master,
    recurrenceRule: undefined,
    exceptionDates: undefined,
    recurrenceId: { value: atWallClock(master, newStart) },
    attendees: answers,
  };
  return { master, overrides: [first, ...moved] };
};
