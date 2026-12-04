// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CoworkerRosterItem,
  latestMessagesByCoworker,
  messageSnippet,
} from "@renderer/pages/CoworkerDetailPage";
import { RosterSectionGroup, coworkerDragType } from "@renderer/components/RosterSections";
import { useCoworkerActions } from "@renderer/components/CoworkerActions";
import {
  addSection,
  assignToSection,
  emptySectionsState,
  groupBySection,
  moveSection,
  parseSectionsState,
  readSectionsState,
  removeSection,
  renameSection,
  toggleSectionCollapsed,
  unassignedSectionKey,
} from "@renderer/lib/sidebar-sections";
import type { Conversation, Coworker, Message } from "@shared/contracts";

function coworker(id: string, name: string): Coworker {
  return {
    id, name, role: `${name} role`, description: `${name} description`, systemPrompt: "", modelProvider: "demo",
    modelName: "faux-1", status: "active", runtimeStatus: "IDLE", workspacePath: `/tmp/${id}`,
    enabledTools: [], enabledSkillIds: [], isPrimary: false, tags: [], policies: {}, sharedFolders: [],
    createdAt: "2026-08-24T00:00:00.000Z", updatedAt: "2026-08-24T00:00:00.000Z",
  };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => cleanup());

describe("sidebar section state", () => {
  it("groups coworkers by section in section order, keeping roster order", () => {
    let state = addSection(emptySectionsState, "  Executive   Team ", "exec");
    state = addSection(state, "Business", "biz");
    state = assignToSection(state, "c", "exec");
    state = assignToSection(state, "a", "biz");
    state = assignToSection(state, "b", "exec");
    const grouped = groupBySection([coworker("a", "A"), coworker("b", "B"), coworker("c", "C"), coworker("d", "D")], state);
    expect(grouped.sections.map(({ section, coworkers }) => [section.name, coworkers.map((c) => c.id)])).toEqual([
      ["Executive Team", ["b", "c"]],
      ["Business", ["a"]],
    ]);
    expect(grouped.unassigned.map((c) => c.id)).toEqual(["d"]);
  });

  it("unassigns, renames, reorders and deletes sections", () => {
    let state = addSection(addSection(emptySectionsState, "One", "one"), "Two", "two");
    state = assignToSection(state, "a", "one");
    state = toggleSectionCollapsed(state, "one");
    expect(addSection(state, "   ")).toBe(state);
    expect(renameSection(state, "one", "First").sections[0]?.name).toBe("First");
    expect(moveSection(state, "two", -1).sections.map((s) => s.id)).toEqual(["two", "one"]);
    expect(moveSection(state, "one", -1)).toBe(state);
    expect(assignToSection(state, "a", null).assignments).toEqual({});
    expect(assignToSection(state, "a", "missing").assignments).toEqual({});
    const removed = removeSection(state, "one");
    expect(removed.sections.map((s) => s.id)).toEqual(["two"]);
    expect(removed.assignments).toEqual({});
    expect(removed.collapsed).toEqual([]);
  });

  it("drops malformed or dangling stored data", () => {
    expect(parseSectionsState("nope")).toEqual(emptySectionsState);
    expect(
      parseSectionsState({
        sections: [{ id: "s", name: "S" }, { id: 3 }],
        assignments: { a: "s", b: "gone", c: 4 },
        collapsed: ["s", "gone", unassignedSectionKey],
      }),
    ).toEqual({ sections: [{ id: "s", name: "S" }], assignments: { a: "s" }, collapsed: ["s", unassignedSectionKey] });
  });
});

function message(id: string, conversationId: string, role: Message["role"], content: string, createdAt: string): Message {
  return {
    id, conversationId, coworkerId: null, authorName: role, taskId: null, role, content,
    mentionedCoworkerIds: [], createdAt,
  };
}

describe("roster conversation snippets", () => {
  const conversations: Conversation[] = [
    {
      id: "c1", coworkerId: "ava", kind: "direct", memberIds: ["ava"], title: "", archivedAt: null,
      createdAt: "2026-08-24T00:00:00.000Z", updatedAt: "2026-08-24T00:00:00.000Z",
    },
    {
      id: "g1", coworkerId: null, kind: "group", memberIds: ["ava", "ben"], title: "", archivedAt: null,
      createdAt: "2026-08-24T00:00:00.000Z", updatedAt: "2026-08-24T00:00:00.000Z",
    },
  ];

  it("picks each coworker's newest direct user or assistant message", () => {
    const latest = latestMessagesByCoworker(
      [
        message("1", "c1", "user", "hi", "2026-08-24T01:00:00.000Z"),
        message("2", "c1", "assistant", "Done **already**", "2026-08-24T02:00:00.000Z"),
        message("3", "c1", "tool", "tool output", "2026-08-24T03:00:00.000Z"),
        message("4", "g1", "user", "group chat", "2026-08-24T04:00:00.000Z"),
        message("5", "coworker:ben", "user", "legacy thread", "2026-08-24T05:00:00.000Z"),
      ],
      conversations,
    );
    expect(latest.get("ava")?.id).toBe("2");
    expect(latest.get("ben")?.id).toBe("5");
    expect(messageSnippet(latest.get("ava")!)).toBe("Done already");
    expect(messageSnippet(latest.get("ben")!)).toBe("You: legacy thread");
  });

  it("ignores archived conversations", () => {
    const archived = conversations.map((conversation) =>
      conversation.id === "c1" ? { ...conversation, archivedAt: "2026-08-25T00:00:00.000Z" } : conversation,
    );
    const latest = latestMessagesByCoworker(
      [message("1", "c1", "user", "old thread", "2026-08-24T01:00:00.000Z")],
      archived,
    );
    expect(latest.has("ava")).toBe(false);
  });

  it("strips Markdown without altering literal text", () => {
    const snippet = messageSnippet(
      message("1", "c1", "assistant", "## Done\n- Saved **sales_report.csv** to `__init__.py` [docs](https://x.y)", "2026-08-24T01:00:00.000Z"),
    );
    expect(snippet).toBe("Done Saved sales_report.csv to __init__.py docs");
  });

  it("shows the latest message in place of the description", () => {
    render(
      <CoworkerRosterItem
        coworker={coworker("ava", "Ava")}
        latestMessage={message("1", "c1", "user", "Send the  report\nplease", "2026-08-24T01:00:00.000Z")}
        onOpenContextMenu={vi.fn()}
        onSelect={vi.fn()}
        selected={false}
        showDetails={false}
        waiting={0}
      />,
    );
    expect(screen.getByText("You: Send the report please")).toBeTruthy();
    expect(screen.queryByText("Ava description")).toBeNull();
  });
});

