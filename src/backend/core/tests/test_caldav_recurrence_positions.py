"""The LS:recurrence-positions REPORT of SabreDAV, through the proxy.

The report counts the dates of the RRULE alone before a cutoff, and the
EXDATEs from the cutoff that remove a date with no override. The
expected values are written by hand.
"""

# pylint: disable=missing-function-docstring,no-member

from urllib.parse import urlparse
from uuid import uuid4
from xml.etree import ElementTree as ET

import pytest
from rest_framework.test import APIClient

from core import factories
from core.entitlements.factory import get_entitlements_backend
from core.services.caldav_service import CalDAVHTTPClient, CalendarService

pytestmark = [pytest.mark.django_db, pytest.mark.xdist_group("caldav")]

LS = "http://lasuite.numerique.gouv.fr/ns/"

PARIS_WEEKLY = [
    "DTSTART;TZID=Europe/Paris:20261203T090000",
    "RRULE:FREQ=WEEKLY;COUNT=8",
]

# For each case: the lines of the master, the overrides as
# (RECURRENCE-ID, DTSTART) lines, the cutoff, and the expected
# (before, excluded-from).
CASES = {
    # 20260228 is no date of the rule. The other EXDATEs are on both
    # sides of the cutoff.
    "month-end": (
        [
            "DTSTART;TZID=Europe/Paris:20260131T090000",
            "RRULE:FREQ=MONTHLY;COUNT=12",
            "EXDATE;TZID=Europe/Paris:20260228T090000,20260331T090000",
            "EXDATE;TZID=Europe/Paris:20261031T090000",
        ],
        [],
        "20260531T070000Z",
        (2, 1),
    ),
    # Each override moves its date to the other side of the cutoff.
    "override-across-cutoff": (
        PARIS_WEEKLY,
        [
            (
                "RECURRENCE-ID;TZID=Europe/Paris:20261210T090000",
                "DTSTART;TZID=Europe/Paris:20261222T090000",
            ),
            (
                "RECURRENCE-ID;TZID=Europe/Paris:20261224T090000",
                "DTSTART;TZID=Europe/Paris:20261215T090000",
            ),
        ],
        "20261217T080000Z",
        (2, 0),
    ),
    # 20261231 has two EXDATEs. 20270107 has an EXDATE and an override,
    # and SabreDAV shows the override.
    "duplicate-and-overridden-exdates": (
        [
            *PARIS_WEEKLY,
            "EXDATE;TZID=Europe/Paris:20261231T090000",
            "EXDATE;TZID=Europe/Paris:20261231T090000,20270107T090000",
        ],
        [
            (
                "RECURRENCE-ID;TZID=Europe/Paris:20270107T090000",
                "DTSTART;TZID=Europe/Paris:20270107T110000",
            ),
        ],
        "20261217T080000Z",
        (2, 1),
    ),
    # The 101st date of a monthly rule on the 31st.
    "long-monthly": (
        ["DTSTART:20260131T090000Z", "RRULE:FREQ=MONTHLY;COUNT=600"],
        [],
        "20400531T090000Z",
        (100, 0),
    ),
    # The last EXDATE is on the last date of the rule, after 2400.
    "far-yearly": (
        [
            "DTSTART:20260101T090000Z",
            "RRULE:FREQ=YEARLY;INTERVAL=4;COUNT=100",
            "EXDATE:24220101T090000Z",
        ],
        [],
        "20300101T090000Z",
        (1, 1),
    ),
    "all-day": (
        [
            "DTSTART;VALUE=DATE:20261203",
            "RRULE:FREQ=WEEKLY;COUNT=6",
            "EXDATE;VALUE=DATE:20261231",
        ],
        [],
        "20261217",
        (2, 1),
    ),
}

REPORT = (
    f'<?xml version="1.0" encoding="utf-8"?><LS:recurrence-positions xmlns:LS="{LS}">'
    "<LS:cutoff>{cutoff}</LS:cutoff></LS:recurrence-positions>"
)


