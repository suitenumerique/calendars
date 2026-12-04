<?php
/**
 * RecurrencePositionsPlugin - Counts the positions of a recurrence rule.
 *
 * A position is a date that the RRULE of the master gives, before the
 * EXDATEs and the overrides apply. COUNT counts these positions (RFC
 * 5545). A client needs them to split a series with COUNT. No CalDAV
 * report gives them: an expansion removes the EXDATEs and moves the
 * overrides.
 *
 * Request, a REPORT on an event resource:
 *
 *   <LS:recurrence-positions xmlns:LS="http://lasuite.numerique.gouv.fr/ns/">
 *     <LS:cutoff>20260531T070000Z</LS:cutoff>
 *   </LS:recurrence-positions>
 *
 * Response:
 *
 *   <LS:recurrence-positions xmlns:LS="http://lasuite.numerique.gouv.fr/ns/">
 *     <LS:before>2</LS:before>
 *     <LS:excluded-from>1</LS:excluded-from>
 *   </LS:recurrence-positions>
 *
 * `before` is the number of positions before the cutoff. `excluded-from`
 * is the number of positions from the cutoff that an EXDATE removes. A
 * position with an override does not count as excluded, because SabreDAV
 * shows the override. The cutoff is a UTC time, or a DATE for an all-day
 * series. Dates without a TZID are in UTC, as in a calendar-query
 * expansion.
 *
 * The report needs the write-content privilege. Only an editor splits a
 * series, and an editor sees the full event.
 */

namespace Calendars\SabreDav;

use Sabre\CalDAV\ICalendarObject;
use Sabre\DAV;
use Sabre\DAV\Server;
use Sabre\DAV\ServerPlugin;
use Sabre\VObject;
use Sabre\VObject\Recur\RRuleIterator;
use Sabre\Xml\Deserializer;

class RecurrencePositionsPlugin extends ServerPlugin
{
    const LS_NS = 'http://lasuite.numerique.gouv.fr/ns/';
    const REPORT = '{' . self::LS_NS . '}recurrence-positions';

    /** @var Server */
    protected $server;

    public function getPluginName()
    {
        return 'recurrence-positions';
    }

    public function initialize(Server $server)
    {
        $this->server = $server;
        $server->xml->namespaceMap[self::LS_NS] = 'LS';
        $server->xml->elementMap[self::REPORT] = function ($reader) {
            return Deserializer\keyValue($reader, self::LS_NS);
        };
        $server->on('report', [$this, 'report']);
    }

    public function getSupportedReportSet($uri)
    {
        $node = $this->server->tree->getNodeForPath($uri);
        return $node instanceof ICalendarObject ? [self::REPORT] : [];
    }

    public function report($reportName, $report, $path)
    {
        if ($reportName !== self::REPORT) {
            return;
        }
        $this->server->getPlugin('acl')->checkPrivileges($path, '{DAV:}write-content');
        $node = $this->server->tree->getNodeForPath($path);
        if (!$node instanceof ICalendarObject) {
            throw new DAV\Exception\BadRequest('The report needs an event resource');
        }

        $master = null;
        $overridden = [];
        $calendar = VObject\Reader::read($node->get());
        foreach ($calendar->VEVENT ?? [] as $vevent) {
            if (!isset($vevent->{'RECURRENCE-ID'})) {
                $master = $vevent;
                continue;
            }
            $overridden[$vevent->{'RECURRENCE-ID'}->getDateTime()->getTimestamp()] = true;
        }
        if (!$master || !isset($master->RRULE)) {
            throw new DAV\Exception\BadRequest('The event has no RRULE');
        }

        $allDay = !$master->DTSTART->hasTime();
        $cutoff = $this->parseCutoff($report['cutoff'] ?? null, $allDay);
        $excluded = [];
        foreach ($master->EXDATE ?? [] as $exdate) {
            foreach ($exdate->getDateTimes() as $date) {
                $excluded[$date->getTimestamp()] = true;
            }
        }
        $excluded = array_diff_key($excluded, $overridden);
        $lastExcluded = $excluded ? max(array_keys($excluded)) : null;

        $before = 0;
        $excludedFrom = 0;
        $max = VObject\Settings::$maxRecurrences;
        $rule = new RRuleIterator($master->RRULE->getParts(), $master->DTSTART->getDateTime());
        foreach ($rule as $index => $date) {
            if ($max > 0 && $index >= $max) {
                throw new DAV\Exception\BadRequest('The rule has too many positions');
            }
            $key = $date->getTimestamp();
            if ($key < $cutoff) {
                $before++;
                continue;
            }
            if ($lastExcluded === null || $key > $lastExcluded) {
                break;
            }
            if (isset($excluded[$key])) {
                $excludedFrom++;
            }
        }

        $response = $this->server->httpResponse;
        $response->setStatus(200);
        $response->setHeader('Content-Type', 'application/xml; charset=utf-8');
        $response->setBody($this->server->xml->write(self::REPORT, [
            '{' . self::LS_NS . '}before' => (string) $before,
            '{' . self::LS_NS . '}excluded-from' => (string) $excludedFrom,
        ], $this->server->getBaseUri()));
        return false;
    }

    /** Give the cutoff as a Unix time: a DATE for an all-day series, else a UTC time. */
    private function parseCutoff($value, bool $allDay): int
    {
        $pattern = $allDay ? '/^\d{8}$/' : '/^\d{8}T\d{6}Z$/';
        if (!is_string($value) || !preg_match($pattern, $value)) {
            throw new DAV\Exception\BadRequest('The cutoff is not a valid date');
        }
        return VObject\DateTimeParser::parse($value)->getTimestamp();
    }
}
