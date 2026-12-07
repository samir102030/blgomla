import { useEffect, useState } from "react";

export function useDebouncedSearch(value: string) {
  const [query, setQuery] = useState(value.trim());
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(value.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [value]);
  return query;
}
