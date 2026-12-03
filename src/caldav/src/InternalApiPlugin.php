<?php
/**
 * InternalApiPlugin - Handles all /internal-api/ routes.
 *
 * Provides a clean namespace for internal operations (resource provisioning,
 * ICS import) that is completely separated from the CalDAV protocol namespace.
 *
 * Endpoints:
 *   POST   /internal-api/resources/              Create a resource principal
 *   DELETE /internal-api/resources/{resource_id}  Delete a resource principal
 *   POST   /internal-api/import/{user}/{calendar} Bulk import ICS events
 *   POST   /internal-api/calendars/               Create a calendar (and principal if needed)
 *   DELETE /internal-api/calendars/{calendar_uri} Delete a MAILBOX-owned calendar for everyone
 *   POST   /internal-api/sync-mailbox-acls/     Sync Messages ACL shares for one user
 *   POST   /internal-api/rsvp/                  Update attendee PARTSTAT by event UID
 *
 * Access control (defense in depth):
 *   1. Django proxy blocklist rejects /internal-api/ paths
 *   2. Requires X-LS-Internal-Api-Key header (different from X-LS-Api-Key used by proxy)
 *   3. Test coverage verifies the proxy rejects these paths
 */

namespace Calendars\SabreDav;

use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\DAV\UUIDUtil;
use Sabre\CalDAV\Backend\PDO as CalDAVBackend;
use Sabre\VObject;

class InternalApiPlugin extends ServerPlugin
{
    /** @var Server */
    protected $server;

    /** @var \PDO */
    private $pdo;

    /** @var CalDAVBackend */
    private $caldavBackend;

    /** @var string */
    private $apiKey;

    public function __construct(\PDO $pdo, CalDAVBackend $caldavBackend, string $apiKey)
    {
        $this->pdo = $pdo;
        $this->caldavBackend = $caldavBackend;
        $this->apiKey = $apiKey;
    }

    public function getPluginName()
    {
        return 'internal-api';
    }

    public function initialize(Server $server)
    {
        $this->server = $server;
        // Use method:* (not beforeMethod:*) so SabreDAV calls sendResponse()
        // for us after the handler returns false.
        $server->on('method:*', [$this, 'handleRequest'], 90);
    }

