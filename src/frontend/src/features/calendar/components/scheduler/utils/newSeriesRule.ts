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
 * Get the recurrence rule of the series that starts at `cutoff` when a
 * series splits in two. `cutoff` is the first occurrence of the new
 * series, in fake UTC. `occurrences` are the instants of the occurrences
 * of the source series, without the EXDATEs, as the server expands them.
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

  const toWallClock = (d: Date) => toSeriesWallClock(sourceEvent, d);
  const slots = new Set(
    expandUntil(rule, toWallClock(sourceEvent.start.date), cutoff).map((d) => d.getTime()),
  );
  const excluded = (sourceEvent.exceptionDates ?? [])
    .map((d) => toWallClock(d.date))
    .filter((d) => slots.has(d.getTime()));
  const before = new Set(
    [...occurrences.map(toWallClock), ...excluded]
      .map((d) => d.getTime())
      .filter((t) => t < cutoff.getTime()),
  ).size;

  return { ...rule, count: Math.max(rule.count - before, 1) };
};
