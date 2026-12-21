// @file apps/web/src/hooks/useCurrentUser.ts

import { useQuery } from "@tanstack/react-query";

import { type CurrentUser, getCurrentUser } from "#services/api";

export const identityKey = ["currentUser"] as const;

export function useCurrentUser(enabled = true, reentry = false) {
  return useQuery<CurrentUser | null>({
    queryKey: identityKey,
    queryFn: ({ signal }) => getCurrentUser(signal),
    enabled,
    ...(reentry ? { refetchOnWindowFocus: true } : {}),
    retry: false,
    staleTime: 1000 * 60 * 5,
  });
}
