/**
 * Cases of a "this and future" split, for the fixtures that the backend
 * checks against SabreDAV.
 *
 * Each old series has a guest. The guest accepts the series, declines
 * the edited date, and answers "maybe" for one later date. The organizer
 * moved another later date to its own time, and deleted one later date.
 * So in the output, the guest's PARTSTAT tells the overrides apart:
 * DECLINED is the edited date, TENTATIVE is the answer, NEEDS-ACTION is
 * the moved date.
 *
 * The expected values are written by hand. A missing override is
 * dropped by design.
 */

/** A date value as in ICS text: "20261217T100000" (TZID), "...Z" or "20261217". */
type IcsValue = string;

export type SplitCase = {
  name: string;
  /** The VEVENTs of the old resource, as ICS lines. */
  source: string[];
  /** The time of the edited date before the edit, as wall-clock time in the edit timezone. */
  cutoff: IcsValue;
  /** The start and end of the edited date after the edit. */
  start: IcsValue;
  end: IcsValue;
  /** The timezone of the edit. None for an all-day series. */
  timezone?: string;
  /** For a rule with COUNT: the positions that the LS:recurrence-positions REPORT gives. */
  positions?: { before: number; excludedFrom: number };
  expected: {
    edited?: IcsValue;
    moved?: IcsValue;
    answer?: IcsValue;
    exdates: IcsValue[];
  };
};

/** Give a date property line, with the TZID, in UTC, or as a DATE. */
const prop = (name: string, value: IcsValue, timezone?: string): string => {
  if (value.length === 8) return `${name};VALUE=DATE:${value}`;
  if (value.endsWith("Z") || !timezone) return `${name}:${value}`;
  return `${name};TZID=${timezone}:${value}`;
};

type Series = {
  timezone?: string;
  start: IcsValue;
  end: IcsValue;
  rrule: string;
  edited: IcsValue;
  exdate: IcsValue | IcsValue[];
  moved: { id: IcsValue; start: IcsValue; end: IcsValue };
  answer: IcsValue;
  /** The end of the answer date, from its RECURRENCE-ID. */
  answerEnd: IcsValue;
  /** The end of the edited date, from its RECURRENCE-ID. */
  editedEnd: IcsValue;
};

const vevent = (lines: string[]): string[] => [
  "BEGIN:VEVENT",
  "UID:old",
  "DTSTAMP:20260101T000000Z",
  ...lines,
  "SUMMARY:Weekly",
  "ORGANIZER:mailto:org@x.test",
  "END:VEVENT",
];

const guest = (partstat: string) => `ATTENDEE;PARTSTAT=${partstat}:mailto:guest@x.test`;

const series = (s: Series): string[] => {
  const tz = s.timezone;
  return [
    ...vevent([
      prop("DTSTART", s.start, tz),
      prop("DTEND", s.end, tz),
      s.rrule,
      ...[s.exdate].flat().map((exdate) => prop("EXDATE", exdate, tz)),
      guest("ACCEPTED"),
    ]),
    ...vevent([
      prop("RECURRENCE-ID", s.edited, tz),
      prop("DTSTART", s.edited, tz),
      prop("DTEND", s.editedEnd, tz),
      guest("DECLINED"),
    ]),
    ...vevent([
      prop("RECURRENCE-ID", s.moved.id, tz),
      prop("DTSTART", s.moved.start, tz),
      prop("DTEND", s.moved.end, tz),
      guest("NEEDS-ACTION"),
    ]),
    ...vevent([
      prop("RECURRENCE-ID", s.answer, tz),
      prop("DTSTART", s.answer, tz),
      prop("DTEND", s.answerEnd, tz),
      guest("TENTATIVE"),
    ]),
  ];
};

/** A weekly series on Thursdays at 09:00 in Paris, from 2026-12-03. */
const parisWeekly = (rrule: string): string[] =>
  series({
    timezone: "Europe/Paris",
    start: "20261203T090000",
    end: "20261203T100000",
    rrule,
    edited: "20261217T090000",
    editedEnd: "20261217T100000",
    exdate: "20261231T090000",
    moved: { id: "20261224T090000", start: "20261224T140000", end: "20261224T150000" },
    answer: "20270107T090000",
    answerEnd: "20270107T100000",
  });

