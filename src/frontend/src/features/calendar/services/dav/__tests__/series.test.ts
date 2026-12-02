/**
 * splitSeries builds the new series of a "this and future" edit.
 */
import { convertIcsCalendar, type IcsEvent } from "ts-ics";
import { splitSeries } from "../helpers/series";

// A weekly series at 09:00 in Paris, from 2026-12-03. The guest declines
// 2026-12-17 only. The date of 2026-12-24 moves to 11:00. The date of
// 2026-12-31 is deleted. The guest answers "maybe" for 2027-01-07 only.
const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//test//EN",
  "BEGIN:VEVENT",
  "UID:old",
  "DTSTAMP:20261101T000000Z",
  "DTSTART;TZID=Europe/Paris:20261203T090000",
  "DTEND;TZID=Europe/Paris:20261203T100000",
  "RRULE:FREQ=WEEKLY",
  "EXDATE;TZID=Europe/Paris:20261231T090000",
  "SUMMARY:Weekly",
  "ORGANIZER:mailto:org@x.test",
  "ATTENDEE;PARTSTAT=ACCEPTED:mailto:org@x.test",
  "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@x.test",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:old",
  "DTSTAMP:20261101T000000Z",
  "RECURRENCE-ID;TZID=Europe/Paris:20261217T090000",
  "DTSTART;TZID=Europe/Paris:20261217T090000",
  "DTEND;TZID=Europe/Paris:20261217T100000",
  "SUMMARY:Weekly",
  "ORGANIZER:mailto:org@x.test",
  "ATTENDEE;PARTSTAT=ACCEPTED:mailto:org@x.test",
  "ATTENDEE;PARTSTAT=DECLINED:mailto:guest@x.test",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:old",
  "DTSTAMP:20261101T000000Z",
  "RECURRENCE-ID:20261224T080000Z",
  "DTSTART;TZID=Europe/Paris:20261224T110000",
  "DTEND;TZID=Europe/Paris:20261224T120000",
  "SUMMARY:Weekly (moved)",
  "ORGANIZER:mailto:org@x.test",
  "ATTENDEE;PARTSTAT=ACCEPTED:mailto:org@x.test",
  "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:guest@x.test",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:old",
  "DTSTAMP:20261101T000000Z",
  "RECURRENCE-ID;TZID=Europe/Paris:20270107T090000",
  "DTSTART;TZID=Europe/Paris:20270107T090000",
  "DTEND;TZID=Europe/Paris:20270107T100000",
  "SUMMARY:Weekly (answer)",
  "ORGANIZER:mailto:org@x.test",
  "ATTENDEE;PARTSTAT=ACCEPTED:mailto:org@x.test",
  "ATTENDEE;PARTSTAT=TENTATIVE:mailto:guest@x.test",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const wall = (day: number, hours: number): Date => new Date(Date.UTC(2026, 11, day, hours));

const source = (): IcsEvent[] => convertIcsCalendar(undefined, ICS).events!;

/** The edited occurrence of 2026-12-17, moved from 09:00 to 10:00. */
const edited = (events: IcsEvent[], endHour = 11): IcsEvent => {
  const override = events.find((e) => e.recurrenceId?.value.local?.date.getUTCDate() === 17)!;
  const at = (date: Date) => ({
    ...override.start,
    date,
    local: { ...override.start.local!, date },
  });
  return {
    ...override,
    uid: "new",
    recurrenceId: undefined,
    recurrenceRule: { frequency: "WEEKLY" },
    start: at(wall(17, 10)),
    end: at(wall(17, endHour)),
  } as IcsEvent;
};

const partstatOf = (event: IcsEvent, email: string) =>
  event.attendees?.find((a) => a.email === email)?.partstat;

