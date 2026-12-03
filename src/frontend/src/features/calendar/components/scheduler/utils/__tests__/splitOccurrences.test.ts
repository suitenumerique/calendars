import { describe, expect, it, vi } from "vitest";
import type { IcsEvent } from "ts-ics";

import type { CalDavService } from "../../../../services/dav/CalDavService";
import { fetchSplitOccurrences } from "../splitOccurrences";

const utc = (iso: string): Date => new Date(`${iso}Z`);

const makeEvent = (count?: number, start = utc("2026-10-01T10:00:00")): IcsEvent => ({
  uid: "uid",
  stamp: { date: utc("2026-09-01T00:00:00") },
  summary: "Event",
  start: { date: start, type: "DATE-TIME" },
  end: { date: new Date(start.getTime() + 3600_000), type: "DATE-TIME" },
  recurrenceRule: { frequency: "WEEKLY", count },
});

const makeService = (result: unknown) => {
  const fetchOccurrenceDates = vi.fn().mockResolvedValue(result);
  return { service: { fetchOccurrenceDates } as unknown as CalDavService, fetchOccurrenceDates };
};

describe("fetchSplitOccurrences", () => {
  it("gives the occurrences that the server expands", async () => {
    const data = [utc("2026-10-01T10:00:00"), utc("2026-10-08T10:00:00")];
    const { service, fetchOccurrenceDates } = makeService({ success: true, data });
    expect(await fetchSplitOccurrences(service, "/e.ics", makeEvent(8))).toBe(data);
    expect(fetchOccurrenceDates).toHaveBeenCalledWith("/e.ics", "uid", expect.anything());
  });

  it("expands a series that starts before 1970", async () => {
    const { service, fetchOccurrenceDates } = makeService({ success: true, data: [] });
    await fetchSplitOccurrences(service, "/e.ics", makeEvent(100, utc("1960-10-01T10:00:00")));
    const [, , range] = fetchOccurrenceDates.mock.calls[0];
    expect(range.start.getTime()).toBeLessThan(utc("1960-10-01T10:00:00").getTime());
  });

  it("does not call the server for a rule without COUNT", async () => {
    const { service, fetchOccurrenceDates } = makeService({ success: true, data: [] });
    expect(await fetchSplitOccurrences(service, "/e.ics", makeEvent())).toBeUndefined();
    expect(fetchOccurrenceDates).not.toHaveBeenCalled();
  });

  it("throws when the server fails", async () => {
    const { service } = makeService({ success: false, error: "boom" });
    await expect(fetchSplitOccurrences(service, "/e.ics", makeEvent(8))).rejects.toThrow("boom");
  });
});