@pytest.fixture(autouse=True)
def _local_entitlements(settings):
    settings.ENTITLEMENTS_BACKEND = (
        "core.entitlements.backends.local.LocalEntitlementsBackend"
    )
    settings.ENTITLEMENTS_BACKEND_PARAMETERS = {}
    get_entitlements_backend.cache_clear()
    yield
    get_entitlements_backend.cache_clear()


def _vevent(uid, lines):
    return [
        "BEGIN:VEVENT",
        f"UID:{uid}",
        "DTSTAMP:20260101T000000Z",
        *lines,
        "END:VEVENT",
    ]


def _ics(uid, master, overrides):
    events = _vevent(uid, master)
    for recurrence_id, start in overrides:
        events += _vevent(uid, [recurrence_id, start])
    return "\r\n".join(
        [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//test//EN",
            *events,
            "END:VCALENDAR",
            "",
        ]
    )


def _client(user):
    client = APIClient()
    client.force_login(user)
    return client


def _event(master, overrides=()):
    """Store an event in a new calendar. Give the owner and the event path."""
    org = factories.OrganizationFactory(external_id=f"rp-{uuid4().hex[:8]}")
    owner = factories.UserFactory(
        email=f"rp-{uuid4().hex[:8]}@example.com", organization=org
    )
    calendar = CalendarService().create_calendar(owner, name="Positions")
    path = f"/caldav/{calendar.strip('/')}/event.ics"
    response = _client(owner).generic(
        "PUT", path, data=_ics("event", master, overrides), content_type="text/calendar"
    )
    assert response.status_code == 201, response.content
    return owner, path


def _report(user, path, cutoff):
    return _client(user).generic(
        "REPORT",
        path,
        data=REPORT.format(cutoff=cutoff),
        content_type="application/xml",
        HTTP_DEPTH="0",
    )


def _positions(response):
    assert response.status_code == 200, response.content
    root = ET.fromstring(response.content)
    return int(root.findtext(f"{{{LS}}}before")), int(
        root.findtext(f"{{{LS}}}excluded-from")
    )


@pytest.mark.parametrize("name", sorted(CASES))
def test_report_counts_the_positions(name):
    master, overrides, cutoff, expected = CASES[name]
    owner, path = _event(master, overrides)

    assert _positions(_report(owner, path, cutoff)) == expected


def test_report_refuses_a_read_only_sharee():
    owner, path = _event(PARIS_WEEKLY)
    sharee = factories.UserFactory(
        email=f"rp-{uuid4().hex[:8]}@example.com", organization=owner.organization
    )
    CalendarService().create_calendar(sharee, name="Own")
    before = {
        str(c.url)
        for c in CalDAVHTTPClient().get_dav_client(sharee).principal().calendars()
    }
    share = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<CS:share xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/">'
        f"<CS:set><D:href>mailto:{sharee.email}</D:href><CS:read/></CS:set></CS:share>"
    )
    response = _client(owner).generic(
        "POST", path.rsplit("/", 1)[0] + "/", data=share, content_type="application/xml"
    )
    assert response.status_code in (200, 204), response.content
    (shared,) = [
        c
        for c in CalDAVHTTPClient().get_dav_client(sharee).principal().calendars()
        if str(c.url) not in before
    ]
    shared_path = urlparse(str(shared.url)).path.split("/calendars/", 1)[1]
    sharee_path = f"/caldav/calendars/{shared_path.rstrip('/')}/event.ics"
    assert _client(sharee).get(sharee_path).status_code == 200

    assert _report(sharee, sharee_path, "20261217T080000Z").status_code == 403


@pytest.mark.parametrize("cutoff", ["20261217", "20261217T090000", "soon"])
def test_report_refuses_a_bad_cutoff(cutoff):
    owner, path = _event(PARIS_WEEKLY)

    assert _report(owner, path, cutoff).status_code == 400


def test_report_refuses_an_event_without_rrule():
    owner, path = _event(["DTSTART:20261203T090000Z"])

    assert _report(owner, path, "20261217T080000Z").status_code == 400
