"""Tests for the contact search of the attendee field.

The search answers from the users of the organization by default, or from
La Suite Contacts. Calendars reports the sent invitations to Contacts.
"""

# pylint: disable=missing-function-docstring

import json
import time
from unittest.mock import patch

import httpx
import pytest
from rest_framework.test import APIClient

from core import factories
from core.services.calendar_invitation_service import CalendarInvitationService

pytestmark = pytest.mark.django_db

URL = "/api/v1.0/contacts/"
SEARCH_PATH = "/external_api/v1.0/search/"
INTERACTIONS_PATH = "/external_api/v1.0/interactions/"
GROUP_ID = "02e2a7a4-7d0c-4c59-9a37-0f5a53f0a5c1"
MEMBERS_PATH = f"/external_api/v1.0/groups/{GROUP_ID}/members/"
ACCESS_TOKEN = "user-access-token"

ICS_REQUEST = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//EN
METHOD:REQUEST
BEGIN:VEVENT
UID:contact-search-1
DTSTART:20260310T100000Z
DTEND:20260310T110000Z
SUMMARY:Team meeting
ORGANIZER:mailto:alice@example.com
ATTENDEE;RSVP=TRUE:mailto:bob@example.com
SEQUENCE:{sequence}
END:VEVENT
END:VCALENDAR"""


class FakeContacts:
    """La Suite Contacts as an httpx transport. It records the requests."""

    def __init__(self):
        self.calls = []
        self.answers = {}

    def handle(self, request):
        self.calls.append(request)
        answer = self.answers.get((request.method, request.url.path))
        if answer is None:
            raise httpx.ConnectError("Contacts is not reachable", request=request)
        status, body = answer
        return httpx.Response(status, json=body)

    def bodies(self, path):
        return [
            json.loads(call.content) for call in self.calls if call.url.path == path
        ]


@pytest.fixture(name="contacts")
def contacts_fixture(settings):
    """Use the Contacts backend against a fake Contacts."""
    fake = FakeContacts()
    settings.LASUITE_CONTACT_SEARCH = {
        "BACKEND": "core.contact_search.ContactsBackend",
        "PARAMETERS": {
            "base_url": "https://contacts.example.org",
            "transport": httpx.MockTransport(fake.handle),
        },
        "FALLBACK": {"BACKEND": "core.contact_search.LocalContactSearchBackend"},
    }
    settings.OIDC_STORE_ACCESS_TOKEN = True
    settings.CONTACTS_CHANNEL_ID = "channel-id"
    settings.CONTACTS_CHANNEL_API_KEY = "channel-key"
    return fake


def card(name, email=None, **extra):
    """Return a JSContact card as the search of Contacts returns it."""
    return {
        "@type": "Card",
        "version": "1.0",
        "uid": f"urn:uuid:{name}",
        "kind": "individual",
        "name": {"full": name},
        **({"emails": {"e1": {"address": email, "pref": 1}}} if email else {}),
        **extra,
    }


def logged_in_client(user):
    """Return a client with an OIDC access token in its session."""
    client = APIClient()
    client.force_login(
        user, backend="core.authentication.backends.OIDCAuthenticationBackend"
    )
    session = client.session
    session["oidc_access_token"] = ACCESS_TOKEN
    session["oidc_id_token_expiration"] = time.time() + 3600
    session.save()
    return client


def searcher():
    """Return a user that a search for "john" does not match."""
    return factories.UserFactory(
        email="camille.martin@example.com", full_name="Camille Martin"
    )


def send_invitation(sequence=0, **kwargs):
    return CalendarInvitationService().send_invitation(
        sender_email="mailto:alice@example.com",
        recipient_email="mailto:bob@example.com",
        method="REQUEST",
        icalendar_data=ICS_REQUEST.format(sequence=sequence),
        **kwargs,
    )


def test_search_refuses_anonymous_users():
    assert APIClient().get(URL, {"q": "john"}).status_code == 401


def test_search_suggests_the_users_of_the_organization_by_default():
    user = searcher()
    john = factories.UserFactory(
        email="john.doe@example.com",
        full_name="John Doe",
        organization=user.organization,
    )
    factories.UserFactory(email="john.other@example.com")

    response = logged_in_client(user).get(URL, {"q": "john"})

    assert response.status_code == 200
    assert response.json() == [
        {
            "kind": "user",
            "id": str(john.id),
            "email": "john.doe@example.com",
            "full_name": "John Doe",
        }
    ]


def test_search_needs_three_characters_by_default():
    user = searcher()
    factories.UserFactory(email="john.doe@example.com", organization=user.organization)

    assert logged_in_client(user).get(URL, {"q": "jo"}).json() == []


def test_search_suggests_the_contacts_and_groups_of_the_user(contacts):
    user = factories.UserFactory()
    # A contact stays an address when a user of Calendars has it.
    factories.UserFactory(email="felix@example.com", organization=user.organization)
    contacts.answers["GET", SEARCH_PATH] = (
        200,
        {
            "results": [
                card("Félix Marchand", "felix@example.com"),
                card(
                    "Conseil municipal",
                    uid=f"urn:uuid:{GROUP_ID}",
                    kind="group",
                    **{"numerique.gouv.fr:membersCount": 8},
                ),
            ]
        },
    )

    response = logged_in_client(user).get(URL, {"q": "f"})

    assert response.status_code == 200
    assert response.json() == [
        {
            "kind": "user",
            "id": "felix@example.com",
            "email": "felix@example.com",
            "full_name": "Félix Marchand",
        },
        {
            "kind": "group",
            "id": GROUP_ID,
            "name": "Conseil municipal",
            "email": "",
            "members_count": 8,
        },
    ]
    assert contacts.calls[0].headers["Authorization"] == f"Bearer {ACCESS_TOKEN}"
    assert contacts.calls[0].url.params["q"] == "f"


@pytest.mark.usefixtures("contacts")
def test_search_falls_back_on_the_organization_when_contacts_is_down():
    user = searcher()
    john = factories.UserFactory(
        email="john.doe@example.com", organization=user.organization
    )

    response = logged_in_client(user).get(URL, {"q": "john"})

    assert [result["id"] for result in response.json()] == [str(john.id)]


def test_group_members_are_listed_and_the_group_pick_is_reported(
    contacts, django_capture_on_commit_callbacks
):
    user = factories.UserFactory()
    contacts.answers["GET", MEMBERS_PATH] = (
        200,
        {
            "next": None,
            "results": [
                card("Amandine Aminoff", "amandine@example.com"),
                card("Louis Garnier"),
            ],
        },
    )
    contacts.answers["POST", INTERACTIONS_PATH] = (204, None)

    with django_capture_on_commit_callbacks(execute=True):
        response = logged_in_client(user).get(f"{URL}groups/{GROUP_ID}/members/")

    assert response.status_code == 200
    # A member without an address cannot be invited.
    assert response.json() == [
        {
            "kind": "user",
            "id": "amandine@example.com",
            "email": "amandine@example.com",
            "full_name": "Amandine Aminoff",
        }
    ]
    assert contacts.bodies(INTERACTIONS_PATH) == [
        {"kind": "event_invite", "items": [{"uid": f"urn:uuid:{GROUP_ID}"}]}
    ]
    assert contacts.calls[-1].headers["Authorization"] == f"Bearer {ACCESS_TOKEN}"


def test_group_members_answer_404_without_contacts():
    user = factories.UserFactory()

    response = logged_in_client(user).get(f"{URL}groups/{GROUP_ID}/members/")

    assert response.status_code == 404


def test_first_invitation_is_reported_for_the_organizer(contacts):
    contacts.answers["POST", INTERACTIONS_PATH] = (204, None)

    assert send_invitation() is True

    assert contacts.bodies(INTERACTIONS_PATH) == [
        {
            "kind": "event_invite",
            "on_behalf_of": "alice@example.com",
            "items": [{"email": "bob@example.com"}],
        }
    ]
    headers = contacts.calls[0].headers
    assert headers["X-Channel-Id"] == "channel-id"
    assert headers["X-API-Key"] == "channel-key"
    assert "Authorization" not in headers


def test_new_attendee_of_a_known_event_is_reported(contacts):
    contacts.answers["POST", INTERACTIONS_PATH] = (204, None)

    assert send_invitation(sequence=2, is_new_attendee=True) is True

    assert len(contacts.calls) == 1


def test_invitation_from_a_mailbox_is_reported(contacts, settings):
    # The mailbox of a user has the address of the user.
    settings.FEATURE_MESSAGES_INTEGRATION = True
    contacts.answers["POST", INTERACTIONS_PATH] = (204, None)

    with patch.object(
        CalendarInvitationService, "_send_via_messages", return_value=True
    ):
        assert send_invitation(is_mailbox=True) is True

    assert contacts.bodies(INTERACTIONS_PATH) == [
        {
            "kind": "event_invite",
            "on_behalf_of": "alice@example.com",
            "items": [{"email": "bob@example.com"}],
        }
    ]


def test_update_is_not_reported(contacts):
    assert send_invitation(sequence=2) is True

    assert contacts.calls == []


def test_invitation_is_not_reported_without_a_channel(contacts, settings):
    settings.CONTACTS_CHANNEL_API_KEY = None

    assert send_invitation() is True

    assert contacts.calls == []


def test_invitation_is_sent_when_contacts_refuses_the_report(contacts):
    # Contacts answers 403 when the organizer is not one of its users.
    contacts.answers["POST", INTERACTIONS_PATH] = (403, {"detail": "Unknown user."})

    assert send_invitation() is True

    assert len(contacts.calls) == 1


def test_invitation_is_sent_with_the_default_backend():
    assert send_invitation() is True