describe("splitSeries", () => {
  it("gives the new series the PARTSTAT of the old master", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(events, master, edited(events), wall(17, 9));

    expect(partstatOf(result.master, "guest@x.test")).toBe("ACCEPTED");
  });

  it("keeps the answer for the edited date on the first date only", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;

    const { overrides } = splitSeries(events, master, edited(events), wall(17, 9));

    const first = overrides.find(
      (e) => e.recurrenceId?.value.date.getTime() === wall(17, 10).getTime(),
    );
    expect(first).toBeDefined();
    expect(first!.recurrenceRule).toBeUndefined();
    expect(partstatOf(first!, "guest@x.test")).toBe("DECLINED");
  });

  it("moves the later overrides and EXDATEs with the new start", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(events, master, edited(events), wall(17, 9));

    const moved = result.overrides.find((e) => e.summary === "Weekly (moved)")!;
    expect(moved.uid).toBe("new");
    expect(moved.recurrenceId!.value.local).toMatchObject({
      date: wall(24, 10),
      timezone: "Europe/Paris",
    });
    expect(moved.start.local?.date).toEqual(wall(24, 11));
    expect(result.master.exceptionDates?.map((d) => d.local?.date)).toEqual([wall(31, 10)]);
  });

  it("moves an override at its own date with the new start", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(events, master, edited(events), wall(17, 9));

    const answer = result.overrides.find((e) => e.summary === "Weekly (answer)")!;
    const jan7 = new Date(Date.UTC(2027, 0, 7, 10));
    expect(answer.recurrenceId!.value.local?.date).toEqual(jan7);
    expect(answer.start.local?.date).toEqual(jan7);
    expect(partstatOf(answer, "guest@x.test")).toBe("TENTATIVE");
  });

  it("gives the new duration to an override at its own date", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;
    const longer = edited(events, 12);

    const result = splitSeries(events, master, longer, wall(17, 9));

    const answer = result.overrides.find((e) => e.summary === "Weekly (answer)")!;
    expect(answer.end?.local?.date).toEqual(new Date(Date.UTC(2027, 0, 7, 12)));
    const moved = result.overrides.find((e) => e.summary === "Weekly (moved)")!;
    expect(moved.end?.local?.date).toEqual(wall(24, 12));
  });

  it("keeps DURATION and DTEND apart in a series with DURATION", () => {
    const withDuration = (event: IcsEvent, hours: number): IcsEvent =>
      ({ ...event, end: undefined, duration: { hours } }) as IcsEvent;
    const events = source().map((e) => withDuration(e, 1));
    const master = events.find((e) => !e.recurrenceId)!;
    const longer = withDuration(edited(events), 2);

    const result = splitSeries(events, master, longer, wall(17, 9));

    const answer = result.overrides.find((e) => e.summary === "Weekly (answer)")!;
    expect(answer.end).toBeUndefined();
    expect(answer.duration).toEqual({ hours: 2 });
  });

  it("compares durations in wall-clock time over a DST change", () => {
    const vevent = (...lines: string[]) => [
      "BEGIN:VEVENT",
      "UID:dst",
      "DTSTAMP:20260101T000000Z",
      "SUMMARY:Night",
      ...lines,
      "END:VEVENT",
    ];
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//test//EN",
      ...vevent(
        "DTSTART;TZID=Europe/Paris:20260322T000000",
        "DTEND;TZID=Europe/Paris:20260322T040000",
        "RRULE:FREQ=WEEKLY",
      ),
      ...vevent(
        "RECURRENCE-ID;TZID=Europe/Paris:20260329T000000",
        "DTSTART;TZID=Europe/Paris:20260329T000000",
        "DTEND;TZID=Europe/Paris:20260329T050000",
      ),
      "END:VCALENDAR",
    ].join("\r\n");
    const events = convertIcsCalendar(undefined, ics).events!;
    const master = events.find((e) => !e.recurrenceId)!;
    const at = (day: number, hours: number) => {
      const date = new Date(Date.UTC(2026, 2, day, hours));
      return { ...master.start, date, local: { ...master.start.local!, date } };
    };
    const unchanged = {
      ...master,
      uid: "new",
      start: at(22, 0),
      end: at(22, 4),
    } as IcsEvent;

    const { overrides } = splitSeries(
      events,
      master,
      unchanged,
      new Date(Date.UTC(2026, 2, 22, 0)),
    );

    expect(overrides[0].end?.local?.date).toEqual(new Date(Date.UTC(2026, 2, 29, 5)));
  });

  it("moves the dates of a series with no DTEND and no DURATION", () => {
    // ts-ics types need DTEND or DURATION, but the parser keeps events with neither.
    const withoutEnd = (event: IcsEvent): IcsEvent =>
      ({ ...event, end: undefined, duration: undefined }) as unknown as IcsEvent;
    const events = source().map(withoutEnd);
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(events, master, withoutEnd(edited(events)), wall(17, 9));

    const answer = result.overrides.find((e) => e.summary === "Weekly (answer)")!;
    expect(answer.start.local?.date).toEqual(new Date(Date.UTC(2027, 0, 7, 10)));
    expect(answer.end).toBeUndefined();
    expect(answer.duration).toBeUndefined();
  });

  it("applies the attendee change to the moved overrides", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;
    const next: IcsEvent = {
      ...edited(events),
      attendees: [
        { email: "org@x.test", partstat: "ACCEPTED" },
        { email: "new@x.test", partstat: "NEEDS-ACTION" },
      ],
    };

    const result = splitSeries(events, master, next, wall(17, 9));

    for (const override of result.overrides) {
      expect(override.attendees?.map((a) => a.email)).toEqual(["org@x.test", "new@x.test"]);
    }
  });

  it("applies the edited details to a later override that only answers", () => {
    const events = source().map((e) =>
      e.summary === "Weekly (answer)" ? { ...e, summary: "Weekly" } : e,
    );
    const master = events.find((e) => !e.recurrenceId)!;
    const next: IcsEvent = {
      ...edited(events),
      summary: "Weekly sync",
      location: "Room B",
      description: "New agenda",
      url: "https://visio.example/new",
    };

    const result = splitSeries(events, master, next, wall(17, 9));

    const answer = result.overrides.find((e) => partstatOf(e, "guest@x.test") === "TENTATIVE")!;
    expect(answer).toMatchObject({
      summary: "Weekly sync",
      location: "Room B",
      description: "New agenda",
      url: "https://visio.example/new",
    });
    const moved = result.overrides.find((e) => e.summary === "Weekly (moved)")!;
    expect(moved.location).toBe("Room B");
    expect(moved.url).toBe("https://visio.example/new");
  });

  it("applies the edited visibility and availability to the later overrides", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;
    const next: IcsEvent = { ...edited(events), class: "PRIVATE", timeTransparent: "TRANSPARENT" };

    const result = splitSeries(events, master, next, wall(17, 9));

    const answer = result.overrides.find((e) => e.summary === "Weekly (answer)")!;
    expect(answer.class).toBe("PRIVATE");
    expect(answer.timeTransparent).toBe("TRANSPARENT");
  });

  it("treats a missing visibility as public", () => {
    const events = source().map((e) =>
      e.recurrenceId ? { ...e, class: undefined } : { ...e, class: "PUBLIC" as const },
    );
    const master = events.find((e) => !e.recurrenceId)!;
    const next: IcsEvent = { ...edited(events), class: "PRIVATE" };

    const result = splitSeries(events, master, next, wall(17, 9));

    for (const override of result.overrides) expect(override.class).toBe("PRIVATE");
  });

  it("gives the organizer of the new series to the moved overrides", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;
    const next: IcsEvent = { ...edited(events), organizer: { email: "other@x.test" } };

    const result = splitSeries(events, master, next, wall(17, 9));

    expect(result.overrides.length).toBeGreaterThan(1);
    for (const override of result.overrides) {
      expect(override.organizer?.email).toBe("other@x.test");
    }
  });

  it("adds no override when the edited date has no own answer", () => {
    const events = source().filter((e) => e.summary !== "Weekly (moved)");
    const master = events.find((e) => !e.recurrenceId)!;
    const next: IcsEvent = { ...edited(events), attendees: master.attendees };
    const withoutEdited = events.filter((e) => !e.recurrenceId);

    const result = splitSeries(withoutEdited, master, next, wall(17, 9));

    expect(result.overrides).toEqual([]);
  });
});

