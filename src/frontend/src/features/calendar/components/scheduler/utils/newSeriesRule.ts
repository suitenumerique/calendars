import { extendByRecurrenceRule, type IcsEvent, type IcsRecurrenceRule } from "ts-ics";

import { toSeriesWallClock } from "../../../services/dav/helpers/rsvp";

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
 * rule. COUNT includes these occurrences, so the server gives `count - n`
 * occurrences when `n` EXDATEs match. This settles the case where all or
 * none of the EXDATEs match. A mix falls back to the expansion of ts-ics,
 * which can differ from the server.
 */
const matchingExdates = (
  rule: IcsRecurrenceRule,
  count: number,
  start: Date,
  cutoff: Date,
  exdates: number[],
  occurrenceCount: number,
): number[] => {
  const matching = count - occurrenceCount;
  if (matching === 0) return [];
  if (matching === exdates.length) return exdates;
  const slots = new Set(expandUntil(rule, start, cutoff).map((d) => d.getTime()));
  return exdates.filter((t) => slots.has(t));
};

/**
 * Get the recurrence rule of the series that starts at `cutoff` when a
 * series splits in two. `cutoff` is the first occurrence of the new
 * series, in fake UTC. `occurrences` are the instants of all the
 * occurrences of the source series, without the EXDATEs, as the server
 * expands them.
 *
 * A rule with a COUNT gets the number of occurrences from the cutoff.
 * COUNT also counts the occurrences that an EXDATE removes, but not an
 * EXDATE that is not an occurrence of the rule. Other rules do not change.
 */
export const getNewSeriesRule = (
  sourceEvent: IcsEvent,
  cutoff: Date,
  occurrences: Date[],
): IcsRecurrenceRule | undefined => {
  const rule = sourceEvent.recurrenceRule;
  if (!rule?.count) return rule;

  const toWallClock = (d: Date) => toSeriesWallClock(sourceEvent, d).getTime();
  const exdates = [...new Set((sourceEvent.exceptionDates ?? []).map((d) => toWallClock(d.date)))];
  const excluded = matchingExdates(
    rule,
    rule.count,
    new Date(toWallClock(sourceEvent.start.date)),
    cutoff,
    exdates,
    occurrences.length,
  );
  const before = new Set(
    [...occurrences.map(toWallClock), ...excluded].filter((t) => t < cutoff.getTime()),
  ).size;

  return { ...rule, count: Math.max(rule.count - before, 1) };
};
