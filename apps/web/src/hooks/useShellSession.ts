import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useMatch } from "react-router-dom";

import {
  profilesPath,
  profilesSignIn,
  routerPath,
  routerSignIn,
} from "#app/lib/sign-in-destination";
import {
  type CurrentUser,
  getUnreadNotificationCount,
  isSessionRefusal,
} from "#services/api";

import { identityKey, useCurrentUser } from "./useCurrentUser";

/** Only shell IAM state is shared. No editor, answer, or routing decision reaches this hook. */
export function useShellSession(location: {
  pathname: string;
  search: string;
}) {
  const client = useQueryClient();
  // The route that can mount the editor is also the route that owns its session lifetime.
  const routerMatch = useMatch(routerPath),
    profilesMatch = useMatch(profilesPath);
  const onRouter = routerMatch !== null || profilesMatch !== null;
  const [suspended, setSuspended] = useState(false);
  const [lifetime, setLifetime] = useState(0);
  const identity = useCurrentUser(
    !suspended,
    [routerSignIn, profilesSignIn].includes(
      location.pathname + location.search,
    ),
  );
  const user = identity.data;
  const observed = useRef({ generation: 0, id: user?.userId, onRouter });
  useLayoutEffect(() => {
    const state = observed.current;
    if (state.id !== user?.userId) {
      state.generation++;
    }
    state.id = user?.userId;
    state.onRouter = onRouter;
    return () => {
      state.onRouter = false;
    };
  }, [user?.userId, onRouter]);

  const unread = useQuery({
    queryKey: ["notification-unread", user?.userId ?? null],
    enabled: Boolean(user) && !suspended,
    refetchInterval: 15_000,
    queryFn: async () => {
      const generation = observed.current.generation;
      const owner = user?.userId;
      try {
        return await getUnreadNotificationCount();
      } catch (error) {
        const state = observed.current;
        if (
          owner &&
          isSessionRefusal(error) &&
          state.onRouter &&
          generation === state.generation &&
          client.getQueryData<CurrentUser | null>(identityKey)?.userId === owner
        ) {
          state.generation++;
          // Cancel stale reads before clearing; never let a retired IAM completion repopulate the cache.
          void client.cancelQueries(
            { queryKey: identityKey, exact: true },
            { revert: false },
          );
          flushSync(() => {
            client.setQueryData(identityKey, null);
            setLifetime(state.generation);
          });
          // One existing IAM query can confirm a new lifetime. No router poll or probe.
          void client.invalidateQueries({
            queryKey: identityKey,
            exact: true,
            refetchType: "none",
          });
        }
        throw error;
      }
    },
  });
  useLayoutEffect(() => {
    if (!onRouter) {
      return;
    }
    const depart = () => {
      observed.current.generation++;
      // Remove the form and disable the observer BEFORE resetting the query. A frozen document
      // must not paint captured text or refetch in the departing document.
      flushSync(() => {
        setSuspended(true);
        setLifetime(observed.current.generation);
      });
      void client.cancelQueries(
        { queryKey: identityKey, exact: true },
        { revert: false },
      );
      void client.resetQueries({ queryKey: identityKey, exact: true });
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        flushSync(() => setSuspended(false));
      }
    };
    window.addEventListener("pagehide", depart);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", depart);
      window.removeEventListener("pageshow", restore);
    };
  }, [onRouter, client]);
  const cached = client.getQueryData<CurrentUser | null>(identityKey);
  return {
    identity,
    onPrivateEditor: routerMatch !== null,
    user: onRouter && cached?.userId !== user?.userId ? null : user,
    unread,
    suspended,
    lifetime,
  };
}