describe("splitSeries, later dates that a fixed offset cannot place", () => {
  /** The edit of 2026-12-17 with another start, on `day` at 10:00. */
  const editedOn = (events: IcsEvent[], day: number, rule: IcsEvent["recurrenceRule"]) => {
    const event = edited(events);
    const at = (date: Date) => ({ ...event.start, date, local: { ...event.start.local!, date } });
    return {
      ...event,
      start: at(wall(day, 10)),
      end: at(wall(day, 11)),
      recurrenceRule: rule,
    } as IcsEvent;
  };
  const withRule = (events: IcsEvent[], rule: IcsEvent["recurrenceRule"]) =>
    events.map((e) => (e.recurrenceId ? e : { ...e, recurrenceRule: rule }));

  it("moves them when a weekly series moves to another day", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(
      events,
      master,
      editedOn(events, 18, { frequency: "WEEKLY" }),
      wall(17, 9),
    );

    const moved = result.overrides.find((e) => e.summary === "Weekly (moved)")!;
    expect(moved.recurrenceId!.value.local?.date).toEqual(wall(25, 10));
    expect(result.master.exceptionDates?.map((d) => d.local?.date)).toEqual([
      new Date(Date.UTC(2027, 0, 1, 10)),
    ]);
  });

  it("drops them when the edit changes the rule", () => {
    const events = source();
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(
      events,
      master,
      editedOn(events, 17, { frequency: "WEEKLY", interval: 2 }),
      wall(17, 9),
    );

    expect(result.master.exceptionDates).toBeUndefined();
    expect(result.overrides.map((e) => e.recurrenceId?.value.local?.date)).toEqual([wall(17, 10)]);
  });

  it("drops them when a monthly series moves to another day", () => {
    const events = withRule(source(), { frequency: "MONTHLY", count: 12 });
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(
      events,
      master,
      editedOn(events, 18, { frequency: "MONTHLY" }),
      wall(17, 9),
    );

    expect(result.master.exceptionDates).toBeUndefined();
    expect(result.overrides.map((e) => e.recurrenceId?.value.local?.date)).toEqual([wall(18, 10)]);
  });

  it("moves them when a monthly series keeps its day", () => {
    const events = withRule(source(), { frequency: "MONTHLY", count: 12 });
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(
      events,
      master,
      editedOn(events, 17, { frequency: "MONTHLY", interval: 1 }),
      wall(17, 9),
    );

    const moved = result.overrides.find((e) => e.summary === "Weekly (moved)")!;
    expect(moved.recurrenceId!.value.local?.date).toEqual(wall(24, 10));
    expect(result.master.exceptionDates?.map((d) => d.local?.date)).toEqual([wall(31, 10)]);
  });

  it("moves them when a weekly series on Thursdays moves one week", () => {
    const thursdays = { frequency: "WEEKLY" as const, byDay: [{ day: "TH" as const }] };
    const events = withRule(source(), thursdays);
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(events, master, editedOn(events, 24, thursdays), wall(17, 9));

    const answer = result.overrides.find((e) => e.summary === "Weekly (answer)")!;
    expect(answer.recurrenceId!.value.local?.date).toEqual(new Date(Date.UTC(2027, 0, 14, 10)));
    expect(result.master.exceptionDates?.map((d) => d.local?.date)).toEqual([
      new Date(Date.UTC(2027, 0, 7, 10)),
    ]);
  });

  it("drops them when a weekly series on Thursdays moves to Friday", () => {
    const events = withRule(source(), { frequency: "WEEKLY", byDay: [{ day: "TH" }] });
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(
      events,
      master,
      editedOn(events, 18, { frequency: "WEEKLY", byDay: [{ day: "TH" }] }),
      wall(17, 9),
    );

    expect(result.master.exceptionDates).toBeUndefined();
  });

  it("drops them when they move after the UNTIL of the series", () => {
    const rule = {
      frequency: "WEEKLY" as const,
      until: { type: "DATE-TIME" as const, date: new Date(Date.UTC(2027, 0, 7, 22, 59, 59)) },
    };
    const events = withRule(source(), rule);
    const master = events.find((e) => !e.recurrenceId)!;

    const result = splitSeries(events, master, editedOn(events, 24, rule), wall(17, 9));

    expect(result.overrides.find((e) => e.summary === "Weekly (answer)")).toBeUndefined();
    expect(result.overrides.find((e) => e.summary === "Weekly (moved)")).toBeDefined();
    expect(result.master.exceptionDates?.map((d) => d.local?.date)).toEqual([
      new Date(Date.UTC(2027, 0, 7, 10)),
    ]);
  });
});

