import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchAPI } from "@/features/api/fetchApi";
import type { ContactSuggestion } from "../types";

const DEBOUNCE_MS = 300;

function useDebouncedValue(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/**
 * Search the people and groups to invite.
 * The server sets the minimum length of the query, and answers nothing below it.
 */
export const useContactSearch = (query: string) => {
  const debouncedQuery = useDebouncedValue(query.trim(), DEBOUNCE_MS);

  return useQuery({
    queryKey: ["contacts", "search", debouncedQuery],
    queryFn: async () => {
      const response = await fetchAPI("contacts/", {
        params: { q: debouncedQuery },
      });
      return (await response.json()) as ContactSuggestion[];
    },
    enabled: debouncedQuery !== "",
  });
};
