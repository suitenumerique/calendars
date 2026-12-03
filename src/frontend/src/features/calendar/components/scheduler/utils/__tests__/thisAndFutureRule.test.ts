import { describe, expect, it, vi } from "vitest";
import type { IcsDateObject, IcsEvent, IcsRecurrenceRule } from "ts-ics";

import type { CalDavService } from "../../../../services/dav/CalDavService";
import { toWallClock } from "../../../../services/dav/helpers/timezone";
import { fetchThisAndFutureRule, getThisAndFutureRule } from "../thisAndFutureRule";

const utc = (iso: string): Date => new Date(`${iso}Z`);

// The wall-clock time of an instant in the timezone of the browser, in
// fake UTC, as the grid gives the cutoff of a series without timezone.
const inBrowser = (instant: Date): Date =>
  toWallClock(instant, Intl.DateTimeFormat().resolvedOptions().timeZone);

// A wall-clock time in Paris, in summer time (UTC+2), as ts-ics parses a
// DTSTART with a TZID.
const paris = (wallClock: string): IcsDateObject => ({
  date: new Date(utc(wallClock).getTime() - 2 * 3600_000),
  type: "DATE-TIME",
  local: { date: utc(wallClock), timezone: "Europe/Paris", tzoffset: "+0200" },
});

// The instants of the occurrences at 10:00 in Paris, on these days of
// September.
const septemberAt10 = (...days: number[]): Date[] =>
  days.map((day) => paris(`2026-09-${String(day).padStart(2, "0")}T10:00:00`).date);

const octoberAt10 = (...days: number[]): Date[] =>
  days.map((day) => paris(`2026-10-${String(day).padStart(2, "0")}T10:00:00`).date);

// The 12 occurrences of a monthly rule on the 31st, from January 2026.
const lastDays = [
  "2026-01-31",
  "2026-03-31",
  "2026-05-31",
  "2026-07-31",
  "2026-08-31",
  "2026-10-31",
  "2026-12-31",
  "2027-01-31",
  "2027-03-31",
  "2027-05-31",
  "2027-07-31",
  "2027-08-31",
].map((day) => `${day}T00:00:00`);

const weekly = (count?: number): IcsRecurrenceRule => ({ frequency: "WEEKLY", count });

const makeEvent = (
  recurrenceRule: IcsRecurrenceRule,
  extra: Pick<Partial<IcsEvent>, "start" | "exceptionDates"> = {},
): IcsEvent => ({
  uid: "uid",
  stamp: { date: utc("2026-09-01T00:00:00") },
  summary: "Event",
  start: paris("2026-09-03T10:00:00"),
  end: paris("2026-09-03T11:00:00"),
  recurrenceRule,
  ...extra,
});

