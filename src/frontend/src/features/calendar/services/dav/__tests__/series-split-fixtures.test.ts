/**
 * The ICS that the browser sends for a "this and future" split.
 *
 * For each case of series-split-cases.ts, the test runs splitSeries and
 * CalDavService.createEvent, and reads the PUT body. It checks that each
 * exception lands on the intended date with its answer. It also compares
 * the body with a fixture that the backend checks against SabreDAV.
 *
 * To write the fixtures again after a change of the output, run:
 *   npm run fixtures:series-split
 * The comparison skips when the backend folder is missing, for example
 * in the frontend container.
 */
import fs from "node:fs";
import path from "node:path";
import { convertIcsCalendar, type IcsDateObject, type IcsEvent } from "ts-ics";
import { CalDavService } from "../CalDavService";
import { splitSeries } from "../helpers/series";
import { fromWallClock } from "../helpers/timezone";
import { SPLIT_CASES, type SplitCase } from "./series-split-cases";

const FIXTURES = path.resolve(process.cwd(), "../backend/core/tests/fixtures/series_split");
const UPDATE = process.env.UPDATE_SERIES_SPLIT_FIXTURES === "1";
const CAL_URL = "http://srv/cal/";

/** Read an ICS value ("20261217T100000" or "20261217") as wall-clock time. */
const wallOf = (value: string): Date =>
  new Date(
    Date.UTC(
      Number(value.slice(0, 4)),
      Number(value.slice(4, 6)) - 1,
      Number(value.slice(6, 8)),
      Number(value.slice(9, 11) || 0),
      Number(value.slice(11, 13) || 0),
    ),
  );

/** Give a date as the event form does: wall-clock time in the timezone. */
const formDate = (value: string, timezone?: string): IcsDateObject => {
  const wall = wallOf(value);
  if (!timezone) return { type: "DATE", date: wall };
  const minutes = (wall.getTime() - fromWallClock(wall, timezone).getTime()) / 60_000;
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  const tzoffset = `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}${String(abs % 60).padStart(2, "0")}`;
  return { type: "DATE-TIME", date: wall, local: { date: wall, timezone, tzoffset } };
};

/** Write a date as in ICS text, in its own timezone. */
const icsValue = (value: IcsDateObject): string => {
  const iso = (value.local?.date ?? value.date).toISOString();
  const day = iso.slice(0, 10).replaceAll("-", "");
  if (value.type === "DATE") return day;
  const time = `${day}T${iso.slice(11, 19).replaceAll(":", "")}`;
  return value.local ? time : `${time}Z`;
};

/** Give the PUT body of the split of a case. */
const splitBody = async (c: SplitCase): Promise<string> => {
  const events = convertIcsCalendar(
    undefined,
    ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN", ...c.source, "END:VCALENDAR"].join(
      "\r\n",
    ),
  ).events!;
  const master = events.find((e) => !e.recurrenceId)!;
  // As the scheduler builds the new series from the edited date.
  const next = {
    ...master,
    uid: `split-${c.name}`,
    recurrenceId: undefined,
    sequence: 0,
    start: formDate(c.start, c.timezone),
    end: formDate(c.end, c.timezone),
  } as IcsEvent;
  const split = splitSeries(events, master, next, wallOf(c.cutoff));

  let body = "";
  globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    body = String(init?.body ?? "");
    return { ok: true, status: 201, headers: new Headers(), text: async () => "" };
  }) as unknown as typeof fetch;
  const svc = new CalDavService();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (svc as any)._calendars.set(CAL_URL, { url: CAL_URL });
  const result = await svc.createEvent({
    calendarUrl: CAL_URL,
    event: split.master,
    overrides: split.overrides,
  });
  expect(result.success).toBe(true);
  return body;
};

const guestAnswer = (event: IcsEvent) =>
  event.attendees?.find((a) => a.email === "guest@x.test")?.partstat;

describe("series split fixtures", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  describe.each(SPLIT_CASES)("$name", (c) => {
    it("carries each exception to its intended date, with its answer", async () => {
      const events = convertIcsCalendar(undefined, await splitBody(c)).events!;
      const master = events.find((e) => !e.recurrenceId)!;
      const overrideWith = (partstat: string) =>
        events.find((e) => e.recurrenceId && guestAnswer(e) === partstat);
      const idOf = (event?: IcsEvent) => event && icsValue(event.recurrenceId!.value);

      expect(guestAnswer(master)).toBe("ACCEPTED");
      expect(idOf(overrideWith("DECLINED"))).toBe(c.expected.edited);
      expect(idOf(overrideWith("NEEDS-ACTION"))).toBe(c.expected.moved);
      expect(idOf(overrideWith("TENTATIVE"))).toBe(c.expected.answer);
      expect((master.exceptionDates ?? []).map(icsValue)).toEqual(c.expected.exdates);
    });

    it.skipIf(!fs.existsSync(FIXTURES))("matches the committed fixture", async () => {
      const body = await splitBody(c);
      const file = path.join(FIXTURES, `${c.name}.ics`);
      if (UPDATE) {
        fs.writeFileSync(file, body);
        return;
      }
      expect(body).toBe(fs.readFileSync(file, "utf8"));
    });
  });
});
