import { fetchAPI } from "@/features/api/fetchApi";
import type { PersonSuggestion } from "../types";

/** Fetch the members of a group that have an email address. */
export const fetchGroupMembers = async (groupId: string): Promise<PersonSuggestion[]> => {
  const response = await fetchAPI(`contacts/groups/${encodeURIComponent(groupId)}/members/`);
  return (await response.json()) as PersonSuggestion[];
};