describe("getThisAndFutureRule", () => {
  it("gives the new series the occurrences from the cutoff", () => {
    const event = makeEvent(weekly(8));
    const occurrences = septemberAt10(3, 10, 17, 24);
    expect(getThisAndFutureRule(event, utc("2026-10-01T10:00:00"), occurrences)).toEqual(weekly(4));
  });

  it("compares the occurrences as wall-clock times", () => {
    const event = makeEvent(weekly(8));
    // Summer time in Paris ends on 25 October.
    const occurrences = [utc("2026-10-22T08:00:00"), utc("2026-10-29T09:00:00")];
    expect(getThisAndFutureRule(event, utc("2026-10-29T10:00:00"), occurrences)).toEqual(weekly(7));
  });

  it("keeps the count when the cutoff is the first occurrence", () => {
    const event = makeEvent(weekly(8));
    const occurrences = septemberAt10(3, 10);
    expect(getThisAndFutureRule(event, utc("2026-09-03T10:00:00"), occurrences)).toEqual(weekly(8));
  });

  it("counts the occurrences that an EXDATE removes", () => {
    const event = makeEvent(weekly(8), { exceptionDates: [paris("2026-09-10T10:00:00")] });
    const occurrences = [...septemberAt10(3, 17, 24), ...octoberAt10(1, 8, 15, 22)];
    expect(getThisAndFutureRule(event, utc("2026-10-01T10:00:00"), occurrences)).toEqual(weekly(4));
  });

  it("ignores an EXDATE that is not an occurrence", () => {
    const event = makeEvent(weekly(8), { exceptionDates: [paris("2026-09-11T10:00:00")] });
    const occurrences = [...septemberAt10(3, 10, 17, 24), ...octoberAt10(1, 8, 15, 22)];
    expect(getThisAndFutureRule(event, utc("2026-10-01T10:00:00"), occurrences)).toEqual(weekly(4));
  });

  it("finds the matching EXDATEs in a mix", () => {
    const event = makeEvent(weekly(8), {
      exceptionDates: [paris("2026-09-10T10:00:00"), paris("2026-09-11T10:00:00")],
    });
    const occurrences = [...septemberAt10(3, 17, 24), ...octoberAt10(1, 8, 15, 22)];
    expect(getThisAndFutureRule(event, utc("2026-10-01T10:00:00"), occurrences)).toEqual(weekly(4));
  });

  it("counts each occurrence once", () => {
    const tenth = paris("2026-09-10T10:00:00");
    const event = makeEvent(weekly(8), { exceptionDates: [tenth, tenth] });
    const occurrences = [...septemberAt10(3, 17, 24), ...octoberAt10(1, 8, 15, 22)];
    expect(getThisAndFutureRule(event, utc("2026-10-01T10:00:00"), occurrences)).toEqual(weekly(4));
  });

  it("compares all-day occurrences as dates", () => {
    const event = makeEvent(
      { frequency: "MONTHLY", count: 12 },
      { start: { date: utc("2026-01-31T00:00:00"), type: "DATE" } },
    );
    // A monthly rule on the 31st skips the shorter months.
    const occurrences = [utc("2026-01-31T00:00:00"), utc("2026-03-31T00:00:00")];
    expect(getThisAndFutureRule(event, utc("2026-05-31T00:00:00"), occurrences)?.count).toBe(10);
  });

  it("skips the months without the day of the start", () => {
    const event = makeEvent(
      { frequency: "MONTHLY", count: 12 },
      {
        start: { date: utc("2026-01-31T00:00:00"), type: "DATE" },
        exceptionDates: [{ date: utc("2026-03-31T00:00:00"), type: "DATE" }],
      },
    );
    const occurrences = lastDays.filter((d) => !d.startsWith("2026-03")).map(utc);
    expect(getThisAndFutureRule(event, utc("2026-05-31T00:00:00"), occurrences)?.count).toBe(10);
  });

  it("ignores an EXDATE at the end of a short month", () => {
    const event = makeEvent(
      { frequency: "MONTHLY", count: 12 },
      {
        start: { date: utc("2026-01-31T00:00:00"), type: "DATE" },
        exceptionDates: [{ date: utc("2026-02-28T00:00:00"), type: "DATE" }],
      },
    );
    const occurrences = lastDays.map(utc);
    expect(getThisAndFutureRule(event, utc("2026-05-31T00:00:00"), occurrences)?.count).toBe(10);
  });

  it("compares a series in UTC in the timezone of the browser", () => {
    const at10 = (day: string) => utc(`2026-${day}T10:00:00`);
    const days = ["09-03", "09-10", "09-17", "09-24", "10-01", "10-08", "10-15", "10-22"];
    const event = makeEvent(weekly(8), {
      start: { date: at10("09-03"), type: "DATE-TIME" },
    });
    const cutoff = inBrowser(at10("09-17"));
    expect(getThisAndFutureRule(event, cutoff, days.map(at10))).toEqual(weekly(6));
  });

  it("counts the matching EXDATEs before the cutoff in a mix", () => {
    const event = makeEvent(
      { frequency: "MONTHLY", count: 12 },
      {
        start: { date: utc("2026-01-31T00:00:00"), type: "DATE" },
        exceptionDates: [
          { date: utc("2026-02-27T00:00:00"), type: "DATE" },
          { date: utc("2026-03-31T00:00:00"), type: "DATE" },
        ],
      },
    );
    const occurrences = lastDays.filter((d) => !d.startsWith("2026-03")).map(utc);
    expect(getThisAndFutureRule(event, utc("2026-05-31T00:00:00"), occurrences)?.count).toBe(10);
  });

  it("keeps a rule with UNTIL", () => {
    const rule: IcsRecurrenceRule = {
      frequency: "WEEKLY",
      until: { date: utc("2026-12-31T00:00:00"), type: "DATE-TIME" },
    };
    expect(getThisAndFutureRule(makeEvent(rule), utc("2026-10-29T10:00:00"), [])).toBe(rule);
  });

  it("keeps a rule with no end", () => {
    const rule = weekly();
    expect(getThisAndFutureRule(makeEvent(rule), utc("2026-10-29T10:00:00"), [])).toBe(rule);
  });
});

