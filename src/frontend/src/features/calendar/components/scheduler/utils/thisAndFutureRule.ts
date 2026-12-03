import { extendByRecurrenceRule, type IcsEvent, type IcsRecurrenceRule } from "ts-ics";

import type { CalDavService } from "../../../services/dav/CalDavService";
import { toSeriesWallClock } from "../../../services/dav/helpers/rsvp";

const YEAR_MS = 366 * 24 * 60 * 60 * 1000;
const EPOCH = 0;
const END_OF_TIME = new Date(Date.UTC(2200, 0, 1));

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
 * Give the EXDATEs, as wall-clock times, that remove an occurrence of the
 * rule. `matching` is the number of these EXDATEs. This settles the case where all or
 * none of the EXDATEs match. A mix falls back to the expansion of ts-ics,
 * which can differ from the server.
 */
const matchingExdates = (
  rule: IcsRecurrenceRule,
  start: Date,
  cutoff: Date,
  exdates: number[],
  matching: number,
): number[] => {
  if (matching === 0) return [];
  if (matching === exdates.length) return exdates;
  const slots = new Set(expandUntil(rule, start, cutoff).map((d) => d.getTime()));
  return exdates.filter((t) => slots.has(t));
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

  const toWallClock = (d: Date) => toSeriesWallClock(sourceEvent, d).getTime();
  const exdates = [...new Set((sourceEvent.exceptionDates ?? []).map((d) => toWallClock(d.date)))];
  // COUNT includes the occurrences that an EXDATE removes. The server
  // does not give them, so the difference is the number of matching EXDATEs.
  const excluded = matchingExdates(
    rule,
    toSeriesWallClock(sourceEvent, sourceEvent.start.date),
    cutoff,
    exdates,
    rule.count - occurrences.length,
  );
  const before = new Set(
    [...occurrences.map(toWallClock), ...excluded].filter((t) => t < cutoff.getTime()),
  ).size;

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
