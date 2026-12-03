"""The split of a series, as the browser writes it, against SabreDAV.

The fixtures in fixtures/series_split are the PUT bodies that the
frontend generates for a "this and future" edit. The frontend test
series-split-fixtures.test.ts writes them, and fails when they are out
of date. That test also checks the answers of the guest.

Here, the ORGANIZER and ATTENDEE lines are removed, so SabreDAV sends
no message. Then for each case:

- Each RECURRENCE-ID and EXDATE must be a date of the rule alone. The
  rule is expanded without the overrides and EXDATEs, because the
  server also shows an override that matches no date.
- The expansion of the full resource must give the expected dates. A
  moved date replaces its slot. An EXDATE removes its slot.
"""

# pylint: disable=missing-function-docstring

from datetime import UTC, date, datetime
from pathlib import Path
from uuid import uuid4
from xml.etree import ElementTree as ET

import icalendar
import pytest

from core import factories
from core.services.caldav_service import CalDAVHTTPClient, CalendarService

FIXTURES = Path(__file__).parent / "fixtures" / "series_split"

# The query has no time-range filter. SabreDAV finds no date after 2200
# with it, and the calendar holds only the resources of the test.
EXPAND_QUERY = """<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <C:calendar-data><C:expand start="{start}" end="{end}"/></C:calendar-data>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VEVENT"/>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>"""

# For each case: the time range of the check, and the dates that the
# user sees in it. A timed date is in UTC. The values are written by hand.
CASES = {
    "weekly-time-only": (
        ("20261217T000000Z", "20270115T000000Z"),
        [
            "20261217T090000Z",
            "20261224T130000Z",
            "20270107T090000Z",
            "20270114T090000Z",
        ],
    ),
    "weekly-other-day": (
        ("20261218T000000Z", "20270116T000000Z"),
        [
            "20261218T090000Z",
            "20261224T130000Z",
            "20270108T090000Z",
            "20270115T090000Z",
        ],
    ),
    "byday-whole-week": (
        ("20261224T000000Z", "20270122T000000Z"),
        [
            "20261224T080000Z",
            "20261224T130000Z",
            "20270114T080000Z",
            "20270121T080000Z",
        ],
    ),
    "until": (
        ("20261224T000000Z", "20270122T000000Z"),
        ["20261224T080000Z", "20261224T130000Z"],
    ),
    "monthly-other-day": (
        ("20260301T000000Z", "20260602T000000Z"),
        [
            "20260301T080000Z",
            "20260401T070000Z",
            "20260501T070000Z",
            "20260601T070000Z",
        ],
    ),
    "utc-spring-dst": (
        ("20260319T000000Z", "20260424T000000Z"),
        [
            "20260319T090000Z",
            "20260326T090000Z",
            "20260409T140000Z",
            "20260416T080000Z",
            "20260423T080000Z",
        ],
    ),
    "new-york-autumn-dst": (
        ("20261022T000000Z", "20261127T000000Z"),
        [
            "20261022T140000Z",
            "20261029T140000Z",
            "20261112T200000Z",
            "20261119T150000Z",
            "20261126T150000Z",
        ],
    ),
    "all-day-other-day": (
        ("20261218T000000Z", "20270116T000000Z"),
        ["20261218", "20261226", "20270108", "20270115"],
    ),
    # A rule with COUNT. The range goes past the last date, so a date too
    # many shows.
    "count-weekly": (
        ("20261217T000000Z", "20270301T000000Z"),
        [
            "20261217T090000Z",
            "20261224T130000Z",
            "20270107T090000Z",
            "20270114T090000Z",
            "20270121T090000Z",
        ],
    ),
    "count-month-end": (
        ("20260531T000000Z", "20271201T000000Z"),
        [
            "20260531T080000Z",
            "20260731T130000Z",
            "20260831T080000Z",
            "20261231T090000Z",
            "20270131T090000Z",
            "20270331T080000Z",
            "20270531T080000Z",
            "20270731T080000Z",
            "20270831T080000Z",
        ],
    ),
    "count-monthly-other-day": (
        ("20260301T000000Z", "20261001T000000Z"),
        [
            "20260301T080000Z",
            "20260401T070000Z",
            "20260501T070000Z",
            "20260601T070000Z",
        ],
    ),
    "count-utc": (
        ("20260319T000000Z", "20260601T000000Z"),
        [
            "20260319T090000Z",
            "20260326T090000Z",
            "20260409T140000Z",
            "20260416T080000Z",
            "20260423T080000Z",
        ],
    ),
    "count-all-day": (
        ("20261218T000000Z", "20270301T000000Z"),
        ["20261218", "20261226", "20270108"],
    ),
    "count-long-monthly": (
        ("20400531T000000Z", "20401101T000000Z"),
        ["20400531T100000Z", "20400731T140000Z", "20401031T110000Z"],
    ),
    "count-far-yearly": (
        ("20300101T000000Z", "20420102T000000Z"),
        ["20300101T100000Z", "20340101T140000Z", "20420101T100000Z"],
    ),
}