export const SPLIT_CASES: SplitCase[] = [
  {
    name: "weekly-time-only",
    source: parisWeekly("RRULE:FREQ=WEEKLY"),
    timezone: "Europe/Paris",
    cutoff: "20261217T090000",
    start: "20261217T100000",
    end: "20261217T110000",
    expected: {
      edited: "20261217T100000",
      moved: "20261224T100000",
      answer: "20270107T100000",
      exdates: ["20261231T100000"],
    },
  },
  {
    name: "weekly-other-day",
    source: parisWeekly("RRULE:FREQ=WEEKLY"),
    timezone: "Europe/Paris",
    cutoff: "20261217T090000",
    start: "20261218T100000",
    end: "20261218T110000",
    expected: {
      edited: "20261218T100000",
      moved: "20261225T100000",
      answer: "20270108T100000",
      exdates: ["20270101T100000"],
    },
  },
  {
    name: "byday-whole-week",
    source: parisWeekly("RRULE:FREQ=WEEKLY;BYDAY=TH"),
    timezone: "Europe/Paris",
    cutoff: "20261217T090000",
    start: "20261224T090000",
    end: "20261224T100000",
    expected: {
      edited: "20261224T090000",
      moved: "20261231T090000",
      answer: "20270114T090000",
      exdates: ["20270107T090000"],
    },
  },
  {
    name: "until",
    source: parisWeekly("RRULE:FREQ=WEEKLY;UNTIL=20270107T225959Z"),
    timezone: "Europe/Paris",
    cutoff: "20261217T090000",
    start: "20261224T090000",
    end: "20261224T100000",
    // The answer of 2027-01-07 moves to 2027-01-14, after UNTIL.
    expected: {
      edited: "20261224T090000",
      moved: "20261231T090000",
      exdates: ["20270107T090000"],
    },
  },
  {
    name: "monthly-other-day",
    source: series({
      timezone: "Europe/Paris",
      start: "20260128T090000",
      end: "20260128T100000",
      rrule: "RRULE:FREQ=MONTHLY",
      edited: "20260228T090000",
      editedEnd: "20260228T100000",
      exdate: "20260328T090000",
      moved: { id: "20260428T090000", start: "20260428T150000", end: "20260428T160000" },
      answer: "20260528T090000",
      answerEnd: "20260528T100000",
    }),
    timezone: "Europe/Paris",
    cutoff: "20260228T090000",
    start: "20260301T090000",
    end: "20260301T100000",
    // A fixed offset does not give the dates of a monthly rule.
    expected: { edited: "20260301T090000", exdates: [] },
  },
  {
    name: "utc-spring-dst",
    // Weekly at 09:00 UTC. Paris moves to summer time on 2026-03-29.
    source: series({
      start: "20260305T090000Z",
      end: "20260305T100000Z",
      rrule: "RRULE:FREQ=WEEKLY",
      edited: "20260319T090000Z",
      editedEnd: "20260319T100000Z",
      exdate: "20260402T090000Z",
      moved: { id: "20260409T090000Z", start: "20260409T140000Z", end: "20260409T150000Z" },
      answer: "20260416T090000Z",
      answerEnd: "20260416T100000Z",
    }),
    timezone: "Europe/Paris",
    cutoff: "20260319T100000",
    start: "20260319T100000",
    end: "20260319T110000",
    expected: {
      edited: "20260319T100000",
      moved: "20260409T100000",
      answer: "20260416T100000",
      exdates: ["20260402T100000"],
    },
  },
  {
    name: "new-york-autumn-dst",
    // New York moves to winter time on 2026-11-01.
    source: series({
      timezone: "America/New_York",
      start: "20261015T090000",
      end: "20261015T100000",
      rrule: "RRULE:FREQ=WEEKLY",
      edited: "20261022T090000",
      editedEnd: "20261022T100000",
      exdate: "20261105T090000",
      moved: { id: "20261112T090000", start: "20261112T150000", end: "20261112T160000" },
      answer: "20261119T090000",
      answerEnd: "20261119T100000",
    }),
    timezone: "America/New_York",
    cutoff: "20261022T090000",
    start: "20261022T100000",
    end: "20261022T110000",
    expected: {
      edited: "20261022T100000",
      moved: "20261112T100000",
      answer: "20261119T100000",
      exdates: ["20261105T100000"],
    },
  },
  {
    name: "all-day-other-day",
    source: series({
      start: "20261203",
      end: "20261204",
      rrule: "RRULE:FREQ=WEEKLY",
      edited: "20261217",
      editedEnd: "20261218",
      exdate: "20261231",
      moved: { id: "20261224", start: "20261226", end: "20261227" },
      answer: "20270107",
      answerEnd: "20270108",
    }),
    cutoff: "20261217",
    start: "20261218",
    end: "20261219",
    expected: {
      edited: "20261218",
      moved: "20261225",
      answer: "20270108",
      exdates: ["20270101"],
    },
  },
  {
    name: "count-weekly",
    source: parisWeekly("RRULE:FREQ=WEEKLY;COUNT=8"),
    timezone: "Europe/Paris",
    cutoff: "20261217T090000",
    start: "20261217T100000",
    end: "20261217T110000",
    positions: { before: 2, excludedFrom: 1 },
    expected: {
      edited: "20261217T100000",
      moved: "20261224T100000",
      answer: "20270107T100000",
      exdates: ["20261231T100000"],
    },
  },
  {
    name: "count-month-end",
    // A monthly rule on the 31st skips the shorter months. 20260228 is no
    // date of the rule. The other EXDATEs are on both sides of the cutoff.
    source: series({
      timezone: "Europe/Paris",
      start: "20260131T090000",
      end: "20260131T100000",
      rrule: "RRULE:FREQ=MONTHLY;COUNT=12",
      edited: "20260531T090000",
      editedEnd: "20260531T100000",
      exdate: ["20260228T090000", "20260331T090000", "20261031T090000"],
      moved: { id: "20260731T090000", start: "20260731T150000", end: "20260731T160000" },
      answer: "20260831T090000",
      answerEnd: "20260831T100000",
    }),
    timezone: "Europe/Paris",
    cutoff: "20260531T090000",
    start: "20260531T100000",
    end: "20260531T110000",
    positions: { before: 2, excludedFrom: 1 },
    expected: {
      edited: "20260531T100000",
      moved: "20260731T100000",
      answer: "20260831T100000",
      exdates: ["20261031T100000"],
    },
  },
  {
    name: "count-monthly-other-day",
    source: series({
      timezone: "Europe/Paris",
      start: "20260128T090000",
      end: "20260128T100000",
      rrule: "RRULE:FREQ=MONTHLY;COUNT=6",
      edited: "20260228T090000",
      editedEnd: "20260228T100000",
      exdate: "20260328T090000",
      moved: { id: "20260428T090000", start: "20260428T150000", end: "20260428T160000" },
      answer: "20260528T090000",
      answerEnd: "20260528T100000",
    }),
    timezone: "Europe/Paris",
    cutoff: "20260228T090000",
    start: "20260301T090000",
    end: "20260301T100000",
    positions: { before: 1, excludedFrom: 1 },
    // The positions change, so the EXDATE does not move to the new series.
    // The new series keeps the 4 dates that the user sees from the cutoff.
    expected: { edited: "20260301T090000", exdates: [] },
  },
  {
    name: "count-utc",
    source: series({
      start: "20260305T090000Z",
      end: "20260305T100000Z",
      rrule: "RRULE:FREQ=WEEKLY;COUNT=8",
      edited: "20260319T090000Z",
      editedEnd: "20260319T100000Z",
      exdate: "20260402T090000Z",
      moved: { id: "20260409T090000Z", start: "20260409T140000Z", end: "20260409T150000Z" },
      answer: "20260416T090000Z",
      answerEnd: "20260416T100000Z",
    }),
    timezone: "Europe/Paris",
    cutoff: "20260319T100000",
    start: "20260319T100000",
    end: "20260319T110000",
    positions: { before: 2, excludedFrom: 1 },
    expected: {
      edited: "20260319T100000",
      moved: "20260409T100000",
      answer: "20260416T100000",
      exdates: ["20260402T100000"],
    },
  },
  {
    name: "count-all-day",
    source: series({
      start: "20261203",
      end: "20261204",
      rrule: "RRULE:FREQ=WEEKLY;COUNT=6",
      edited: "20261217",
      editedEnd: "20261218",
      exdate: "20261231",
      moved: { id: "20261224", start: "20261226", end: "20261227" },
      answer: "20270107",
      answerEnd: "20270108",
    }),
    cutoff: "20261217",
    start: "20261218",
    end: "20261219",
    positions: { before: 2, excludedFrom: 1 },
    expected: {
      edited: "20261218",
      moved: "20261225",
      answer: "20270108",
      exdates: ["20270101"],
    },
  },
  {
    name: "count-long-monthly",
    // The 101st date of a monthly rule on the 31st, with the highest
    // COUNT that the server accepts.
    source: series({
      start: "20260131T090000Z",
      end: "20260131T100000Z",
      rrule: "RRULE:FREQ=MONTHLY;COUNT=600",
      edited: "20400531T090000Z",
      editedEnd: "20400531T100000Z",
      exdate: "20400831T090000Z",
      moved: { id: "20400731T090000Z", start: "20400731T140000Z", end: "20400731T150000Z" },
      answer: "20401031T090000Z",
      answerEnd: "20401031T100000Z",
    }),
    timezone: "Europe/Paris",
    cutoff: "20400531T110000",
    start: "20400531T120000",
    end: "20400531T130000",
    positions: { before: 100, excludedFrom: 1 },
    expected: {
      edited: "20400531T120000",
      moved: "20400731T120000",
      answer: "20401031T120000",
      exdates: ["20400831T120000"],
    },
  },
  {
    name: "count-far-yearly",
    // The rule ends after 2400.
    source: series({
      start: "20260101T090000Z",
      end: "20260101T100000Z",
      rrule: "RRULE:FREQ=YEARLY;INTERVAL=4;COUNT=100",
      edited: "20300101T090000Z",
      editedEnd: "20300101T100000Z",
      exdate: "20380101T090000Z",
      moved: { id: "20340101T090000Z", start: "20340101T140000Z", end: "20340101T150000Z" },
      answer: "20420101T090000Z",
      answerEnd: "20420101T100000Z",
    }),
    timezone: "Europe/Paris",
    cutoff: "20300101T100000",
    start: "20300101T110000",
    end: "20300101T120000",
    positions: { before: 1, excludedFrom: 1 },
    expected: {
      edited: "20300101T110000",
      moved: "20340101T110000",
      answer: "20420101T110000",
      exdates: ["20380101T110000"],
    },
  },
];
