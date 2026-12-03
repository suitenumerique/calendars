# Recurring Events

Recurring events follow the iCalendar RFC 5545 RRULE standard. CalDAV
(SabreDAV) handles recurrence natively. One SabreDAV plugin adds the
split of a series with COUNT (see below).

## Architecture

```
RecurrenceEditor (React)
  -> IcsRecurrenceRule (ts-ics)
    -> RRULE string (RFC 5545)
      -> .ics file (CalDAV)
        -> SabreDAV server
```

## RecurrenceEditor Component

Located at
`src/frontend/src/features/calendar/components/scheduler/RecurrenceEditor.tsx`

```tsx
import { RecurrenceEditor } from '@/features/calendar/components/scheduler';

const [recurrence, setRecurrence] = useState<IcsRecurrenceRule>();

<RecurrenceEditor value={recurrence} onChange={setRecurrence} />
```

Include in the event object:

```typescript
const event: IcsEvent = {
  // ...other fields
  recurrenceRule: recurrence,
};
```

### Supported patterns

| Pattern | RRULE |
|---------|-------|
| Every day | `FREQ=DAILY` |
| Every 3 days | `FREQ=DAILY;INTERVAL=3` |
| Every Monday | `FREQ=WEEKLY;BYDAY=MO` |
| Mon/Wed/Fri | `FREQ=WEEKLY;BYDAY=MO,WE,FR` |
| Every 2 weeks on Thu | `FREQ=WEEKLY;INTERVAL=2;BYDAY=TH` |
| 15th of each month | `FREQ=MONTHLY;BYMONTHDAY=15` |
| March 15 yearly | `FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15` |
| 10 occurrences | append `;COUNT=10` |
| Until a date | append `;UNTIL=20251231T235959Z` |

### Not yet supported

- `BYSETPOS` (e.g. "1st Monday of month", "last Friday")
- Edit single instance vs series (needs RECURRENCE-ID UI)
- Visual preview of recurrence pattern

### Date validation

The component warns about edge cases:
- Feb 30/31 — "February has at most 29 days"
- Feb 29 — "Only exists in leap years"
- Day 31 on 30-day months — shown as warning

### Translations

Supported: English, French, Dutch. Keys are in
`src/frontend/src/features/i18n/translations.json`
under `calendar.recurrence.*`.

## IcsRecurrenceRule interface (ts-ics)

```typescript
interface IcsRecurrenceRule {
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval?: number;
  count?: number;
  until?: IcsDateObject;
  byDay?: { day: 'MO'|'TU'|'WE'|'TH'|'FR'|'SA'|'SU' }[];
  byMonthDay?: number[];
  byMonth?: number[];
}
```

## How CalDAV handles it

1. RRULE is stored as a property in the VEVENT inside the `.ics` file
2. SabreDAV expands recurring instances when clients query date ranges
3. Individual instance modifications use RECURRENCE-ID (not yet in UI)

Example `.ics`:

```ics
BEGIN:VEVENT
UID:abc-123
SUMMARY:Weekly Team Meeting
DTSTART:20260125T140000Z
RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261231T235959Z
END:VEVENT
```

## Split a series with COUNT

A "this and future" edit splits a series in two. The old series ends
before the edited date, and a new series starts on it. With COUNT, the
new series keeps the positions from the edited date. A position is a
date of the RRULE alone. COUNT counts the positions before the EXDATEs
apply (RFC 5545).

No CalDAV report gives these positions: an expansion removes the
EXDATEs and moves the overrides. So `RecurrencePositionsPlugin` adds a
REPORT on an event resource:

```xml
<LS:recurrence-positions xmlns:LS="http://lasuite.numerique.gouv.fr/ns/">
  <LS:cutoff>20260531T070000Z</LS:cutoff>
</LS:recurrence-positions>
```

The response gives `LS:before`, the number of positions before the
cutoff, and `LS:excluded-from`, the number of positions from the cutoff
that an EXDATE removes and no override shows. The new series gets
`COUNT - before`. When the edit does not keep the positions, the
EXDATEs do not move to the new series, so it gets
`COUNT - before - excluded-from`.

The cutoff is a UTC time, or a DATE for an all-day series. The report
uses the recurrence iterator of SabreDAV, so the client and the server
agree on the dates. It needs the write-content privilege.

## References

- [RFC 5545 — iCalendar](https://datatracker.ietf.org/doc/html/rfc5545)
- [RRULE spec](https://icalendar.org/iCalendar-RFC-5545/3-8-5-3-recurrence-rule.html)
- [ts-ics](https://github.com/Neuvernetzung/ts-ics)
- [SabreDAV](https://sabre.io/dav/)
