import { extendByRecurrenceRule, type IcsEvent, type IcsRecurrenceRule } from "ts-ics";

import type { CalDavService } from "../../../services/dav/CalDavService";
import { toWallClock } from "../../../services/dav/helpers/timezone";

const YEAR_MS = 366 * 24 * 60 * 60 * 1000;
const EPOCH = 0;
const END_OF_TIME = new Date(Date.UTC(2200, 0, 1));
const BROWSER_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

const fakeUtcToLocal = (d: Date): Date =>
  new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
  );

const localToFakeUtc = (d: Date): Date =>
  new Date(
    Date.UTC(
      d.getFullYear(),
      d.getMonth(),
      d.getDate(),
      d.getHours(),
      d.getMinutes(),
      d.getSeconds(),
    ),
  );

/**
 * Give the occurrence slots of the rule up to `end`, in fake UTC. ts-ics
 * expands in the local time of the browser, so the dates go through
 * local time with the same fields.
 */
const expandUntil = (rule: IcsRecurrenceRule, start: Date, end: Date): Date[] =>
  extendByRecurrenceRule(rule, {
    start: fakeUtcToLocal(start),
    end: fakeUtcToLocal(end),
  }).map(localToFakeUtc);

/**
 * Give the wall-clock time of an instant, in fake UTC, as the grid gives
 * the cutoff. A series without timezone shows in the timezone of the
 * browser. An all-day date keeps the instant.
 */
const wallClockOf = (event: IcsEvent, instant: Date): number =>
  (event.start.type === "DATE"
    ? instant
    : toWallClock(instant, event.start.local?.timezone ?? BROWSER_TIMEZONE)
  ).getTime();

/**
 * Give the number of EXDATEs before `cutoff` that remove an occurrence.
 * `matching` is the number of all the EXDATEs that remove one. It settles
 * most cases. A mix of matching and other EXDATEs on both sides of the
 * cutoff falls back to the expansion of ts-ics, which can differ from the
 * server.
 */
const countMatchingBefore = (
  rule: IcsRecurrenceRule,
  start: Date,
  cutoff: Date,
  exdates: number[],
  matching: number,
): number => {
  const before = exdates.filter((t) => t < cutoff.getTime());
  if (matching === 0 || before.length === 0) return 0;
  if (before.length === exdates.length) return matching;
  if (matching === exdates.length) return before.length;
  const slots = new Set(expandUntil(rule, start, cutoff).map((d) => d.getTime()));
  return before.filter((t) => slots.has(t)).length;
};

/**
 * Get the recurrence rule of the new series that starts at `cutoff` when
 * a "this and future" edit splits a series in two. `cutoff` is its first
 * occurrence, in fake UTC. `occurrences` are the instants of all the
 * occurrences of the source series, without the EXDATEs, as the server
 * expands them.
 *
 * A rule with a COUNT gets the number of occurrences from the cutoff.
 * COUNT also counts the occurrences that an EXDATE removes, but not an
 * EXDATE that is not an occurrence of the rule. Other rules do not change.
 */
export const getThisAndFutureRule = (
  sourceEvent: IcsEvent,
  cutoff: Date,
  occurrences: Date[],
): IcsRecurrenceRule | undefined => {
  const rule = sourceEvent.recurrenceRule;
  if (!rule?.count) return rule;

  const wallClock = (d: Date) => wallClockOf(sourceEvent, d);
  const occurring = new Set(occurrences.map(wallClock));
  const exdates = [
    ...new Set((sourceEvent.exceptionDates ?? []).map((d) => wallClock(d.date))),
  ].filter((t) => !occurring.has(t));
  // COUNT includes the occurrences that an EXDATE removes. The server
  // does not give them, so the difference is the number of matching EXDATEs.
  const excluded = countMatchingBefore(
    rule,
    new Date(wallClock(sourceEvent.start.date)),
    cutoff,
    exdates,
    rule.count - occurrences.length,
  );
  const before = [...occurring].filter((t) => t < cutoff.getTime()).length + excluded;

  return { ...rule, count: Math.max(rule.count - before, 1) };
};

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
 * Get the recurrence rule of the series that starts at `cutoff` when the
 * series at `eventUrl` splits in two. Only a rule with a COUNT needs the
 * occurrences from the server.
 */
export const fetchThisAndFutureRule = async (
  caldavService: CalDavService,
  eventUrl: string,
  sourceEvent: IcsEvent,
  cutoff: Date,
): Promise<IcsRecurrenceRule | undefined> => {
  if (!sourceEvent.recurrenceRule?.count) return sourceEvent.recurrenceRule;

  const result = await caldavService.fetchOccurrenceDates(
    eventUrl,
    sourceEvent.uid,
    rangeOf(sourceEvent),
  );
  if (!result.success || !result.data) {
    throw new Error(result.error || "Failed to expand series");
  }
  return getThisAndFutureRule(sourceEvent, cutoff, result.data);
};
