import { useEffect, useState } from "react";
import type { ComputerState } from "@shared/computer";

/** The shared computer's live state, kept current by main-process events. */
export function useComputerState(): ComputerState | null {
  const [state, setState] = useState<ComputerState | null>(null);
  useEffect(() => {
    let active = true;
    void window.coworker.computer.getState().then((next) => {
      if (active) setState(next);
    });
    const unsubscribe = window.coworker.events.subscribe((event) => {
      if (event.type === "computer.changed") setState(event.state);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return state;
}

export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}