describe("compact roster rows", () => {
  it("hides the role chip and model badge but keeps the name and description", () => {
    const ava = coworker("ava", "Ava");
    const { container, rerender } = render(
      <CoworkerRosterItem coworker={ava} onOpenContextMenu={vi.fn()} onSelect={vi.fn()} selected={false} waiting={0} />,
    );
    expect(container.querySelector(".roster-role-chip")).not.toBeNull();
    expect(container.querySelector(".coworker-model-badge")).not.toBeNull();
    expect(screen.getByText("Ava description")).toBeTruthy();
    rerender(
      <CoworkerRosterItem
        coworker={ava}
        onOpenContextMenu={vi.fn()}
        onSelect={vi.fn()}
        selected={false}
        showDetails={false}
        waiting={0}
      />,
    );
    expect(container.querySelector(".roster-role-chip")).toBeNull();
    expect(container.querySelector(".coworker-model-badge")).toBeNull();
    expect(container.querySelector(".conversation-roster-item.compact")).not.toBeNull();
    expect(screen.getByText("Ava")).toBeTruthy();
    expect(screen.getByText("Ava description")).toBeTruthy();
  });
});

describe("dragging coworkers into sections", () => {
  it("drags a roster row by coworker id and drops it on a section", () => {
    const onDropCoworker = vi.fn();
    const data = new Map<string, string>();
    const dataTransfer = {
      types: [] as string[],
      setData: (type: string, value: string) => {
        data.set(type, value);
        dataTransfer.types.push(type);
      },
      getData: (type: string) => data.get(type) ?? "",
      effectAllowed: "",
      dropEffect: "",
    };
    render(
      <>
        <CoworkerRosterItem
          coworker={coworker("ava", "Ava")}
          draggable
          onOpenContextMenu={vi.fn()}
          onSelect={vi.fn()}
          selected={false}
          waiting={0}
        />
        <RosterSectionGroup
          collapsed={false}
          count={0}
          emptyHint="Drag coworkers here"
          label="Executive Team"
          onDropCoworker={onDropCoworker}
          onToggle={vi.fn()}
        >
          {null}
        </RosterSectionGroup>
      </>,
    );
    const row = document.querySelector(".conversation-roster-item")!;
    expect(row.getAttribute("draggable")).toBe("true");
    fireEvent.dragStart(row, { dataTransfer });
    expect(data.get(coworkerDragType)).toBe("ava");
    const group = screen.getByRole("group", { name: "Executive Team" });
    fireEvent.dragOver(group, { dataTransfer });
    expect(group.classList.contains("dropping")).toBe(true);
    fireEvent.drop(group, { dataTransfer });
    expect(onDropCoworker).toHaveBeenCalledWith("ava");
  });
});

function ActionsHarness({ coworkers, onCreateSection }: { coworkers: Coworker[]; onCreateSection: (c: Coworker) => void }) {
  const actions = useCoworkerActions({ coworkers, onChanged: async () => undefined, onCreateSection });
  return (
    <>
      <button onClick={() => actions.openMenu(coworkers[0]!, { x: 10, y: 10 })} type="button">
        open
      </button>
      {actions.element}
    </>
  );
}

describe("Move to menu", () => {
  it("moves a coworker into a section from the context menu", () => {
    window.localStorage.setItem(
      "sidebar-sections",
      JSON.stringify({ sections: [{ id: "exec", name: "Executive Team" }], assignments: {}, collapsed: [] }),
    );
    const onCreateSection = vi.fn();
    const ava = coworker("ava", "Ava");
    render(<ActionsHarness coworkers={[ava]} onCreateSection={onCreateSection} />);
    fireEvent.click(screen.getByText("open"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Move to/ }));
    expect(screen.getByRole("menuitemradio", { name: /Unassigned/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Executive Team/ }));
    expect(readSectionsState().assignments).toEqual({ ava: "exec" });

    fireEvent.click(screen.getByText("open"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Move to/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Create group/ }));
    expect(onCreateSection).toHaveBeenCalledWith(ava);
  });
});
