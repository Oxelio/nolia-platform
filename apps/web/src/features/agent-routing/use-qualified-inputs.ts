import { useEffect, useMemo, useReducer } from "react";

import { ManagedInterpreter } from "./managed-interpreter";
import type { RoutingInputs } from "./routing-inputs";
/** An open tab returns to manual-only when the installation qualification expires. */
export function useQualifiedInputs(inputs: RoutingInputs): RoutingInputs {
  const port = inputs.interpreter;
  const until =
    port instanceof ManagedInterpreter ? port.config.qualifiedUntil : null;
  const expired = until !== null && until <= Date.now();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (until === null || expired) {
      return;
    }
    const expiry = until;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      clearTimeout(timer);
      const left = expiry - Date.now();
      if (left <= 0) {
        refresh();
      } else {
        timer = setTimeout(schedule, Math.min(left, 2147483647));
      }
    }
    schedule();
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [until, expired]);
  return useMemo(() => {
    if (!expired) {
      return inputs;
    }
    const { interpreter: _expired, ...manual } = inputs;
    return manual;
  }, [inputs, expired]);
}