describe("splitSeries, series in UTC", () => {
  // The same series at 08:00 UTC (09:00 in Paris), with no TZID.
  const utc = (): IcsEvent[] =>
    convertIcsCalendar(
      undefined,
      ICS.replace(/;TZID=Europe\/Paris:(\d{8})T090000/g, ":$1T080000Z").replace(
        /;TZID=Europe\/Paris:(\d{8})T100000/g,
        ":$1T090000Z",
      ),
    ).events!;

  it("reads the dates in the timezone of the edit", () => {
    const events = utc();
    const master = events.find((e) => !e.recurrenceId)!;
    expect(master.start.local).toBeUndefined();

    // The form writes the edit in the timezone of the browser.
    const result = splitSeries(events, master, edited(source()), wall(17, 9));

    expect(result.master.exceptionDates?.map((d) => d.local?.date)).toEqual([wall(31, 10)]);
    const first = result.overrides.find((e) => partstatOf(e, "guest@x.test") === "DECLINED");
    expect(first?.recurrenceId?.value.local?.date).toEqual(wall(17, 10));
  });

  it("keeps the dates of the series across a DST change", () => {
    // Weekly at 09:00 UTC from 2026-03-05. Paris moves to summer time on
    // 2026-03-29. The date of 2026-04-02 is deleted. The guest answers
    // "maybe" for 2026-04-09 only.
    const events = convertIcsCalendar(
      undefined,
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//test//EN",
        "BEGIN:VEVENT",
        "UID:old",
        "DTSTAMP:20260101T000000Z",
        "DTSTART:20260305T090000Z",
        "DTEND:20260305T100000Z",
        "RRULE:FREQ=WEEKLY",
        "EXDATE:20260402T090000Z",
        "SUMMARY:Weekly",
        "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@x.test",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:old",
        "DTSTAMP:20260101T000000Z",
        "RECURRENCE-ID:20260409T090000Z",
        "DTSTART:20260409T090000Z",
        "DTEND:20260409T100000Z",
        "SUMMARY:Weekly",
        "ATTENDEE;PARTSTAT=TENTATIVE:mailto:guest@x.test",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    ).events!;
    const master = events.find((e) => !e.recurrenceId)!;
    const at = (month: number, day: number, hours: number) => {
      const date = new Date(Date.UTC(2026, month - 1, day, hours));
      return {
        type: "DATE-TIME" as const,
        date,
        local: { date, timezone: "Europe/Paris", tzoffset: "+0100" },
      };
    };
    // The edit of 2026-03-19 keeps its time, 10:00 in Paris.
    const next = {
      ...master,
      uid: "new",
      start: at(3, 19, 10),
      end: at(3, 19, 11),
      summary: "Weekly sync",
    } as IcsEvent;

    const result = splitSeries(events, master, next, new Date(Date.UTC(2026, 2, 19, 10)));

    expect(result.master.exceptionDates?.map((d) => d.local?.date)).toEqual([
      new Date(Date.UTC(2026, 3, 2, 10)),
    ]);
    const answer = result.overrides.find((e) => partstatOf(e, "guest@x.test") === "TENTATIVE")!;
    expect(answer.recurrenceId!.value.local?.date).toEqual(new Date(Date.UTC(2026, 3, 9, 10)));
  });

  it("keeps the dates of an all-day series", () => {
    const events = convertIcsCalendar(
      undefined,
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//test//EN",
        "BEGIN:VEVENT",
        "UID:old",
        "DTSTAMP:20260101T000000Z",
        "DTSTART;VALUE=DATE:20261203",
        "DTEND;VALUE=DATE:20261204",
        "RRULE:FREQ=WEEKLY",
        "EXDATE;VALUE=DATE:20261231",
        "SUMMARY:Weekly",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    ).events!;
    const master = events.find((e) => !e.recurrenceId)!;
    const day = (d: number) => ({ type: "DATE" as const, date: new Date(Date.UTC(2026, 11, d)) });
    const next = { ...master, uid: "new", start: day(17), end: day(18) } as IcsEvent;

    const result = splitSeries(events, master, next, new Date(Date.UTC(2026, 11, 17)));

    expect(result.master.exceptionDates?.map((d) => d.date)).toEqual([
      new Date(Date.UTC(2026, 11, 31)),
    ]);
  });
});