    /**
     * Intercept all requests under /internal-api/.
     *
     * @return bool|null false to stop event propagation, null to let
     *                   other handlers proceed.
     */
    public function handleRequest($request, $response)
    {
        $path = $request->getPath();

        // Only handle /internal-api/ routes
        if (strpos($path, 'internal-api/') !== 0 && $path !== 'internal-api') {
            return;
        }

        // Verify the dedicated internal API key header
        $headerValue = $request->getHeader('X-LS-Internal-Api-Key');
        if (!$headerValue || !hash_equals($this->apiKey, $headerValue)) {
            $response->setStatus(403);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Forbidden: missing or invalid X-LS-Internal-Api-Key header',
            ]));
            return false;
        }

        $method = $request->getMethod();

        // Route: POST /internal-api/resources/
        if ($method === 'POST' && preg_match('#^internal-api/resources/?$#', $path)) {
            $this->handleCreateResource($request, $response);
            return false;
        }

        // Route: GET /internal-api/resources/{resource_id}
        if ($method === 'GET' && preg_match('#^internal-api/resources/([a-zA-Z0-9-]+)$#', $path, $matches)) {
            $this->handleGetResource($request, $response, $matches[1]);
            return false;
        }

        // Route: DELETE /internal-api/resources/{resource_id}
        if ($method === 'DELETE' && preg_match('#^internal-api/resources/([a-zA-Z0-9-]+)$#', $path, $matches)) {
            $this->handleDeleteResource($request, $response, $matches[1]);
            return false;
        }

        // Route: POST /internal-api/users/delete
        if ($method === 'POST' && preg_match('#^internal-api/users/delete/?$#', $path)) {
            $body = json_decode($request->getBodyAsString(), true);
            $email = $body['email'] ?? null;
            if (!$email) {
                $response->setStatus(400);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode(['error' => 'email is required']));
                return false;
            }
            $this->handleDeleteUser($request, $response, $email);
            return false;
        }

        // Route: POST /internal-api/calendars/
        if ($method === 'POST' && preg_match('#^internal-api/calendars/?$#', $path)) {
            $this->handleCreateCalendar($request, $response);
            return false;
        }

        // Route: DELETE /internal-api/calendars/{calendar_uri}
        if ($method === 'DELETE' && preg_match('#^internal-api/calendars/([^/]+)$#', $path, $matches)) {
            $this->handleDeleteMailboxCalendar($request, $response, $matches[1]);
            return false;
        }

        // Route: POST /internal-api/sync-mailbox-acls/
        if ($method === 'POST' && preg_match('#^internal-api/sync-mailbox-acls/?$#', $path)) {
            $this->handleSyncMailboxAcls($request, $response);
            return false;
        }

        // Route: POST /internal-api/import/{principalUser}/{calendarUri}
        if ($method === 'POST' && preg_match('#^internal-api/import/([^/]+)/([^/]+)$#', $path, $matches)) {
            $this->handleImport($request, $response, urldecode($matches[1]), $matches[2]);
            return false;
        }

        // Route: GET /internal-api/channel-events/{channel_id}
        if ($method === 'GET' && preg_match('#^internal-api/channel-events/([0-9a-f-]+)$#i', $path, $matches)) {
            $this->handleListChannelEvents($response, $matches[1]);
            return false;
        }

        // Route: GET /internal-api/channel-events/{channel_id}/count
        if ($method === 'GET' && preg_match('#^internal-api/channel-events/([0-9a-f-]+)/count$#i', $path, $matches)) {
            $this->handleCountChannelEvents($response, $matches[1]);
            return false;
        }

        // Route: POST /internal-api/rsvp/
        if ($method === 'POST' && preg_match('#^internal-api/rsvp/?$#', $path)) {
            $this->handleRsvp($request, $response);
            return false;
        }

        // Route: DELETE /internal-api/channel-events/{channel_id}
        if ($method === 'DELETE' && preg_match('#^internal-api/channel-events/([0-9a-f-]+)$#i', $path, $matches)) {
            $this->handleDeleteChannelEvents($response, $matches[1]);
            return false;
        }

        $response->setStatus(404);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode([
            'error' => 'Not found',
        ]));
        return false;
    }

    /**
     * POST /internal-api/resources/
     * Create a resource principal and its default calendar.
     */
    /**
     * GET /internal-api/resources/{resource_id}
     *
     * Returns the resource principal's org_id. Used by Django's
     * verify_caldav_access to check cross-org resource access.
     */
    private function handleGetResource($request, $response, $resourceId)
    {
        $principalUri = 'principals/resources/' . $resourceId;
        try {
            $stmt = $this->pdo->prepare(
                'SELECT org_id FROM principals WHERE uri = ?'
            );
            $stmt->execute([$principalUri]);
            $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        } catch (\Exception $e) {
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Database error']));
            return;
        }

        if (!$row) {
            $response->setStatus(404);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Resource not found']));
            return;
        }

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode([
            'resource_id' => $resourceId,
            'org_id' => $row['org_id'],
        ]));
    }

    private function handleCreateResource($request, $response)
    {
        $body = json_decode($request->getBodyAsString(), true);
        if (!$body) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Invalid JSON body']));
            return false;
        }

        // Strong contract: all fields required. org_id is mandatory for
        // cross-org isolation; resource_type must be set explicitly.
        foreach (['resource_id', 'name', 'email', 'resource_type', 'org_id'] as $field) {
            if (empty($body[$field])) {
                $response->setStatus(400);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode([
                    'error' => 'Missing required field: ' . $field,
                ]));
                return false;
            }
        }

        $resourceId = $body['resource_id'];
        $name = $body['name'];
        $email = $body['email'];
        $resourceType = $body['resource_type'];
        $orgId = $body['org_id'];

        $principalUri = 'principals/resources/' . $resourceId;

        // Wrap principal + calendar creation in a transaction for atomicity
        $this->pdo->beginTransaction();
        try {
            // Insert principal with ON CONFLICT DO NOTHING
            $stmt = $this->pdo->prepare(
                'INSERT INTO principals (uri, email, displayname, calendar_user_type, org_id)'
                . ' VALUES (?, ?, ?, ?, ?)'
                . ' ON CONFLICT (uri) DO NOTHING'
            );
            $stmt->execute([$principalUri, $email, $name, $resourceType, $orgId]);

            if ($stmt->rowCount() === 0) {
                $this->pdo->rollBack();
                $response->setStatus(409);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode([
                    'error' => "Resource '$resourceId' already exists",
                ]));
                return false;
            }

            // Create default calendar
            $calendarUri = 'default';
            $this->caldavBackend->createCalendar(
                $principalUri,
                $calendarUri,
                [
                    '{DAV:}displayname' => $name,
                    '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set'
                        => new \Sabre\CalDAV\Xml\Property\SupportedCalendarComponentSet(['VEVENT']),
                ]
            );

            $this->pdo->commit();
        } catch (\Exception $e) {
            $this->pdo->rollBack();
            error_log("[InternalApiPlugin] Failed to create resource: " . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Failed to create resource',
            ]));
            return false;
        }

        $response->setStatus(201);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode([
            'principal_uri' => $principalUri,
            'email' => $email,
        ]));
        return false;
    }

    /**
     * DELETE /internal-api/resources/{resource_id}
     * Delete a resource principal, its calendars, and all associated data.
     */
    private function handleDeleteResource($request, $response, $resourceId)
    {
        $principalUri = 'principals/resources/' . $resourceId;
        $orgId = $request->getHeader('X-LS-Org-Id');

        // Strong contract: X-LS-Org-Id must be present (fail-closed).
        if (!$orgId) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'X-LS-Org-Id header is required',
            ]));
            return false;
        }

        // Look up the principal
        try {
            $stmt = $this->pdo->prepare(
                'SELECT email, org_id FROM principals WHERE uri = ?'
            );
            $stmt->execute([$principalUri]);
            $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        } catch (\Exception $e) {
            error_log("[InternalApiPlugin] Failed to look up principal: " . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to look up resource']));
            return false;
        }

        if (!$row) {
            $response->setStatus(404);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => "Resource '$resourceId' not found",
            ]));
            return false;
        }

        // Verify org scoping — fail-closed if the stored org is missing or
        // does not match the caller's X-LS-Org-Id.
        if (!$row['org_id'] || $orgId !== $row['org_id']) {
            $response->setStatus(403);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Cannot delete a resource from a different organization',
            ]));
            return false;
        }

        // Delete calendars and their objects
        try {
            $calendars = $this->caldavBackend->getCalendarsForUser($principalUri);
            foreach ($calendars as $calendar) {
                $this->caldavBackend->deleteCalendar($calendar['id']);
            }
        } catch (\Exception $e) {
            error_log("[InternalApiPlugin] Failed to delete calendars: " . $e->getMessage());
        }

        // Delete scheduling objects, principal rows
        $this->deletePrincipalRows($principalUri);

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode(['deleted' => true]));
        return false;
    }

    /**
     * Delete principal row and associated proxy/scheduling rows.
     */
    private function deletePrincipalRows($principalUri)
    {
        try {
            // Delete scheduling objects if the table exists
            $stmt = $this->pdo->prepare(
                "SELECT EXISTS ("
                . "  SELECT FROM information_schema.tables"
                . "  WHERE table_name = 'schedulingobjects'"
                . ")"
            );
            $stmt->execute();
            if ($stmt->fetchColumn()) {
                $del = $this->pdo->prepare(
                    'DELETE FROM schedulingobjects WHERE principaluri = ?'
                );
                $del->execute([$principalUri]);
            }

            // Delete principal and proxy rows
            $del = $this->pdo->prepare('DELETE FROM principals WHERE uri = ?');
            $del->execute([$principalUri]);

            $del = $this->pdo->prepare('DELETE FROM principals WHERE uri LIKE ?');
            $del->execute([$principalUri . '/%']);
        } catch (\Exception $e) {
            error_log("[InternalApiPlugin] Failed to delete principal rows: " . $e->getMessage());
        }
    }

    /**
     * POST /internal-api/users/delete
     * Delete a user principal and all their calendar data.
     * Body: {"email": "user@example.com"}
     */
    private function handleDeleteUser($request, $response, $email)
    {
        $principalUri = 'principals/users/' . $email;
        $orgId = $request->getHeader('X-LS-Org-Id');

        // Strong contract: X-LS-Org-Id must be present (fail-closed).
        if (!$orgId) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'X-LS-Org-Id header is required',
            ]));
            return false;
        }

        // Look up the principal
        try {
            $stmt = $this->pdo->prepare(
                'SELECT id, org_id FROM principals WHERE uri = ?'
            );
            $stmt->execute([$principalUri]);
            $row = $stmt->fetch(\PDO::FETCH_ASSOC);
        } catch (\Exception $e) {
            error_log("[InternalApiPlugin] Failed to look up user principal: " . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to look up user']));
            return false;
        }

        if (!$row) {
            // Principal doesn't exist — nothing to clean up
            $response->setStatus(200);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['deleted' => true, 'existed' => false]));
            return false;
        }

        // Verify org scoping — fail-closed if the stored org is missing or
        // does not match the caller's X-LS-Org-Id.
        if (!$row['org_id'] || $orgId !== $row['org_id']) {
            $response->setStatus(403);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Cannot delete a user from a different organization',
            ]));
            return false;
        }

        // Delete calendars and their objects
        try {
            $calendars = $this->caldavBackend->getCalendarsForUser($principalUri);
            foreach ($calendars as $calendar) {
                $this->caldavBackend->deleteCalendar($calendar['id']);
            }
        } catch (\Exception $e) {
            error_log("[InternalApiPlugin] Failed to delete user calendars: " . $e->getMessage());
        }

        // Delete scheduling objects, principal rows
        $this->deletePrincipalRows($principalUri);

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode(['deleted' => true, 'existed' => true]));
        return false;
    }

    /**
     * POST /internal-api/rsvp/
     * Find an event by UID across all calendars owned by a given email
     * (both principals/users/ and principals/mailboxes/) and update an
     * attendee's PARTSTAT. The given email must organize the event.
     * When the PARTSTAT changes, try to send a REPLY to the organizer.
     *
     * Body: {
     *   "organizer_email": "contact@company.com",
     *   "uid": "abc-123",
     *   "attendee_email": "bob@company.com",
     *   "partstat": "ACCEPTED"
     * }
     *
     * Responds 404 when the event or the attendee is not found, and 410
     * when the organizer cancelled the event.
     */
    private function handleRsvp($request, $response)
    {
        $body = json_decode($request->getBodyAsString(), true);
        if (!$body) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Invalid JSON body']));
            return false;
        }

        foreach (['organizer_email', 'uid', 'attendee_email', 'partstat'] as $field) {
            if (empty($body[$field])) {
                $response->setStatus(400);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode(['error' => "$field is required"]));
                return false;
            }
        }

        $email = strtolower($body['organizer_email']);
        $uid = $body['uid'];
        $attendeeEmail = strtolower($body['attendee_email']);
        $partstat = strtoupper($body['partstat']);

        if (!in_array($partstat, ['ACCEPTED', 'TENTATIVE', 'DECLINED'], true)) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Invalid partstat value']));
            return false;
        }

        $this->pdo->beginTransaction();
        try {
            $stmt = $this->pdo->prepare(
                'SELECT co.calendarid, ci.id AS instanceid, co.calendardata,'
                . ' co.uri AS event_uri'
                . ' FROM calendarobjects co'
                . ' JOIN calendarinstances ci ON ci.calendarid = co.calendarid AND ci.access = 1'
                . ' JOIN principals p ON p.uri = ci.principaluri'
                . ' WHERE co.uid = ? AND lower(p.email) = ?'
                . ' FOR UPDATE'
            );
            $stmt->execute([$uid, $email]);

            // The principal can also own an attendee copy of the meeting, for
            // example after a move to a calendar with another identity. Only
            // the event that the principal organizes takes the reply.
            $row = null;
            $oldIcal = null;
            $vcalendar = null;
            $vevent = null;
            foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $candidate) {
                $ical = $candidate['calendardata'];
                if (is_resource($ical)) {
                    $ical = stream_get_contents($ical);
                }
                $calendar = \Sabre\VObject\Reader::read($ical);
                // Without a master, for example one invited occurrence,
                // the first VEVENT takes the reply.
                $event = $calendar->getBaseComponent('VEVENT') ?? $calendar->VEVENT;
                $organizer = strtolower(preg_replace('/^mailto:/i', '', trim((string) $event?->ORGANIZER)));
                if ($organizer === $email) {
                    [$row, $oldIcal, $vcalendar, $vevent] = [$candidate, $ical, $calendar, $event];
                    break;
                }
            }

            if (!$row) {
                $this->pdo->rollBack();
                $response->setStatus(404);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode(['error' => 'Event not found']));
                return false;
            }

            // The organizer cancelled the event. A reply must not change it.
            if (strtoupper((string) $vevent->STATUS) === 'CANCELLED') {
                $this->pdo->rollBack();
                $response->setStatus(410);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode(['error' => 'Event cancelled']));
                return false;
            }

            $attendeeHref = null;
            foreach ($vevent->ATTENDEE as $attendee) {
                $mailto = strtolower(preg_replace('/^mailto:/i', '', trim((string) $attendee->getValue())));
                if ($mailto === $attendeeEmail) {
                    $attendee['PARTSTAT'] = $partstat;
                    $attendeeHref = $attendee->getNormalizedValue();
                    break;
                }
            }

            if (!$attendeeHref) {
                $this->pdo->rollBack();
                $response->setStatus(404);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode(['error' => 'Attendee not found in event']));
                return false;
            }

            $updated = $vcalendar->serialize();
            $summary = isset($vevent->SUMMARY) ? (string) $vevent->SUMMARY : '';

            // The request authenticates as the organizer, but the attendee
            // makes this change.
            if ($this->caldavBackend instanceof AuditCalDAVBackend) {
                $this->caldavBackend->setCurrentPrincipal($attendeeEmail);
            }
            $this->caldavBackend->updateCalendarObject(
                [(int) $row['calendarid'], (int) $row['instanceid']],
                $row['event_uri'],
                $updated
            );

            $this->pdo->commit();
        } catch (\Exception $e) {
            $this->pdo->rollBack();
            error_log('[InternalApiPlugin] RSVP failed: ' . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to process RSVP']));
            return false;
        }

        $this->sendRsvpReply($vcalendar, $vevent, $oldIcal, $attendeeHref);

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode([
            'updated' => true,
            'summary' => $summary,
        ]));
        return false;
    }

    /**
     * Try to send the reply of a web RSVP to the organizer.
     *
     * A direct backend write does not go through scheduling. The iTIP
     * broker makes the messages, and the iMIP plugin forwards them.
     * The broker makes no REPLY for an unchanged PARTSTAT, unless the
     * ORGANIZER has SCHEDULE-FORCE-SEND=REPLY.
     * $vevent is the updated VEVENT of $calendar.
     * Delivery is best effort. A failed reply does not roll back the
     * saved RSVP.
     */
    private function sendRsvpReply(
        VObject\Component\VCalendar $calendar,
        VObject\Component\VEvent $vevent,
        string $oldIcal,
        string $attendeeHref
    ) {
        $imipPlugin = $this->server->getPlugin('imip');
        if (!$imipPlugin) {
            return;
        }

        try {
            $recurrenceId = $this->recurrenceId($vevent);
            $broker = new VObject\ITip\Broker();
            $messages = $broker->parseEvent(
                $this->onlyComponent($calendar, $recurrenceId),
                $attendeeHref,
                $this->onlyComponent(VObject\Reader::read($oldIcal), $recurrenceId)
            );
            foreach ($messages as $message) {
                $imipPlugin->schedule($message);
            }
        } catch (\Throwable $e) {
            error_log('[InternalApiPlugin] RSVP reply failed: ' . $e->getMessage());
        }
    }

    /**
     * Return a copy of the calendar with one VEVENT only.
     *
     * $recurrenceId selects the VEVENT. Null selects the VEVENT without a
     * RECURRENCE-ID. The copy keeps the other components, for example
     * VTIMEZONE.
     *
     * A web RSVP changes one VEVENT. The broker keeps one status for the
     * full event and sets it from each component in turn, so the order
     * of the components matters. A cancelled override can suppress the
     * REPLY of the master.
     */
    private function onlyComponent(
        VObject\Component\VCalendar $calendar,
        ?string $recurrenceId
    ): VObject\Component\VCalendar {
        $copy = clone $calendar;
        foreach ($copy->select('VEVENT') as $vevent) {
            if ($this->recurrenceId($vevent) !== $recurrenceId) {
                $copy->remove($vevent);
            }
        }
        return $copy;
    }

    /**
     * Return the RECURRENCE-ID of a VEVENT as a UTC timestamp, or null.
     */
    private function recurrenceId(VObject\Component\VEvent $vevent): ?string
    {
        if (!isset($vevent->{'RECURRENCE-ID'})) {
            return null;
        }
        return $vevent->{'RECURRENCE-ID'}->getDateTime()
            ->setTimezone(new \DateTimeZone('UTC'))
            ->format('Ymd\THis\Z');
    }

    /**
     * POST /internal-api/calendars/
     * Create a calendar under a principal (creating the principal if needed).
     *
     * Unlike MKCALENDAR (which only works for the authenticated user's own
     * principal), this endpoint can create calendars under any principal
     * — including mailbox principals that no user logs in as.
     *
     * Each call creates a NEW calendar. The first call for a fresh
     * principal uses the URI ``default`` (so existing onboarding code
     * paths and bookmarks keep working); subsequent calls allocate a
     * fresh UUID URI. This means a user can have multiple calendars
     * backed by the same mailbox principal.
     *
     * Color is strictly personal: for mailbox calendars (where the
     * caller is not the principal) the picked ``color`` lands on the
     * caller's own sharee instance, never on the owner instance and
     * never propagated to other mailbox users. For individual calendars
     * (caller IS the principal) it lands on the owner instance — the
     * only one the caller has.
     *
     * Body: {
     *   "email": "contact@company.com",       (required) principal email
     *   "calendar_user_type": "INDIVIDUAL",   (required; INDIVIDUAL | MAILBOX)
     *   "org_id": "...",                       (required)
     *   "name": "Contact Team",               (optional, defaults to email)
     *   "color": "#dc3545",                   (optional, defaults to #3788d8)
     *   "caller_email": "alice@co",           (optional) For a MAILBOX
     *       calendar, a read-write sharee instance is created for this
     *       user with the chosen ``color``, also when the user email is
     *       the mailbox email. The user sees the calendar immediately,
     *       without a sync. An INDIVIDUAL calendar ignores this field.
     *   "caller_transparent": true,           (optional, defaults to false)
     *       Must be a boolean; null is invalid. When true, the sharee
     *       instance of ``caller_email`` starts transparent. It has no
     *       effect on an INDIVIDUAL calendar.
     * }
     */
    private function handleCreateCalendar($request, $response)
    {
        $body = json_decode($request->getBodyAsString(), true);
        if (!$body) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Invalid JSON body']));
            return false;
        }

        // Strong contract: email, calendar_user_type and org_id are
        // mandatory. Requiring org_id here prevents silently inserting a
        // NULL-org principal (which would bypass cross-org freebusy and
        // discovery isolation) and prevents an upsert from downgrading
        // MAILBOX → INDIVIDUAL.
        foreach (['email', 'calendar_user_type', 'org_id'] as $field) {
            if (empty($body[$field])) {
                $response->setStatus(400);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode([
                    'error' => 'Missing required field: ' . $field,
                ]));
                return false;
            }
        }

        $email = $body['email'];
        $calendarUserType = $body['calendar_user_type'];
        $orgId = $body['org_id'];
        $name = $body['name'] ?? $email;
        $color = $body['color'] ?? '#3788d8';
        $callerEmail = $body['caller_email'] ?? null;
        if ($callerEmail === '') {
            $callerEmail = null;
        }
        $callerTransparent = array_key_exists('caller_transparent', $body)
            ? $body['caller_transparent']
            : false;
        if (!is_bool($callerTransparent)) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Invalid field: caller_transparent (must be boolean)',
            ]));
            return false;
        }
        $isMailbox = ($calendarUserType === PrincipalBackend::TYPE_MAILBOX);
        $principalUri = ($isMailbox ? 'principals/mailboxes/' : 'principals/users/') . $email;
        $callerIsOwner = !$isMailbox
            && ($callerEmail === null || $callerEmail === $email);

        $this->pdo->beginTransaction();
        try {
            $stmt = $this->pdo->prepare(
                'INSERT INTO principals (uri, email, displayname, calendar_user_type, org_id)'
                . ' VALUES (?, ?, ?, ?, ?)'
                . ' ON CONFLICT (uri) DO UPDATE SET'
                . ' org_id = EXCLUDED.org_id,'
                . ' displayname = EXCLUDED.displayname'
            );
            $stmt->execute([$principalUri, $email, $name, $calendarUserType, $orgId]);

            // Serialize concurrent calls for the same principal: lock
            // the principal row so two simultaneous requests can't both
            // pick the URI ``default`` for the first calendar.
            $lockStmt = $this->pdo->prepare(
                'SELECT id FROM principals WHERE uri = ? FOR UPDATE'
            );
            $lockStmt->execute([$principalUri]);

            // First calendar gets the URI ``default`` (preserving
            // legacy onboarding URLs); subsequent calendars get a UUID.
            $existingCalendars = $this->caldavBackend->getCalendarsForUser($principalUri);
            $newUri = empty($existingCalendars) ? 'default' : UUIDUtil::getUUID();

            // For mailbox calendars the owner-side color is invisible
            // (no human logs in as the mailbox principal), so we store
            // a fixed default and put the caller's color on their own
            // sharee instance below. For individual calendars the
            // caller IS the owner, so the color goes directly on the
            // owner instance via the property map.
            $ownerColor = ($isMailbox && !$callerIsOwner) ? '#3788d8' : $color;
            $this->caldavBackend->createCalendar(
                $principalUri,
                $newUri,
                [
                    '{DAV:}displayname' => $name,
                    '{http://apple.com/ns/ical/}calendar-color' => $ownerColor,
                    '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set'
                        => new \Sabre\CalDAV\Xml\Property\SupportedCalendarComponentSet(['VEVENT']),
                ]
            );

            // Mailbox path: also create the caller's own sharee
            // instance now with their picked color, so they see the
            // calendar in their UI immediately and the color is theirs
            // alone (sync-mailbox-acls will fan out to other users with
            // the default color).
            //
            // ``callerCalendarUri`` is the URI the caller will use to
            // read the calendar from THEIR own principal home — it's
            // the freshly-allocated UUID for the sharee row, not the
            // owner-side ``$newUri``. We surface it in the response so
            // callers (Python setup service, tests) don't have to do
            // a follow-up PROPFIND just to discover it.
            $callerCalendarUri = $newUri;
            if ($isMailbox && !$callerIsOwner && $callerEmail !== null) {
                $cidStmt = $this->pdo->prepare(
                    'SELECT calendarid FROM calendarinstances'
                    . ' WHERE principaluri = ? AND uri = ?'
                );
                $cidStmt->execute([$principalUri, $newUri]);
                $calendarId = (int) $cidStmt->fetchColumn();

                $callerPrincipal = 'principals/users/' . $callerEmail;
                $callerCalendarUri = UUIDUtil::getUUID();
                $sharee = $this->pdo->prepare(
                    'INSERT INTO calendarinstances'
                    . ' (calendarid, principaluri, access, uri, displayname,'
                    . '  calendarcolor, share_href, share_displayname,'
                    . '  share_invitestatus, transparent, is_sync_managed)'
                    . ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, 2, ?, TRUE)'
                );
                $sharee->execute([
                    $calendarId,
                    $callerPrincipal,
                    PrincipalBackend::ACCESS_READ_WRITE,
                    $callerCalendarUri,
                    $name,
                    $color,
                    'mailto:' . $callerEmail,
                    $callerEmail,
                    $callerTransparent ? 1 : 0,
                ]);
            }

            $this->pdo->commit();
        } catch (\Exception $e) {
            $this->pdo->rollBack();
            error_log("[InternalApiPlugin] Failed to create calendar: " . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to create calendar']));
            return false;
        }

        $response->setStatus(201);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode([
            'principal_uri' => $principalUri,
            'email' => $email,
            'calendar_uri' => $newUri,
            'caller_calendar_uri' => $callerCalendarUri,
            'created' => true,
        ]));
        return false;
    }

    /**
     * DELETE /internal-api/calendars/{calendar_uri}
     * Delete a MAILBOX-owned calendar for every mailbox user. A plain
     * CalDAV DELETE cannot do this, because nobody signs in as the
     * mailbox principal (see handleCreateCalendar). Django checks that
     * the caller is an admin of the mailbox before it calls this
     * endpoint. This handler finds the calendar from the caller's own
     * (sharee) instance. It deletes the calendar only if the calendar
     * is MAILBOX-owned and belongs to the mailbox that Django checked.
     * It fails closed on a mismatched or forged request.
     *
     * ``$calendarUri`` is the URI the caller reads the calendar at
     * under their own principal (``calendars/users/{caller}/{uri}/``),
     * not the owner-side URI — the caller never sees the latter.
     *
     * Body: {"mailbox_email": "contact@company.com"}
     */
    private function handleDeleteMailboxCalendar($request, $response, $calendarUri)
    {
        $body = json_decode($request->getBodyAsString(), true) ?: [];
        $mailboxEmail = $body['mailbox_email'] ?? null;
        if (!is_string($mailboxEmail) || $mailboxEmail === '') {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'mailbox_email is required']));
            return false;
        }

        $callerEmail = $request->getHeader('X-LS-User');
        $orgId = $request->getHeader('X-LS-Org-Id');
        if (!$callerEmail || !$orgId) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'X-LS-User and X-LS-Org-Id headers are required',
            ]));
            return false;
        }

        $callerPrincipalUri = 'principals/users/' . $callerEmail;
        $calendarInfo = $this->resolveCalendarInfo($callerPrincipalUri, $calendarUri);
        if ($calendarInfo === null) {
            $response->setStatus(404);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Calendar not found']));
            return false;
        }
        // SabreDAV calendar ids are [calendarId, instanceId] pairs.
        $id = $calendarInfo['id'];
        $calendarId = is_array($id) ? $id[0] : $id;

        // Resolve the owner instance to verify this is really a
        // MAILBOX-owned calendar belonging to the mailbox Django
        // already checked the caller's role against.
        try {
            $stmt = $this->pdo->prepare(
                'SELECT ci.id AS instance_id, p.email, p.calendar_user_type, p.org_id'
                . ' FROM calendarinstances ci'
                . ' JOIN principals p ON p.uri = ci.principaluri'
                . ' WHERE ci.calendarid = ? AND ci.access = 1'
            );
            $stmt->execute([$calendarId]);
            $owner = $stmt->fetch(\PDO::FETCH_ASSOC);
        } catch (\Exception $e) {
            error_log('[InternalApiPlugin] Failed to look up calendar owner: ' . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to look up calendar']));
            return false;
        }

        if (!$owner || $owner['calendar_user_type'] !== PrincipalBackend::TYPE_MAILBOX) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Not a mailbox-owned calendar']));
            return false;
        }

        if (strcasecmp($owner['email'], $mailboxEmail) !== 0) {
            $response->setStatus(403);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Calendar does not belong to the given mailbox',
            ]));
            return false;
        }

        // Fail-closed org check — same contract as handleDeleteResource
        // and handleDeleteUser.
        if (!$owner['org_id'] || $orgId !== $owner['org_id']) {
            $response->setStatus(403);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Cannot delete a calendar from a different organization',
            ]));
            return false;
        }

        // Owner-branch delete: wipes calendarobjects, calendarchanges,
        // and every calendarinstances row (owner + every sharee) for
        // this calendarid — not just the caller's own row.
        try {
            // Pass the owner instance: SabreDAV deletes only the given
            // instance when it is not the owner instance.
            $this->caldavBackend->deleteCalendar([$calendarId, (int) $owner['instance_id']]);
        } catch (\Exception $e) {
            error_log('[InternalApiPlugin] Failed to delete mailbox calendar: ' . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to delete calendar']));
            return false;
        }

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode(['deleted' => true]));
        return false;
    }

    /**
     * POST /internal-api/sync-mailbox-acls/
     * Batch sync Messages ACLs to CalDAV shares for multiple users at once.
     *
     * Body: {
     *   "shares": [
     *     {"user_email": "alice@co", "mailbox_email": "contact@co",
     *      "privilege": "read-write"},
     *     {"user_email": "bob@co", "mailbox_email": "contact@co",
     *      "privilege": "read", "transparent": true}
     *   ],
     *   "full_sync_users": ["alice@co"]
     * }
     *
     * Each share entry grants access at the **mailbox** level: the
     * privilege is fanned out to every owner calendar that lives under
     * the mailbox principal. A single mailbox can back several
     * calendars (the second create allocates a UUID URI), and Messages
     * tracks access per mailbox — not per calendar — so the share
     * naturally applies to all of them.
     *
     * "transparent" is optional and defaults to false. It must be a
     * boolean; null is invalid. It applies only when the sync creates
     * the instance.
     *
     * "shares" is a flat list of all desired sync-managed shares.
     * "full_sync_users" lists users whose stale shares should be removed
     * (users not in this list only get additive upserts).
     */
    private function handleSyncMailboxAcls($request, $response)
    {
        $body = json_decode($request->getBodyAsString(), true);
        if (!$body) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Invalid JSON body']));
            return false;
        }

        // Strong contract: shares must be an array (may be empty for
        // full-sync-only calls); full_sync_users must be an array.
        if (!array_key_exists('shares', $body) || !is_array($body['shares'])) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Missing or invalid field: shares (must be array)',
            ]));
            return false;
        }
        if (array_key_exists('full_sync_users', $body)
            && !is_array($body['full_sync_users'])
        ) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode([
                'error' => 'Invalid field: full_sync_users (must be array)',
            ]));
            return false;
        }

        $shares = $body['shares'];
        $fullSyncUsers = array_flip($body['full_sync_users'] ?? []);

        // Validate each share entry strictly.
        foreach ($shares as $i => $share) {
            if (!is_array($share)) {
                $response->setStatus(400);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode([
                    'error' => "shares[$i] must be an object",
                ]));
                return false;
            }
            foreach (['user_email', 'mailbox_email', 'privilege'] as $f) {
                if (empty($share[$f])) {
                    $response->setStatus(400);
                    $response->setHeader('Content-Type', 'application/json');
                    $response->setBody(json_encode([
                        'error' => "shares[$i] missing required field: $f",
                    ]));
                    return false;
                }
            }
            if (array_key_exists('transparent', $share)
                && !is_bool($share['transparent'])) {
                $response->setStatus(400);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode([
                    'error' => "shares[$i] invalid transparent: must be boolean",
                ]));
                return false;
            }
            if (!in_array($share['privilege'], ['read', 'read-write'], true)) {
                $response->setStatus(400);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode([
                    'error' => "shares[$i] invalid privilege: "
                        . "must be 'read' or 'read-write'",
                ]));
                return false;
            }
        }
        $privilegeMap = [
            'read' => PrincipalBackend::ACCESS_READ,
            'read-write' => PrincipalBackend::ACCESS_READ_WRITE,
        ];

        $this->pdo->beginTransaction();
        try {
            // 1. Batch-fetch all owner calendar instances (one query).
            // Indexed by mailbox email so a single share entry can fan
            // out to every calendar under that mailbox principal — a
            // mailbox can back several calendars (the second create
            // allocates a UUID URI) and Messages tracks access at the
            // mailbox level, not per calendar.
            $mailboxEmails = array_unique(
                array_filter(array_column($shares, 'mailbox_email'))
            );
            $ownerCalendarsByMailbox = []; // mailbox_email → [row, ...]
            if ($mailboxEmails) {
                $ownerPrincipals = array_map(
                    fn($e) => 'principals/mailboxes/' . $e,
                    $mailboxEmails
                );
                $ph = implode(',', array_fill(0, count($ownerPrincipals), '?'));
                // INVARIANT: sync-managed rows must only ever land under
                // a MAILBOX-owned calendar. ``MailboxPlugin::restrictSharing``
                // and ``ShareAccessPlugin::afterPost`` rely on this — if a
                // sync-managed row existed on an INDIVIDUAL calendar, manual
                // CS:share/CS:remove ops would silently overwrite it. We
                // enforce the invariant at the source by JOINing on the
                // owning principal's ``calendar_user_type``: a caller that
                // accidentally (or maliciously) passes an INDIVIDUAL
                // ``mailbox_email`` gets zero rows back and the share entry
                // is silently dropped instead of producing a malformed row.
                $stmt = $this->pdo->prepare(
                    'SELECT ci.calendarid, ci.principaluri, ci.uri, ci.displayname, ci.calendarcolor '
                    . 'FROM calendarinstances ci '
                    . 'JOIN principals p ON p.uri = ci.principaluri '
                    . 'WHERE ci.principaluri IN (' . $ph . ') '
                    . '  AND ci.access = 1 '
                    . '  AND p.calendar_user_type = \'' . PrincipalBackend::TYPE_MAILBOX . '\''
                );
                $stmt->execute($ownerPrincipals);
                foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                    $email = str_replace('principals/mailboxes/', '', $row['principaluri']);
                    $ownerCalendarsByMailbox[$email][] = $row;
                }
            }

            // 2. Collect all involved user emails
            $allUserEmails = array_unique(array_merge(
                array_filter(array_column($shares, 'user_email')),
                array_keys($fullSyncUsers)
            ));
            if (empty($allUserEmails)) {
                $this->pdo->commit();
                $response->setStatus(200);
                $response->setHeader('Content-Type', 'application/json');
                $response->setBody(json_encode(['active' => []]));
                return false;
            }

            // 3. Batch-fetch existing sync-managed shares for all users (one query)
            $userPrincipals = array_map(
                fn($e) => 'principals/users/' . $e,
                $allUserEmails
            );
            $ph = implode(',', array_fill(0, count($userPrincipals), '?'));
            $stmt = $this->pdo->prepare(
                'SELECT id, principaluri, calendarid, access FROM calendarinstances '
                . 'WHERE principaluri IN (' . $ph . ') AND is_sync_managed = TRUE'
            );
            $stmt->execute($userPrincipals);
            // existing[principaluri][calendarid] → row
            $existing = [];
            foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                $existing[$row['principaluri']][(int)$row['calendarid']] = $row;
            }

            // 4. Group desired shares by user. Each input share fans out
            // to every owner calendar under the mailbox principal, so a
            // single (user, mailbox, privilege) entry yields one
            // desired/active row per concrete calendar.
            // desired[principaluri][calendarid] → {access, uri, displayname}
            $desired = [];
            $active = [];
            foreach ($shares as $share) {
                $userEmail = $share['user_email'];
                $mailboxEmail = $share['mailbox_email'];
                $privilege = $share['privilege'];

                $mailboxCalendars = $ownerCalendarsByMailbox[$mailboxEmail] ?? [];
                if (empty($mailboxCalendars)) {
                    continue;
                }

                $principal = 'principals/users/' . $userEmail;
                $access = $privilegeMap[$privilege];

                foreach ($mailboxCalendars as $ownerCal) {
                    $calendarId = (int)$ownerCal['calendarid'];
                    $desired[$principal][$calendarId] = [
                        'access' => $access,
                        'displayname' => $ownerCal['displayname'],
                        'share_href' => 'mailto:' . $userEmail,
                        'share_displayname' => $userEmail,
                        'color' => '#3788d8',
                        'transparent' => ($share['transparent'] ?? false) ? 1 : 0,
                    ];
                    $active[] = [
                        'user_email' => $userEmail,
                        'mailbox_email' => $mailboxEmail,
                        'calendar_uri' => $ownerCal['uri'],
                        'privilege' => $privilege,
                    ];
                }
            }

            // 5. Prepare upsert statement (reused across all users).
            // The update does not touch the color and ``transparent``,
            // so the choices of the user stay.
            $upsertStmt = $this->pdo->prepare(
                'INSERT INTO calendarinstances '
                . '(calendarid, principaluri, access, uri, displayname, calendarcolor, '
                . 'share_href, share_displayname, share_invitestatus, transparent, is_sync_managed) '
                . 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, 2, ?, TRUE) '
                . 'ON CONFLICT (principaluri, calendarid) '
                . 'DO UPDATE SET access = EXCLUDED.access, share_href = EXCLUDED.share_href, '
                . 'is_sync_managed = TRUE'
            );

            // 6. Apply diff per user
            $staleIds = [];
            foreach ($allUserEmails as $userEmail) {
                $principal = 'principals/users/' . $userEmail;
                $userExisting = $existing[$principal] ?? [];
                $userDesired = $desired[$principal] ?? [];

                // Upsert changed/new shares
                foreach ($userDesired as $calendarId => $d) {
                    if (isset($userExisting[$calendarId])
                        && (int)$userExisting[$calendarId]['access'] === $d['access']) {
                        continue;
                    }
                    // UUID for the uri column (same as SabreDAV's native CS:share).
                    // Only used on first INSERT; (principaluri, calendarid)
                    // unique index handles upsert — existing URI is preserved.
                    $upsertStmt->execute([
                        $calendarId, $principal, $d['access'], UUIDUtil::getUUID(),
                        $d['displayname'], $d['color'],
                        $d['share_href'], $d['share_displayname'],
                        $d['transparent'],
                    ]);
                }

                // Collect stale shares (only for full_sync users)
                if (isset($fullSyncUsers[$userEmail])) {
                    foreach ($userExisting as $calendarId => $row) {
                        if (!isset($userDesired[$calendarId])) {
                            $staleIds[] = $row['id'];
                        }
                    }
                }
            }

            // 7. Batch delete stale shares (one query)
            if ($staleIds) {
                $ph = implode(',', array_fill(0, count($staleIds), '?'));
                $stmt = $this->pdo->prepare(
                    'DELETE FROM calendarinstances WHERE id IN (' . $ph . ')'
                );
                $stmt->execute($staleIds);
            }

            $this->pdo->commit();
        } catch (\Exception $e) {
            $this->pdo->rollBack();
            error_log("[InternalApiPlugin] Failed to sync mailbox ACLs: " . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to sync mailbox ACLs']));
            return false;
        }

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode(['active' => $active]));
        return false;
    }


    /**
     * POST /internal-api/import/{principalUser}/{calendarUri}
     * Bulk import events from a multi-event ICS file.
     */
    private function handleImport($request, $response, $principalUser, $calendarUri)
    {
        $principalUri = 'principals/users/' . $principalUser;

        // Look up calendarId AND the calendar's supported component set
        // — we need to enforce the latter on every imported component
        // because this endpoint short-circuits straight to the backend,
        // bypassing CalDAV\Plugin::validateICalendar (which is what
        // enforces the constraint on the HTTP PUT path).
        $calendarInfo = $this->resolveCalendarInfo($principalUri, $calendarUri);
        if ($calendarInfo === null) {
            $response->setStatus(404);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Calendar not found']));
            return false;
        }
        // This endpoint writes directly to the backend, so it skips the
        // ACL checks of a CalDAV PUT. Only the owner and read-write
        // sharees can add events.
        $writeAccess = [
            SharingPlugin::ACCESS_SHAREDOWNER,
            SharingPlugin::ACCESS_NOTSHARED,
            SharingPlugin::ACCESS_READWRITE,
        ];
        if (!in_array($calendarInfo['access'], $writeAccess, true)) {
            $response->setStatus(403);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'No write access to this calendar']));
            return false;
        }
        $calendarId = $calendarInfo['id'];
        $supportedComponents = $calendarInfo['supportedComponents'];

        // Read and parse the raw ICS body
        $icsBody = $request->getBodyAsString();
        if (empty($icsBody)) {
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Empty request body']));
            return false;
        }

        try {
            $vcal = VObject\Reader::read($icsBody);
        } catch (\Exception $e) {
            error_log("[InternalApiPlugin] Failed to parse ICS: " . $e->getMessage());
            $response->setStatus(400);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to parse ICS file']));
            return false;
        }

        // Validate and auto-repair (fixes missing VALARM ACTION, etc.)
        $vcal->validate(VObject\Component::REPAIR);

        // Split by UID using the stream-based splitter
        $stream = fopen('php://temp', 'r+');
        fwrite($stream, $vcal->serialize());
        rewind($stream);

        $splitter = new VObject\Splitter\ICalendar($stream);

        $totalEvents = 0;
        $importedCount = 0;
        $duplicateCount = 0;
        $skippedCount = 0;
        $filteredCount = 0;
        // Titles of events that were filtered out because their
        // component type isn't in the calendar's supported set. Capped
        // at 100 so a hostile import can't blow up the response.
        $filteredTitles = [];
        $errors = [];

        $auditContext = $this->server->getPlugin('audit-context');
        if ($auditContext instanceof AuditContextPlugin) {
            $auditContext->applyChannel();
        }

        try {
            while ($splitVcal = $splitter->getNext()) {
                $totalEvents++;

                try {
                    // Filter components whose type is not in the
                    // calendar's supported-calendar-component-set.
                    // Counts as skipped (NOT an error) and the event
                    // SUMMARY is added to the filteredTitles list so
                    // the frontend can show "X events were filtered".
                    $componentType = $this->detectComponentType($splitVcal);
                    if (
                        $componentType !== null
                        && !in_array($componentType, $supportedComponents, true)
                    ) {
                        $skippedCount++;
                        $filteredCount++;
                        if (count($filteredTitles) < 100) {
                            $title = $this->extractTitle($splitVcal, $componentType);
                            $filteredTitles[] = $title;
                        }
                        continue;
                    }

                    // Extract UID from the first VEVENT
                    $uid = null;
                    foreach ($splitVcal->VEVENT as $vevent) {
                        if (isset($vevent->UID)) {
                            $uid = (string)$vevent->UID;
                            break;
                        }
                    }

                    if (!$uid) {
                        $uid = \Sabre\DAV\UUIDUtil::getUUID();
                    }

                    // Skip recurring events whose rule set yields zero
                    // instances (e.g. every occurrence EXDATE'd). On bulk
                    // import these are no-ops the user excluded entirely,
                    // so we drop them silently rather than materialize a
                    // surprise one-off. We must check this BEFORE
                    // sanitizeAndCheckSize: the CalendarSanitizer strips a
                    // dead recurrence down to its master occurrence (the
                    // right call for a live PUT/sync client, which must
                    // not 500), which would otherwise turn this skip into
                    // an import.
                    if ($this->recurrenceSetIsEmpty($splitVcal)) {
                        $skippedCount++;
                        continue;
                    }

                    // Sanitize event data (strip attachments, truncate descriptions)
                    $this->sanitizeAndCheckSize($splitVcal);

                    $objectUri = $uid . '.ics';
                    $data = $splitVcal->serialize();

                    $this->caldavBackend->createCalendarObject(
                        $calendarId,
                        $objectUri,
                        $data
                    );
                    $importedCount++;
                } catch (\Exception $e) {
                    $msg = $e->getMessage();
                    $summary = '';
                    if (isset($splitVcal->VEVENT) && isset($splitVcal->VEVENT->SUMMARY)) {
                        $summary = (string)$splitVcal->VEVENT->SUMMARY;
                    }

                    if (strpos($msg, '23505') !== false) {
                        $duplicateCount++;
                    } elseif (strpos($msg, 'valid instances') !== false) {
                        $skippedCount++;
                    } else {
                        $skippedCount++;
                        if (count($errors) < 10) {
                            $errors[] = [
                                'uid' => $uid ?? 'unknown',
                                'summary' => $summary,
                                'error' => $msg,
                            ];
                        }
                        error_log(
                            "[InternalApiPlugin] Failed to import event "
                            . "uid=" . ($uid ?? 'unknown')
                            . " summary={$summary}: {$msg}"
                        );
                    }
                }
            }
        } finally {
            fclose($stream);
            if ($auditContext instanceof AuditContextPlugin) {
                $auditContext->clearChannel();
            }
        }

        error_log(
            "[InternalApiPlugin] Import complete: "
            . "{$importedCount} imported, "
            . "{$duplicateCount} duplicates, "
            . "{$skippedCount} skipped ({$filteredCount} filtered by component-set) "
            . "out of {$totalEvents} total"
        );

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode([
            'total_events' => $totalEvents,
            'imported_count' => $importedCount,
            'duplicate_count' => $duplicateCount,
            'skipped_count' => $skippedCount,
            'filtered_count' => $filteredCount,
            'filtered' => $filteredTitles,
            'errors' => $errors,
        ]));

        return false;
    }

    /**
     * Pull a human-readable title from a split VCALENDAR for the
     * import response. Falls back to the UID, then a placeholder.
     */
    private function extractTitle(VObject\Component\VCalendar $vcal, string $componentType): string
    {
        if (!isset($vcal->{$componentType})) {
            return 'Untitled';
        }
        foreach ($vcal->{$componentType} as $component) {
            if (isset($component->SUMMARY)) {
                $summary = trim((string)$component->SUMMARY);
                if ($summary !== '') {
                    return $summary;
                }
            }
            if (isset($component->UID)) {
                $uid = trim((string)$component->UID);
                if ($uid !== '') {
                    return $uid;
                }
            }
            break;
        }
        return 'Untitled';
    }

    /**
     * Sanitize a split VCALENDAR before import and enforce max resource size.
     */
    private function sanitizeAndCheckSize(VObject\Component\VCalendar $vcal)
    {
        $sanitizer = $this->server->getPlugin('calendar-sanitizer');
        if ($sanitizer) {
            $sanitizer->sanitizeVCalendar($vcal);
            $sanitizer->checkResourceSize($vcal);
        }
    }

    /**
     * True if the calendar's recurring master expands to zero instances
     * (e.g. every occurrence EXDATE'd). vobject's EventIterator throws
     * NoInstancesException for such a set; we use that as the signal.
     *
     * Non-recurring events, and any case we can't evaluate, return false
     * (i.e. "not known-empty") so the normal import path runs.
     */
    private function recurrenceSetIsEmpty(VObject\Component\VCalendar $vcal): bool
    {
        if (!isset($vcal->VEVENT)) {
            return false;
        }
        $uid = null;
        $hasRecurrence = false;
        foreach ($vcal->VEVENT as $vevent) {
            if (isset($vevent->RRULE) || isset($vevent->RDATE)) {
                $hasRecurrence = true;
            }
            if ($uid === null && isset($vevent->UID)) {
                $uid = (string)$vevent->UID;
            }
        }
        if (!$hasRecurrence || $uid === null) {
            return false;
        }
        try {
            $it = new VObject\Recur\EventIterator($vcal, $uid);
            $it->getDtStart();
            return false;
        } catch (VObject\Recur\NoInstancesException $e) {
            return true;
        } catch (\Exception $e) {
            // Can't evaluate (malformed, missing DTSTART, …) — let the
            // normal import path handle/skip it.
            return false;
        }
    }

    /**
     * GET /internal-api/channel-events/{channel_id}
     * List events associated with a channel.
     */
    private function handleListChannelEvents($response, string $channelId)
    {
        try {
            $stmt = $this->pdo->prepare(
                'SELECT co.uid, co.uri, co.calendarid, co.created_by, co.created_at, '
                . "ci.principaluri, '/' || 'calendars/' || "
                . "CASE WHEN ci.principaluri LIKE 'principals/users/%' THEN 'users' "
                . "WHEN ci.principaluri LIKE 'principals/mailboxes/%' THEN 'mailboxes' "
                . "ELSE 'resources' END "
                . "|| '/' || SPLIT_PART(ci.principaluri, '/', 3) || '/' || ci.uri || '/' AS calendar_path "
                . 'FROM calendarobjects co '
                . 'JOIN calendarinstances ci ON ci.calendarid = co.calendarid AND ci.access = 1 '
                . 'WHERE co.channel_id = ?::uuid '
                . 'ORDER BY co.created_at DESC'
            );
            $stmt->execute([$channelId]);
            $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        } catch (\Exception $e) {
            error_log('[InternalApiPlugin] Failed to list channel events: ' . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to list events']));
            return;
        }

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode(['events' => $rows]));
    }

    /**
     * GET /internal-api/channel-events/{channel_id}/count
     * Count events associated with a channel.
     */
    private function handleCountChannelEvents($response, string $channelId)
    {
        try {
            $stmt = $this->pdo->prepare(
                'SELECT COUNT(*) FROM calendarobjects WHERE channel_id = ?::uuid'
            );
            $stmt->execute([$channelId]);
            $count = (int) $stmt->fetchColumn();
        } catch (\Exception $e) {
            error_log('[InternalApiPlugin] Failed to count channel events: ' . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to count events']));
            return;
        }

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode(['count' => $count]));
    }

    /**
     * DELETE /internal-api/channel-events/{channel_id}
     * Delete all events associated with a channel.
     *
     * Uses the CalDAV backend's deleteCalendarObject() so that sync tokens
     * are properly updated. Does NOT trigger scheduling side-effects.
     */
    private function handleDeleteChannelEvents($response, string $channelId)
    {
        try {
            // Join calendarinstances to get the instanceId required by
            // deleteCalendarObject([$calendarId, $instanceId], $uri).
            $stmt = $this->pdo->prepare(
                'SELECT co.uri, co.calendarid, ci.id AS instanceid '
                . 'FROM calendarobjects co '
                . 'JOIN calendarinstances ci ON ci.calendarid = co.calendarid AND ci.access = 1 '
                . 'WHERE co.channel_id = ?::uuid'
            );
            $stmt->execute([$channelId]);
            $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        } catch (\Exception $e) {
            error_log('[InternalApiPlugin] Failed to query channel events for delete: ' . $e->getMessage());
            $response->setStatus(500);
            $response->setHeader('Content-Type', 'application/json');
            $response->setBody(json_encode(['error' => 'Failed to query events']));
            return;
        }

        $deleted = 0;
        $errors = [];
        foreach ($rows as $row) {
            try {
                $this->caldavBackend->deleteCalendarObject(
                    [(int) $row['calendarid'], (int) $row['instanceid']],
                    $row['uri']
                );
                $deleted++;
            } catch (\Exception $e) {
                $errors[] = $row['uri'];
                error_log('[InternalApiPlugin] Failed to delete event ' . $row['uri'] . ': ' . $e->getMessage());
            }
        }

        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/json');
        $response->setBody(json_encode([
            'deleted_count' => $deleted,
            'total' => count($rows),
            'errors' => $errors,
        ]));
    }

    /**
     * Resolve the internal calendar ID from a principal URI and calendar URI.
     *
     * @param string $principalUri e.g. "principals/users/user@example.com"
     * @param string $calendarUri  e.g. "a1b2c3d4-..."
     * @return array|null The calendarId pair, or null if not found.
     */
    private function resolveCalendarId(string $principalUri, string $calendarUri)
    {
        $info = $this->resolveCalendarInfo($principalUri, $calendarUri);
        return $info === null ? null : $info['id'];
    }

    /**
     * Resolve calendar metadata needed by the import endpoint.
     *
     * Returns the SabreDAV calendarId pair AND the calendar's
     * ``supported-calendar-component-set`` (as an upper-cased array of
     * component names like ``['VEVENT']``). The component set is what
     * the import endpoint uses to filter out non-supported components
     * — without it the import would let an attacker plant
     * ``VTODO`` / ``VJOURNAL`` items in a VEVENT-only calendar by
     * sidestepping ``CalDAV\Plugin::validateICalendar``.
     *
     * @return array|null ``['id' => mixed, 'supportedComponents' => string[], 'access' => int]``
     */
    private function resolveCalendarInfo(string $principalUri, string $calendarUri)
    {
        $calendars = $this->caldavBackend->getCalendarsForUser($principalUri);
        $sccsKey = '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set';

        foreach ($calendars as $calendar) {
            if ($calendar['uri'] !== $calendarUri) {
                continue;
            }

            // Default matches SabreDAV's PDO backend default when the
            // column is empty: VEVENT and VTODO. We override that for
            // calendars created via our internal-api/calendars endpoint
            // (those are VEVENT-only) but accept the broader default
            // for any calendar that doesn't carry the property.
            $supported = ['VEVENT', 'VTODO'];
            if (isset($calendar[$sccsKey])) {
                $prop = $calendar[$sccsKey];
                if ($prop instanceof \Sabre\CalDAV\Xml\Property\SupportedCalendarComponentSet) {
                    $supported = $prop->getValue();
                } elseif (is_array($prop)) {
                    $supported = $prop;
                }
            }
            $supported = array_map('strtoupper', $supported);

            return [
                'id' => $calendar['id'],
                'supportedComponents' => $supported,
                'access' => $calendar['share-access'] ?? SharingPlugin::ACCESS_NOTSHARED,
            ];
        }

        return null;
    }

    /**
     * Determine the principal scheduling component type of a split
     * VCALENDAR (VEVENT, VTODO, or VJOURNAL). VTIMEZONE-only files
     * have no scheduling component and return null. Returns the FIRST
     * non-VTIMEZONE component name found.
     */
    private function detectComponentType(VObject\Component\VCalendar $vcal): ?string
    {
        foreach ($vcal->getComponents() as $component) {
            $name = strtoupper($component->name);
            if ($name === 'VTIMEZONE') {
                continue;
            }
            return $name;
        }
        return null;
    }

    public function getPluginInfo()
    {
        return [
            'name' => $this->getPluginName(),
            'description' => 'Internal API for resource provisioning and ICS import',
        ];
    }
}
