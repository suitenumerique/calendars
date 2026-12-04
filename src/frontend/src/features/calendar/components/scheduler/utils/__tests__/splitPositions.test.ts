import { describe, expect, it, vi } from "vitest";
import type { IcsDateObject, IcsEvent } from "ts-ics";

import type { CalDavService } from "../../../../services/dav/CalDavService";
import { fetchSplitPositions } from "../splitPositions";

const utc = (iso: string): Date => new Date(`${iso}Z`);

const makeEvent = (start: IcsDateObject, count?: number): IcsEvent => ({
  uid: "uid",
  stamp: { date: utc("2026-09-01T00:00:00") },
  summary: "Event",
  start,
  end: start,
  recurrenceRule: { frequency: "WEEKLY", count },
});

const paris = (iso: string): IcsDateObject => ({
  type: "DATE-TIME",
  date: utc(iso),
  local: { date: utc(iso), timezone: "Europe/Paris", tzoffset: "+0200" },
});

const makeService = (result: unknown) => {
  const fetchRecurrencePositions = vi.fn().mockResolvedValue(result);
  return {
    service: { fetchRecurrencePositions } as unknown as CalDavService,
    fetchRecurrencePositions,
  };
};

const positions = { before: 2, excludedFrom: 1 };

describe("fetchSplitPositions", () => {
  it("asks for the positions at the instant of the cutoff", async () => {
    const { service, fetchRecurrencePositions } = makeService({ success: true, data: positions });
    const old = makeEvent(paris("2026-10-01T10:00:00"), 8);
    const cutoff = utc("2026-10-15T10:00:00");

    expect(await fetchSplitPositions(service, "/e.ics", old, old, cutoff)).toBe(positions);
    expect(fetchRecurrencePositions).toHaveBeenCalledWith("/e.ics", {
      type: "DATE-TIME",
      date: utc("2026-10-15T08:00:00"),
    });
  });

  it("reads the cutoff of a UTC series in the timezone of the edit", async () => {
    const { service, fetchRecurrencePositions } = makeService({ success: true, data: positions });
    const old = makeEvent({ type: "DATE-TIME", date: utc("2026-10-01T08:00:00") }, 8);
    const edit = makeEvent(paris("2026-10-15T11:00:00"));

    await fetchSplitPositions(service, "/e.ics", old, edit, utc("2026-10-15T10:00:00"));
    expect(fetchRecurrencePositions.mock.calls[0][1].date).toEqual(utc("2026-10-15T08:00:00"));
  });

  it("keeps the date of an all-day cutoff", async () => {
    const { service, fetchRecurrencePositions } = makeService({ success: true, data: positions });
    const old = makeEvent({ type: "DATE", date: utc("2026-10-01T00:00:00") }, 8);
    const cutoff = utc("2026-10-15T00:00:00");

    await fetchSplitPositions(service, "/e.ics", old, old, cutoff);
    expect(fetchRecurrencePositions).toHaveBeenCalledWith("/e.ics", { type: "DATE", date: cutoff });
  });

  it("does not call the server for a rule without COUNT", async () => {
    const { service, fetchRecurrencePositions } = makeService({ success: true, data: positions });
    const old = makeEvent(paris("2026-10-01T10:00:00"));

    expect(await fetchSplitPositions(service, "/e.ics", old, old, new Date())).toBeUndefined();
    expect(fetchRecurrencePositions).not.toHaveBeenCalled();
  });

  it("throws when the server fails", async () => {
    const { service } = makeService({ success: false, error: "boom" });
    const old = makeEvent(paris("2026-10-01T10:00:00"), 8);

    await expect(fetchSplitPositions(service, "/e.ics", old, old, new Date())).rejects.toThrow(
      "boom",
    );
  });
});
