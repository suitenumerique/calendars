# Contact search: suggest people and groups from La Suite Contacts

The attendee field of an event suggests contacts while the user types
(`GET /api/v1.0/contacts/?q=`). A contact is a person or a group. The
suggestions come from the contact search of django-lasuite
(`lasuite.contact_search`, setting `LASUITE_CONTACT_SEARCH`).

| Backend | Suggests | Shortest query |
|---|---|---|
| `core.contact_search.LocalContactSearchBackend` (default) | The active users of the organization of the user, by email or name | 3 characters |
| `core.contact_search.ContactsBackend` | The contacts and groups of the user in [La Suite Contacts](https://github.com/suitenumerique/contacts), most invited first | 1 character |

The browser calls Calendars only. Calendars calls Contacts.

## How the Contacts backend works

### Search

- Calendars calls `GET /external_api/v1.0/search/` of Contacts with the OIDC
  access token of the user. The token is in the session since the login.
- A person comes back with a name and an address. Calendars invites an
  address, so an account in Calendars changes nothing.
- A group comes back as one row, with its number of members. When the user
  picks it, Calendars lists its members
  (`GET /api/v1.0/contacts/groups/{id}/members/`) and adds each member that
  has an address as an attendee.
- If Contacts cannot answer (it is down, it is slow, or it refuses the
  token), the fallback backend answers. The default fallback is the local
  backend.

### Interactions

Contacts ranks a contact higher when the user invites that contact.
Calendars reports the interactions with
`POST /external_api/v1.0/interactions/`, kind `event_invite`.

- **People.** The CalDAV server tells Calendars to send an invitation
  email. After Calendars sends a first invitation (not an update), it
  reports the attendee to Contacts. This works for every CalDAV client, not
  only the web application. The task that sends the email has no user
  session. Thus Calendars uses a service channel of Contacts and names the
  organizer (`on_behalf_of`).
- **Groups.** Calendars reports the group when the user picks it, with the
  access token of the user.

A report that fails is logged. It never stops an invitation.

Limits:

- Each attendee is one report. Thus Contacts cannot give less weight to an
  event that has many attendees.
- Contacts refuses a report when the organizer is not one of its users.
- For an invitation that a mailbox sends, the organizer is the address of
  the mailbox. The report counts when a user has this address, which is the
  case for a personal mailbox. Contacts refuses the report of a shared
  mailbox.
- A group is reported when the user picks it, also if the user does not
  save the event.

## Configure Calendars

```shell
CONTACT_SEARCH_BACKEND=core.contact_search.ContactsBackend
CONTACT_SEARCH_BACKEND_PARAMETERS={"base_url": "https://contacts.example.org"}
# Optional. The backend that answers when Contacts cannot.
# lasuite.contact_search.backends.dummy.DummyContactSearchBackend finds nobody.
# CONTACT_SEARCH_FALLBACK_BACKEND=core.contact_search.LocalContactSearchBackend

# The search needs the access token of the user, and a refresh token.
OIDC_STORE_ACCESS_TOKEN=True
OIDC_STORE_REFRESH_TOKEN=True
OIDC_STORE_REFRESH_TOKEN_KEY=<key from bin/fernetkey>
# Less than the lifetime of an access token (300 seconds in Keycloak).
OIDC_RENEW_ID_TOKEN_EXPIRY_SECONDS=240

# The service channel that reports the invitations.
CONTACTS_CHANNEL_ID=<channel id>
CONTACTS_CHANNEL_API_KEY=<channel key>

# The field searches at each pause in the typing.
API_USERS_LIST_THROTTLE_RATE_BURST=120/minute
API_USERS_LIST_THROTTLE_RATE_SUSTAINED=1200/hour
```

Without `CONTACTS_CHANNEL_ID` and `CONTACTS_CHANNEL_API_KEY`, the search
works and Calendars does not report the invitations.

After a login, Calendars takes the access token as valid for
`OIDC_RENEW_ID_TOKEN_EXPIRY_SECONDS` (15 minutes by default), then refreshes
it. If the access tokens of the identity provider live for less time,
Contacts refuses the token in the meantime and the fallback backend answers.

Calendars refreshes the access token only when the user searches. The
refresh token stops with the session of the user at the identity provider.
In Keycloak, this session stops after 30 minutes without a refresh by
default. After that, the fallback backend answers until the next login.
Thus the session of the identity provider must have an idle time as long as
a session of Calendars.

`CONTACT_SEARCH_BACKEND_PARAMETERS` is a Python dict literal (`False`, not
`false`). It also accepts `timeout` (2 seconds), `verify_ssl`,
`keepalive_expiry` and `vendor_prefix`. See the
[django-lasuite guide](https://github.com/suitenumerique/django-lasuite/blob/main/documentation/how-to-use-contact-search-backend.md).

## Configure Contacts and the identity provider

- Calendars and Contacts must use the same identity provider.
- Contacts must accept the tokens of Calendars: add the OIDC client id of
  Calendars to `OIDC_RS_ALLOWED_AUDIENCES`. The default `EXTERNAL_API` of
  Contacts lets `calendars` report `event_invite`. If the client id is not
  `calendars`, add it to the `kinds` of `EXTERNAL_API`.
- The access tokens of Calendars must name Contacts in their audience. In
  Keycloak, add an audience mapper to the client of Calendars, with
  `contacts` as the included client audience. Without it, Contacts refuses
  the token and the fallback backend answers.
- Create the service channel in Contacts:

  ```shell
  python manage.py create_channel --name "Calendars interactions" \
    --scope-level global --scopes interactions:write
  ```

## Local development

The two development stacks have their own Keycloak. The simplest setup is
to log in to Calendars through the realm of Contacts, which has the same
test users.

1. In the Keycloak of Contacts (`http://localhost:8975`, realm `contacts`),
   create a confidential client `calendars` with the redirect URI
   `http://localhost:8931/*` and an audience mapper for `contacts`.
2. In Contacts, set `OIDC_RS_ALLOWED_AUDIENCES=drive,calendars` and create
   the service channel.
3. In `env.d/development/backend.local` of Calendars:

   ```shell
   OIDC_OP_JWKS_ENDPOINT=http://host.docker.internal:8975/realms/contacts/protocol/openid-connect/certs
   OIDC_OP_AUTHORIZATION_ENDPOINT=http://localhost:8975/realms/contacts/protocol/openid-connect/auth
   OIDC_OP_TOKEN_ENDPOINT=http://host.docker.internal:8975/realms/contacts/protocol/openid-connect/token
   OIDC_OP_USER_ENDPOINT=http://host.docker.internal:8975/realms/contacts/protocol/openid-connect/userinfo
   OIDC_OP_LOGOUT_ENDPOINT=http://localhost:8975/realms/contacts/protocol/openid-connect/logout
   OIDC_RP_CLIENT_ID=calendars
   OIDC_RP_CLIENT_SECRET=<secret of the client>

   CONTACT_SEARCH_BACKEND=core.contact_search.ContactsBackend
   CONTACT_SEARCH_BACKEND_PARAMETERS={"base_url": "http://host.docker.internal:8971"}
   OIDC_STORE_ACCESS_TOKEN=True
   OIDC_STORE_REFRESH_TOKEN=True
   OIDC_STORE_REFRESH_TOKEN_KEY=<key from bin/fernetkey>
   OIDC_RENEW_ID_TOKEN_EXPIRY_SECONDS=240
   CONTACTS_CHANNEL_ID=<channel id>
   CONTACTS_CHANNEL_API_KEY=<channel key>
   ```

Log in to Calendars as `user1` / `user1`. The attendee field suggests the
contacts and groups of `user1` from the demo data of Contacts
(`make demo` in Contacts).
