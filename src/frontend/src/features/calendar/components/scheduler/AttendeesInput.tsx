import {
  useState,
  useCallback,
  useRef,
  useEffect,
  useMemo,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { Input, Badge } from "@gouvfr-lasuite/ui-components";
import { useTranslation } from "react-i18next";
import { fetchGroupMembers } from "@/features/contacts/api/fetchGroupMembers";
import { useContactSearch } from "@/features/contacts/hooks/useContactSearch";
import type { ContactSuggestion, GroupSuggestion } from "@/features/contacts/types";
import { AttendeeSuggestions } from "./AttendeeSuggestions";
import {
  filterSuggestions,
  isValidEmail,
  parseAttendeeList,
  toAttendeeName,
} from "./attendees-utils";
import { getBadgeType, getPartstatIcon } from "./partstatBadge";
import { CircleCheck, Enter, XMark } from "@gouvfr-lasuite/ui-components/icons";

import type { IcsAttendee, IcsOrganizer } from "ts-ics";

interface AttendeesInputProps {
  attendees: IcsAttendee[];
  onChange: (attendees: IcsAttendee[]) => void;
  organizerEmail?: string;
  organizer?: IcsOrganizer;
  /** Address of an attendee that the user cannot remove. */
  lockedEmail?: string;
  /** Reports whether the input holds non-empty text that isn't a valid email. */
  onPendingInvalidChange?: (invalid: boolean) => void;
}

// A shorter query that finds nothing does not show the "no results" row.
const MIN_NO_RESULTS_LENGTH = 3;

export function AttendeesInput({
  attendees,
  onChange,
  organizerEmail,
  organizer,
  lockedEmail,
  onPendingInvalidChange,
}: AttendeesInputProps) {
  const { t } = useTranslation();
  const [inputValue, setInputValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // A list of addresses is not a search query.
  const isList =
    /[,;<>]/.test(inputValue) || (inputValue.includes("@") && /\s/.test(inputValue.trim()));
  const { data: searchResults, isLoading: isSearching } = useContactSearch(
    isList ? "" : inputValue,
  );

  // Filter out already-added attendees and the organizer
  const suggestions = filterSuggestions(searchResults ?? [], attendees, organizerEmail);

  const trimmedInput = inputValue.trim();
  const shouldShowDropdown = showSuggestions && !isList && trimmedInput !== "" && !isSearching;
  const hasNoResults =
    shouldShowDropdown &&
    trimmedInput.length >= MIN_NO_RESULTS_LENGTH &&
    suggestions.length === 0 &&
    searchResults !== undefined;

  const pendingCount = useMemo(() => {
    if (trimmedInput === "") return 0;
    const present = new Set(attendees.map((a) => a.email.toLowerCase()));
    present.add(organizerEmail?.toLowerCase() ?? "");
    return parseAttendeeList(trimmedInput).attendees.filter(({ email }) => !present.has(email))
      .length;
  }, [trimmedInput, attendees, organizerEmail]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Surface unsubmitted-but-invalid input so the parent (event modal) can keep
  // Save disabled instead of silently dropping a half-typed attendee on save.
  useEffect(() => {
    onPendingInvalidChange?.(trimmedInput !== "" && !isValidEmail(trimmedInput));
    return () => onPendingInvalidChange?.(false);
  }, [trimmedInput, onPendingInvalidChange]);

  // The members of a group come after a request. The user can change the
  // attendees during that time, so the request must not keep an old list.
  const latestAttendees = useRef(attendees);
  useEffect(() => {
    latestAttendees.current = attendees;
  }, [attendees]);

  // The addresses must be in lowercase.
  const appendAttendees = useCallback(
    (people: { email: string; name?: string }[]) => {
      const current = latestAttendees.current;
      const present = new Set(current.map((a) => a.email.toLowerCase()));
      const organizerAddress = organizerEmail?.toLowerCase();
      const added = people
        .filter(({ email }) => !present.has(email) && email !== organizerAddress)
        .map(({ email, name }): IcsAttendee => {
          const safeName = name && toAttendeeName(name);
          return {
            email,
            partstat: "NEEDS-ACTION",
            rsvp: true,
            role: "REQ-PARTICIPANT",
            ...(safeName && { name: safeName }),
          };
        });

      if (added.length === 0) return;
      // Two groups can answer before the next render.
      latestAttendees.current = [...current, ...added];
      onChange(latestAttendees.current);
    },
    [onChange, organizerEmail],
  );

  const addAttendees = useCallback(
    (text: string, fullName?: string) => {
      const parsed = parseAttendeeList(text);

      if (parsed.attendees.length === 0) {
        if (parsed.invalid.length > 0) setError(t("calendar.attendees.invalidEmail"));
        return;
      }

      appendAttendees(parsed.attendees.map(({ email, name = fullName }) => ({ email, name })));

      const hasInvalid = parsed.invalid.length > 0;
      const onlyOrganizer =
        parsed.attendees.length === 1 &&
        parsed.attendees[0].email === organizerEmail?.toLowerCase();
      if (!hasInvalid && onlyOrganizer) {
        setError(t("calendar.attendees.cannotAddOrganizer"));
        return;
      }

      setInputValue(parsed.invalid.join(", "));
      setError(hasInvalid ? t("calendar.attendees.invalidEmail") : null);
      setShowSuggestions(false);
      setHighlightedIndex(-1);
    },
    [appendAttendees, organizerEmail, t],
  );

  // A group is not an attendee. Its members with an address are.
  const addGroup = useCallback(
    async (group: GroupSuggestion) => {
      setShowSuggestions(false);
      setHighlightedIndex(-1);

      let members;
      try {
        members = await fetchGroupMembers(group.id);
      } catch {
        setError(t("calendar.attendees.groupUnavailable"));
        return;
      }
      if (members.length === 0) {
        setError(t("calendar.attendees.groupEmpty"));
        return;
      }

      appendAttendees(
        members.map(({ email, full_name }) => ({ email: email.toLowerCase(), name: full_name })),
      );
      setInputValue("");
      setError(null);
    },
    [appendAttendees, t],
  );

  // A single-line input drops line breaks, which joins the addresses of a pasted list.
  const handlePaste = useCallback((e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text");
    if (!/[\r\n]/.test(pasted)) return;

    e.preventDefault();
    const { value, selectionStart, selectionEnd } = e.currentTarget;
    const before = value.slice(0, selectionStart ?? value.length);
    const after = value.slice(selectionEnd ?? value.length);
    const text = before + pasted.replace(/[\r\n]+/g, ", ") + after;
    setInputValue(text.replace(/^[,\s]+|[,\s]+$/g, ""));
    setHighlightedIndex(-1);
    setError(null);
  }, []);

  const selectSuggestion = useCallback(
    (contact: ContactSuggestion) => {
      if (contact.kind === "group") {
        void addGroup(contact);
        return;
      }
      addAttendees(contact.email, contact.full_name);
    },
    [addAttendees, addGroup],
  );

  const removeAttendee = useCallback(
    (emailToRemove: string) => {
      onChange(attendees.filter((a) => a.email !== emailToRemove));
    },
    [attendees, onChange],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      // Enter confirms an IME composition, it does not submit the field.
      if (e.nativeEvent.isComposing) return;

      if (e.key === "Escape") {
        setShowSuggestions(false);
        setHighlightedIndex(-1);
        return;
      }

      if (
        shouldShowDropdown &&
        suggestions.length > 0 &&
        (e.key === "ArrowDown" || e.key === "ArrowUp")
      ) {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          if (e.key === "ArrowDown") {
            return prev < suggestions.length - 1 ? prev + 1 : 0;
          }
          return prev > 0 ? prev - 1 : suggestions.length - 1;
        });
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        if (shouldShowDropdown && highlightedIndex >= 0 && highlightedIndex < suggestions.length) {
          selectSuggestion(suggestions[highlightedIndex]);
        } else {
          addAttendees(inputValue);
        }
      }
    },
    [shouldShowDropdown, suggestions, highlightedIndex, selectSuggestion, addAttendees, inputValue],
  );

  return (
    <div className="attendees-input" ref={containerRef}>
      <div className="attendees-input__field">
        <Input
          label={t("calendar.attendees.label")}
          hideLabel
          placeholder={t("calendar.attendees.placeholder")}
          variant="classic"
          fullWidth
          value={inputValue}
          onChange={(e) => {
            setInputValue(e.target.value);
            setShowSuggestions(true);
            setHighlightedIndex(-1);
            if (error) setError(null);
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onFocus={() => setShowSuggestions(true)}
          state={error ? "error" : "default"}
          text={error || undefined}
          rightIcon={
            pendingCount > 0 ? (
              <button
                type="button"
                className="attendees-input__enter"
                onClick={() => addAttendees(inputValue)}
                aria-label={t("calendar.attendees.pressEnter", { count: pendingCount })}
                title={t("calendar.attendees.pressEnter", { count: pendingCount })}
              >
                <Enter />
              </button>
            ) : undefined
          }
        />

        {(shouldShowDropdown && suggestions.length > 0) || hasNoResults ? (
          <AttendeeSuggestions
            suggestions={suggestions}
            highlightedIndex={highlightedIndex}
            showEmpty={hasNoResults}
            onSelect={selectSuggestion}
            onHighlight={setHighlightedIndex}
          />
        ) : null}
      </div>

      <div className="attendees-input__pills">
        {organizer && attendees.length > 0 && (
          <Badge type={"success"} className="attendees-input__pill">
            <CircleCheck />
            {organizer.email}
            <span className="attendees-input__organizer-label">
              ({t("calendar.attendees.organizer")})
            </span>
          </Badge>
        )}
        {attendees.map((attendee) => (
          <Badge
            key={attendee.email}
            type={getBadgeType(attendee.partstat)}
            className="attendees-input__pill"
          >
            {getPartstatIcon(attendee.partstat)}
            {attendee.email}
            {attendee.email.toLowerCase() !== lockedEmail?.toLowerCase() && (
              <button
                type="button"
                className="attendees-input__pill-remove"
                onClick={() => removeAttendee(attendee.email)}
                aria-label={t("calendar.attendees.remove")}
              >
                <XMark />
              </button>
            )}
          </Badge>
        ))}
      </div>
    </div>
  );
}
