import { useEffect, useId, useState, type DragEvent, type ReactNode } from "react";
import { Icon } from "./Icon";
import { ModalPortal } from "./ModalPortal";
import { menuPositionFor, type MenuPosition } from "./CoworkerActions";
import { usePinnedCoworkers } from "../lib/pinned-coworkers";
import {
  addSection,
  assignToSection,
  moveSection,
  newSectionId,
  normalizeSectionName,
  removeSection,
  renameSection,
  useSidebarSections,
} from "../lib/sidebar-sections";

export const coworkerDragType = "application/x-coworker-id";

export function startCoworkerDrag(event: DragEvent, coworkerId: string): void {
  event.dataTransfer.setData(coworkerDragType, coworkerId);
  event.dataTransfer.effectAllowed = "move";
}

function isCoworkerDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(coworkerDragType);
}

/** Asks for a section name when creating or renaming a section. */
export function SectionNameDialog({
  title,
  initialName = "",
  confirmLabel,
  onCancel,
  onSubmit,
}: {
  title: string;
  initialName?: string;
  confirmLabel: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) {
  const titleId = useId();
  const [name, setName] = useState(initialName);
  const clean = normalizeSectionName(name);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <ModalPortal>
      <div className="modal-backdrop" onMouseDown={onCancel} role="presentation">
        <form
          aria-labelledby={titleId}
          aria-modal="true"
          className="modal-card archive-confirm-modal section-name-modal"
          onMouseDown={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            if (clean) onSubmit(clean);
          }}
          role="dialog"
        >
          <span className="eyebrow">Sidebar group</span>
          <h2 id={titleId}>{title}</h2>
          <input
            aria-label="Group name"
            autoFocus
            className="section-name-input"
            maxLength={40}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Marketing Team"
            value={name}
          />
          <div className="modal-actions">
            <button className="secondary-button" onClick={onCancel} type="button">
              Cancel
            </button>
            <button className="primary-button" disabled={!clean} type="submit">
              {confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </ModalPortal>
  );
}

/**
 * A collapsible group of coworkers in the sidebar. Coworkers dragged onto the
 * header or the rows are moved into it.
 */
export function RosterSectionGroup({
  label,
  count,
  collapsed,
  emptyHint,
  onToggle,
  onDropCoworker,
  onOpenMenu,
  children,
}: {
  label: string;
  count: number;
  collapsed: boolean;
  emptyHint?: string;
  /** Omitted while searching: sections are force-expanded then. */
  onToggle?: () => void;
  onDropCoworker: (coworkerId: string) => void;
  onOpenMenu?: (position: MenuPosition) => void;
  children: ReactNode;
}) {
  const [dropping, setDropping] = useState(false);
  return (
    <div
      className={dropping ? "roster-section-group dropping" : "roster-section-group"}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDragOver={(event) => {
        if (!isCoworkerDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropping(true);
      }}
      onDrop={(event) => {
        setDropping(false);
        const coworkerId = event.dataTransfer.getData(coworkerDragType);
        if (!coworkerId) return;
        event.preventDefault();
        onDropCoworker(coworkerId);
      }}
      role="group"
      aria-label={label}
    >
      <div
        className="roster-section-label roster-section-header roster-group-header"
        onContextMenu={
          onOpenMenu
            ? (event) => {
                event.preventDefault();
                onOpenMenu(menuPositionFor(event));
              }
            : undefined
        }
      >
        <button
          aria-expanded={!collapsed}
          className="roster-group-toggle"
          disabled={!onToggle}
          onClick={onToggle}
          title={collapsed ? `Show ${label}` : `Hide ${label}`}
          type="button"
        >
          <Icon className={collapsed ? "roster-group-chevron collapsed" : "roster-group-chevron"} name="arrow" />
          <span className="roster-group-name">{label}</span>
          {collapsed && count > 0 ? <span className="roster-group-count">{count}</span> : null}
        </button>
        {onOpenMenu ? (
          <button
            aria-label={`${label} group actions`}
            className="roster-layout-toggle roster-group-more"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenMenu(menuPositionFor({ clientX: rect.left, clientY: rect.bottom + 4 }));
            }}
            title="Group actions"
            type="button"
          >
            <Icon name="more" />
          </button>
        ) : null}
      </div>
      {collapsed ? null : count === 0 && emptyHint ? (
        <p className="roster-section-empty">{emptyHint}</p>
      ) : (
        children
      )}
    </div>
  );
}

