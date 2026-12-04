import { useTranslation } from "react-i18next";
import type { ContactSuggestion } from "@/features/contacts/types";

interface AttendeeSuggestionsProps {
  suggestions: ContactSuggestion[];
  highlightedIndex: number;
  /** Shows a row that says the search found nothing. */
  showEmpty: boolean;
  onSelect: (contact: ContactSuggestion) => void;
  onHighlight: (index: number) => void;
}

export function AttendeeSuggestions({
  suggestions,
  highlightedIndex,
  showEmpty,
  onSelect,
  onHighlight,
}: AttendeeSuggestionsProps) {
  const { t } = useTranslation();

  const describe = (contact: ContactSuggestion) => {
    if (contact.kind === "user") return contact.email;
    if (contact.members_count === null) return t("calendar.attendees.groupNoCount");
    return t("calendar.attendees.group", { count: contact.members_count });
  };

  return (
    <ul className="attendees-input__suggestions" role="listbox">
      {suggestions.map((contact, index) => (
        <li
          key={`${contact.kind}:${contact.id}`}
          role="option"
          aria-selected={index === highlightedIndex}
          className={`attendees-input__suggestion${
            index === highlightedIndex ? " attendees-input__suggestion--highlighted" : ""
          }`}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(contact);
          }}
          onMouseEnter={() => onHighlight(index)}
        >
          <span className="attendees-input__suggestion-name">
            {contact.kind === "group" ? contact.name : contact.full_name}
          </span>
          <span className="attendees-input__suggestion-email">{describe(contact)}</span>
        </li>
      ))}
      {showEmpty && (
        <li className="attendees-input__suggestion attendees-input__suggestion--empty">
          {t("calendar.attendees.noResults")}
        </li>
      )}
    </ul>
  );
}