const makeUtcEvent = (count?: number): IcsEvent => ({
  uid: "uid",
  stamp: { date: utc("2026-09-01T00:00:00") },
  summary: "Event",
  start: { date: utc("2026-10-01T10:00:00"), type: "DATE-TIME" },
  end: { date: utc("2026-10-01T11:00:00"), type: "DATE-TIME" },
  recurrenceRule: { frequency: "WEEKLY", count },
});

const makeService = (result: unknown) => {
  const fetchOccurrenceDates = vi.fn().mockResolvedValue(result);
  return { service: { fetchOccurrenceDates } as unknown as CalDavService, fetchOccurrenceDates };
};

describe("fetchThisAndFutureRule", () => {
  it("counts the occurrences that the server expands", async () => {
    const { service, fetchOccurrenceDates } = makeService({
      success: true,
      data: [utc("2026-10-01T10:00:00"), utc("2026-10-08T10:00:00"), utc("2026-10-15T10:00:00")],
    });
    const rule = await fetchThisAndFutureRule(
      service,
      "/e.ics",
      makeUtcEvent(8),
      inBrowser(utc("2026-10-15T10:00:00")),
    );
    expect(rule?.count).toBe(6);
    expect(fetchOccurrenceDates).toHaveBeenCalledWith("/e.ics", "uid", expect.anything());
  });

  it("expands a series that starts before 1970", async () => {
    const { service, fetchOccurrenceDates } = makeService({ success: true, data: [] });
    const event = {
      ...makeUtcEvent(100),
      start: { date: utc("1960-10-01T10:00:00"), type: "DATE-TIME" },
    };
    await fetchThisAndFutureRule(service, "/e.ics", event as IcsEvent, utc("2026-10-01T10:00:00"));
    const [, , range] = fetchOccurrenceDates.mock.calls[0];
    expect(range.start.getTime()).toBeLessThan(utc("1960-10-01T10:00:00").getTime());
  });

  it("does not call the server for a rule without COUNT", async () => {
    const { service, fetchOccurrenceDates } = makeService({ success: true, data: [] });
    const event = makeUtcEvent();
    const rule = await fetchThisAndFutureRule(service, "/e.ics", event, utc("2026-10-15T10:00:00"));
    expect(rule).toBe(event.recurrenceRule);
    expect(fetchOccurrenceDates).not.toHaveBeenCalled();
  });

  it("throws when the server fails", async () => {
    const { service } = makeService({ success: false, error: "boom" });
    await expect(
      fetchThisAndFutureRule(service, "/e.ics", makeUtcEvent(8), utc("2026-10-15T10:00:00")),
    ).rejects.toThrow("boom");
  });
});
