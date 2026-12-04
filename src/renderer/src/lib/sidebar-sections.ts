import { useCallback, useEffect, useState } from "react";

// Sidebar sections are a per-profile view preference, like pins, so they live
// in local storage rather than the database.
const storageKey = "sidebar-sections";
const changeEvent = "sidebar-sections-changed";

/** Collapse key for the built-in group of coworkers that are in no section. */
export const unassignedSectionKey = "__unassigned";

export interface SidebarSection {
  id: string;
  name: string;
}

export interface SidebarSectionsState {
  sections: SidebarSection[];
  /** Coworker id → section id. */
  assignments: Record<string, string>;
  /** Section ids (or {@link unassignedSectionKey}) that are collapsed. */
  collapsed: string[];
}

export const emptySectionsState: SidebarSectionsState = { sections: [], assignments: {}, collapsed: [] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseSectionsState(raw: unknown): SidebarSectionsState {
  if (!isRecord(raw)) return emptySectionsState;
  const sections = Array.isArray(raw.sections)
    ? raw.sections.flatMap((section) =>
        isRecord(section) && typeof section.id === "string" && typeof section.name === "string"
          ? [{ id: section.id, name: section.name }]
          : [],
      )
    : [];
  const sectionIds = new Set(sections.map((section) => section.id));
  const assignments: Record<string, string> = {};
  if (isRecord(raw.assignments)) {
    for (const [coworkerId, sectionId] of Object.entries(raw.assignments)) {
      if (typeof sectionId === "string" && sectionIds.has(sectionId)) assignments[coworkerId] = sectionId;
    }
  }
  const collapsed = Array.isArray(raw.collapsed)
    ? raw.collapsed.filter(
        (id): id is string => typeof id === "string" && (sectionIds.has(id) || id === unassignedSectionKey),
      )
    : [];
  return { sections, assignments, collapsed };
}

export function readSectionsState(): SidebarSectionsState {
  try {
    return parseSectionsState(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
  } catch {
    return emptySectionsState;
  }
}

function writeSectionsState(state: SidebarSectionsState): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Storage can be unavailable; sections then last only for this session.
  }
  window.dispatchEvent(new CustomEvent(changeEvent));
}

export function normalizeSectionName(name: string): string {
  return name.replace(/\s+/g, " ").trim().slice(0, 40);
}

export function newSectionId(): string {
  return `section-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function addSection(
  state: SidebarSectionsState,
  name: string,
  id: string = newSectionId(),
): SidebarSectionsState {
  const clean = normalizeSectionName(name);
  if (!clean) return state;
  return { ...state, sections: [...state.sections, { id, name: clean }] };
}

export function renameSection(state: SidebarSectionsState, id: string, name: string): SidebarSectionsState {
  const clean = normalizeSectionName(name);
  if (!clean) return state;
  return {
    ...state,
    sections: state.sections.map((section) => (section.id === id ? { ...section, name: clean } : section)),
  };
}

/** Removes a section; its coworkers go back to the unassigned group. */
export function removeSection(state: SidebarSectionsState, id: string): SidebarSectionsState {
  return {
    sections: state.sections.filter((section) => section.id !== id),
    assignments: Object.fromEntries(
      Object.entries(state.assignments).filter(([, sectionId]) => sectionId !== id),
    ),
    collapsed: state.collapsed.filter((candidate) => candidate !== id),
  };
}

export function moveSection(state: SidebarSectionsState, id: string, offset: -1 | 1): SidebarSectionsState {
  const index = state.sections.findIndex((section) => section.id === id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= state.sections.length) return state;
  const sections = [...state.sections];
  [sections[index], sections[target]] = [sections[target]!, sections[index]!];
  return { ...state, sections };
}

/** Puts a coworker in a section, or back in the unassigned group with `null`. */
export function assignToSection(
  state: SidebarSectionsState,
  coworkerId: string,
  sectionId: string | null,
): SidebarSectionsState {
  const assignments = { ...state.assignments };
  if (sectionId && state.sections.some((section) => section.id === sectionId)) {
    assignments[coworkerId] = sectionId;
  } else {
    delete assignments[coworkerId];
  }
  return { ...state, assignments };
}

export function toggleSectionCollapsed(state: SidebarSectionsState, id: string): SidebarSectionsState {
  return {
    ...state,
    collapsed: state.collapsed.includes(id)
      ? state.collapsed.filter((candidate) => candidate !== id)
      : [...state.collapsed, id],
  };
}

/** Splits coworkers into the sections (in section order) and those in no section, keeping their order. */
export function groupBySection<T extends { id: string }>(
  coworkers: T[],
  state: SidebarSectionsState,
): { sections: Array<{ section: SidebarSection; coworkers: T[] }>; unassigned: T[] } {
  const groups = new Map(state.sections.map((section) => [section.id, [] as T[]]));
  const unassigned: T[] = [];
  for (const coworker of coworkers) {
    const group = groups.get(state.assignments[coworker.id] ?? "");
    if (group) group.push(coworker);
    else unassigned.push(coworker);
  }
  return {
    sections: state.sections.map((section) => ({ section, coworkers: groups.get(section.id) ?? [] })),
    unassigned,
  };
}

export function useSidebarSections() {
  const [state, setState] = useState<SidebarSectionsState>(readSectionsState);
  useEffect(() => {
    const sync = () => setState(readSectionsState());
    window.addEventListener(changeEvent, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(changeEvent, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  /** Applies a change to the latest stored state (other windows may have changed it). */
  const update = useCallback((change: (current: SidebarSectionsState) => SidebarSectionsState) => {
    const next = change(readSectionsState());
    setState(next);
    writeSectionsState(next);
    return next;
  }, []);
  return { state, update };
}

const detailsKey = "roster-show-details";

/** Whether roster rows show the role and model (default) or only the name and latest activity. */
export function useRosterDetails() {
  const [showDetails, setShowDetails] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(detailsKey) !== "false";
    } catch {
      return true;
    }
  });
  const toggleDetails = useCallback(() => {
    setShowDetails((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(detailsKey, String(next));
      } catch {
        // Not persisted when storage is unavailable.
      }
      return next;
    });
  }, []);
  return { showDetails, toggleDetails };
}