# For a long series: a time range at its end, and the last dates that
# the user sees in it.
LAST_DATES = {
    "count-long-monthly": (
        ("21110701T000000Z", "21120301T000000Z"),
        ["21110731T100000Z", "21110831T100000Z"],
    ),
    "count-far-yearly": (
        ("24200101T000000Z", "24310101T000000Z"),
        ["24220101T100000Z"],
    ),
}


def _value(value):
    """Write a date as "20261217" or a time in UTC as "20261217T090000Z"."""
    if isinstance(value, datetime):
        return value.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
    assert isinstance(value, date)
    return value.strftime("%Y%m%d")


def _without_scheduling(calendar):
    """Remove the ORGANIZER and the attendees, so SabreDAV sends no message."""
    for vevent in calendar.walk("VEVENT"):
        vevent.pop("ORGANIZER", None)
        vevent.pop("ATTENDEE", None)
    return calendar


def _rule_only(calendar, uid):
    """Give the master alone, with no EXDATE, under another UID."""
    rule = icalendar.Calendar()
    for key, value in calendar.items():
        rule.add(key, value)
    for component in calendar.subcomponents:
        if component.name == "VTIMEZONE":
            rule.add_component(component)
    master = next(e for e in calendar.walk("VEVENT") if "RECURRENCE-ID" not in e)
    master = icalendar.Event.from_ical(master.to_ical())
    master.pop("EXDATE", None)
    master["UID"] = uid
    rule.add_component(master)
    return rule


def _exdates(vevent):
    exdates = vevent.get("EXDATE", [])
    for entry in exdates if isinstance(exdates, list) else [exdates]:
        yield from (d.dt for d in entry.dts)


def _expand(user, path, resources, time_range):
    """Store the resources, then give the VEVENTs of the server expansion."""
    client = CalDAVHTTPClient()
    for uid, body in resources.items():
        response = client.request(
            "PUT",
            user,
            f"{path}{uid}.ics",
            data=body.to_ical(),
            content_type="text/calendar",
        )
        assert response.status_code in (201, 204), response.text

    start, end = time_range
    response = client.request(
        "REPORT",
        user,
        path,
        data=EXPAND_QUERY.format(start=start, end=end).encode(),
        content_type="application/xml",
        extra_headers={"Depth": "1"},
    )
    assert response.status_code == 207
    return [
        vevent
        for data in ET.fromstring(response.content).iter(
            "{urn:ietf:params:xml:ns:caldav}calendar-data"
        )
        for vevent in icalendar.Calendar.from_ical(data.text).walk("VEVENT")
    ]


def _carried(calendar):
    """Give the RECURRENCE-IDs and the EXDATEs of a resource."""
    events = calendar.walk("VEVENT")
    master = next(e for e in events if "RECURRENCE-ID" not in e)
    return {
        *(_value(e["RECURRENCE-ID"].dt) for e in events if "RECURRENCE-ID" in e),
        *(_value(d) for d in _exdates(master)),
    }


def _split_dates(name, time_range):
    """Store the fixture and its rule alone. Give the dates of each in the range."""
    calendar = _without_scheduling(
        icalendar.Calendar.from_ical((FIXTURES / f"{name}.ics").read_text())
    )
    user = factories.UserFactory(email=f"split-{uuid4().hex[:8]}@example.com")
    path = CalendarService().create_calendar(user, name="Split")
    suffix = uuid4().hex[:8]
    rule_uid, full_uid = f"rule-{suffix}", f"full-{suffix}"
    for vevent in calendar.walk("VEVENT"):
        vevent["UID"] = full_uid

    expanded = _expand(
        user,
        path,
        {rule_uid: _rule_only(calendar, rule_uid), full_uid: calendar},
        time_range,
    )

    def dates(uid, key):
        return [_value(e[key].dt) for e in expanded if str(e["UID"]) == uid]

    return (
        calendar,
        set(dates(rule_uid, "RECURRENCE-ID")),
        sorted(dates(full_uid, "DTSTART")),
    )


@pytest.mark.django_db
@pytest.mark.xdist_group("caldav")
@pytest.mark.parametrize("name", sorted(CASES))
def test_split_resource_gives_the_expected_dates(name):
    time_range, expected = CASES[name]
    calendar, rule_dates, dates = _split_dates(name, time_range)

    assert _carried(calendar) <= rule_dates
    assert dates == expected


@pytest.mark.django_db
@pytest.mark.xdist_group("caldav")
@pytest.mark.parametrize("name", sorted(LAST_DATES))
def test_split_resource_ends_on_the_expected_dates(name):
    time_range, expected = LAST_DATES[name]

    assert _split_dates(name, time_range)[2] == expected
