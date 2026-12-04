"""Contact search backends of Calendars.

The attendee field suggests contacts through the contact search of
django-lasuite (``settings.LASUITE_CONTACT_SEARCH``).
"""

import logging

from django.conf import settings
from django.db.models import Q

import httpx
from lasuite.contact_search import contact_search
from lasuite.contact_search.backends import USER, ContactResult
from lasuite.contact_search.backends.base import BaseContactSearchBackend
from lasuite.contact_search.backends.lasuite_contacts import (
    INTERACTIONS_PATH,
    UID_PREFIX,
    LaSuiteContactsBackend,
)

from core import models

logger = logging.getLogger(__name__)

INTERACTION_KIND = "event_invite"


class LocalContactSearchBackend(BaseContactSearchBackend):
    """The active users of the organization of the user, by email or name."""

    # A shorter query lists too many users of the organization.
    min_query_length = 3

    def search(self, user, query, *, limit, access_token=None):
        """Search the users of the organization of the user."""
        if not user.organization_id or len(query) < self.min_query_length:
            return []
        users = (
            models.User.objects.filter(
                is_active=True, organization_id=user.organization_id
            )
            .filter(Q(email__icontains=query) | Q(full_name__icontains=query))
            .order_by("full_name", "email")[:limit]
        )
        return [
            ContactResult(
                kind=USER, email=found.email, name=found.full_name or "", user=found
            )
            for found in users
        ]


class ContactsBackend(LaSuiteContactsBackend):
    """The contacts and groups of the user in La Suite Contacts.

    Contacts ranks them by the invitations that Calendars reports.
    """

    def get_users_by_email(self, emails):
        """Match no address to a user. Calendars invites an address, not an account."""
        return {}

    def _report(self, body, headers):
        """Send one interaction to Contacts. A failure is logged, not raised."""
        try:
            response = self.client.post(
                INTERACTIONS_PATH,
                json={"kind": INTERACTION_KIND, **body},
                headers=headers,
            )
            response.raise_for_status()
        except httpx.HTTPError as exc:
            logger.warning("Contacts did not record an invitation: %s", exc)

    def record_share(self, user, emails=(), *, group_ids=(), access_token=None):
        """Report the groups that the user picked, with the token of the user.

        The addresses are not reported here. The invitation task reports each
        address when its invitation is sent.
        """
        items = [{"uid": f"{UID_PREFIX}{group_id}"} for group_id in group_ids]
        if not access_token or not items:
            return
        self._report({"items": items}, self._headers(access_token))

    def record_invitation(self, organizer_email, attendee_email):
        """Report an invitation that the organizer sent to an address.

        The invitation task has no user session. Thus the call uses the service
        channel, and names the organizer. Contacts refuses an organizer that
        is not one of its users.
        """
        channel_id = settings.CONTACTS_CHANNEL_ID
        api_key = settings.CONTACTS_CHANNEL_API_KEY
        if not channel_id or not api_key:
            return
        self._report(
            {"on_behalf_of": organizer_email, "items": [{"email": attendee_email}]},
            {"X-Channel-Id": channel_id, "X-API-Key": api_key},
        )


def report_invitation(organizer_email, attendee_email):
    """Tell the contact search backend that the organizer invited an address.

    The invitation is already sent. Thus a failure is logged, not raised.
    """
    try:
        record_invitation = getattr(contact_search, "record_invitation", None)
        if record_invitation is not None:
            record_invitation(organizer_email, attendee_email)
    except Exception:  # pylint: disable=broad-exception-caught
        logger.exception("Failed to report an invitation to the contact search")