/** Section create/rename/reorder/delete actions for the sidebar. */
export function useSectionActions(): {
  openSectionMenu: (sectionId: string, position: MenuPosition) => void;
  openCreateSection: (assignCoworkerId?: string) => void;
  element: ReactNode;
} {
  const { state, update } = useSidebarSections();
  const { pinnedIds, togglePin } = usePinnedCoworkers();
  const [menu, setMenu] = useState<{ sectionId: string; position: MenuPosition } | null>(null);
  const [dialog, setDialog] = useState<
    { mode: "create"; assignCoworkerId?: string } | { mode: "rename"; sectionId: string } | null
  >(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [menu]);

  const index = menu ? state.sections.findIndex((section) => section.id === menu.sectionId) : -1;
  const renaming =
    dialog?.mode === "rename" ? state.sections.find((section) => section.id === dialog.sectionId) : undefined;

  const element = (
    <>
      {menu && index >= 0 ? (
        <div
          className="coworker-context-menu"
          onPointerDown={(event) => event.stopPropagation()}
          role="menu"
          style={{ left: menu.position.x, top: menu.position.y }}
        >
          <button
            onClick={() => {
              setDialog({ mode: "rename", sectionId: menu.sectionId });
              setMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="settings" />
            Rename group
          </button>
          <button
            disabled={index === 0}
            onClick={() => {
              update((current) => moveSection(current, menu.sectionId, -1));
              setMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="arrow" className="icon-up" />
            Move up
          </button>
          <button
            disabled={index === state.sections.length - 1}
            onClick={() => {
              update((current) => moveSection(current, menu.sectionId, 1));
              setMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="arrow" className="icon-down" />
            Move down
          </button>
          <button
            onClick={() => {
              setDialog({ mode: "create" });
              setMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="plus" />
            New group
          </button>
          <div className="context-menu-divider" role="separator" />
          <button
            className="context-menu-danger"
            onClick={() => {
              update((current) => removeSection(current, menu.sectionId));
              setMenu(null);
            }}
            role="menuitem"
            title="Coworkers in this group move back to Coworkers"
            type="button"
          >
            <Icon name="trash" />
            Delete group
          </button>
        </div>
      ) : null}
      {dialog?.mode === "create" ? (
        <SectionNameDialog
          confirmLabel="Create group"
          onCancel={() => setDialog(null)}
          onSubmit={(name) => {
            const id = newSectionId();
            update((current) => {
              const next = addSection(current, name, id);
              return dialog.assignCoworkerId ? assignToSection(next, dialog.assignCoworkerId, id) : next;
            });
            // Pinned rows render above groups, so a pinned coworker moving in is unpinned.
            if (dialog.assignCoworkerId && pinnedIds.includes(dialog.assignCoworkerId)) {
              togglePin(dialog.assignCoworkerId);
            }
            setDialog(null);
          }}
          title="New group"
        />
      ) : null}
      {renaming ? (
        <SectionNameDialog
          confirmLabel="Rename"
          initialName={renaming.name}
          onCancel={() => setDialog(null)}
          onSubmit={(name) => {
            update((current) => renameSection(current, renaming.id, name));
            setDialog(null);
          }}
          title={`Rename “${renaming.name}”`}
        />
      ) : null}
    </>
  );

  return {
    openSectionMenu: (sectionId, position) => setMenu({ sectionId, position }),
    openCreateSection: (assignCoworkerId) => setDialog({ mode: "create", assignCoworkerId }),
    element,
  };
}
