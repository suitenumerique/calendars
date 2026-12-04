/**
 * CalDavService.fetchRecurrencePositions reads the LS:recurrence-positions
 * REPORT of one event.
 */
import type { Mock } from "vitest";
import { CalDavService } from "../CalDavService";

const EVENT_URL = "http://srv/caldav/calendars/users/u@example.com/cal-uid/event-uid.ics";

const reply = (status: number, body: string) =>
  ({
    ok: status < 300,
    status,
    headers: new Headers({ "content-type": "application/xml" }),
    text: async () => body,
  }) as unknown as Response;

const positions = (before: string, excludedFrom: string) =>
  reply(
    200,
    `<?xml version="1.0"?>
<LS:recurrence-positions xmlns:LS="http://lasuite.numerique.gouv.fr/ns/">
  <LS:before>${before}</LS:before><LS:excluded-from>${excludedFrom}</LS:excluded-from>
</LS:recurrence-positions>`,
  );

describe("CalDavService.fetchRecurrencePositions", () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: Mock;

  beforeEach(() => {
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("sends the cutoff in UTC and reads the counts", async () => {
    fetchMock.mockResolvedValueOnce(positions("100", "1"));

    const result = await new CalDavService().fetchRecurrencePositions(EVENT_URL, {
      type: "DATE-TIME",
      date: new Date("2040-05-31T09:00:00Z"),
    });

    expect(result.data).toEqual({ before: 100, excludedFrom: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(EVENT_URL);
    expect(init.method).toBe("REPORT");
    expect(init.body).toContain("<LS:cutoff>20400531T090000Z</LS:cutoff>");
  });

  it("sends an all-day cutoff as a date", async () => {
    fetchMock.mockResolvedValueOnce(positions("2", "0"));

    await new CalDavService().fetchRecurrencePositions(EVENT_URL, {
      type: "DATE",
      date: new Date("2026-12-17T00:00:00Z"),
    });

    expect(fetchMock.mock.calls[0][1].body).toContain("<LS:cutoff>20261217</LS:cutoff>");
  });

  it("fails on a response without counts", async () => {
    fetchMock.mockResolvedValueOnce(positions("", "1"));

    const result = await new CalDavService().fetchRecurrencePositions(EVENT_URL, {
      type: "DATE",
      date: new Date("2026-12-17T00:00:00Z"),
    });

    expect(result.success).toBe(false);
  });

  it("fails when the server refuses the report", async () => {
    fetchMock.mockResolvedValueOnce(reply(403, ""));

    const result = await new CalDavService().fetchRecurrencePositions(EVENT_URL, {
      type: "DATE",
      date: new Date("2026-12-17T00:00:00Z"),
    });

    expect(result).toMatchObject({ success: false, status: 403 });
  });
});
