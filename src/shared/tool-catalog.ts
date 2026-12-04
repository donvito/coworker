import type { RiskLevel, ToolPolicy } from "./contracts";

export interface ToolCatalogEntry {
  name: string;
  label: string;
  description: string;
  risk: RiskLevel;
  defaultPolicy: ToolPolicy;
  /** Volatile tools must execute every call and store only their audit-safe result. */
  volatile?: boolean;
  /** Distinct calls may repeat arguments, but replaying a completed call must not repeat its side effect. */
  idempotency?: "call";
}

export const toolCatalog = [
  {
    name: "skills.read",
    label: "Read enabled skill",
    description:
      "Load the instructions for an enabled skill and list its packaged resources. Call again with a relative path to read a text resource referenced by skill.md.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "coworkers.list",
    label: "List coworkers",
    description:
      "List the other coworkers on the team: id, name, role, description, tags, status, and whether one is the primary coworker. Use it to decide who to ask before sending a message.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "coworkers.send_message",
    label: "Message a coworker",
    description:
      "Send a message to another coworker by id or exact name. It is delivered to their queue and they work on it independently. With expectReply (default true) their answer comes back to you as a follow-up and is also shown to the user.",
    risk: "low",
    defaultPolicy: "automatic",
    idempotency: "call",
  },
  {
    name: "coworkers.activity",
    label: "Review coworker activity",
    description:
      "Summarize what other coworkers have been doing recently: status, tasks by outcome, and recent task titles with short results. Read-only.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "web.search",
    label: "Search the web",
    description:
      "Search the live web with a configured Firecrawl, Tavily, Exa, or SerpAPI key, or Firecrawl's free tier when no key is set. Set includeImages to also receive image references for the query.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "chat.attach_images",
    label: "Attach images to reply",
    description:
      "Attach up to 20 images to your chat reply. Each returned image has a ref; write ![caption](ref) in the reply to show it at that spot, and refs written side by side show as one item's photos. Images you do not place are shown above the reply. Use it the way an enabled skill instructs. Accepts only url values from the images list of a tool result in this task (for example web.search called with includeImages), copied exactly; links to pages are not images.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "browser.start_session",
    label: "Start browser control",
    description:
      "Open or reuse this coworker's visible browser and request task-scoped permission to control it. State the actual goal and optional HTTP(S) starting URL.",
    risk: "high",
    defaultPolicy: "approval",
    volatile: true,
  },
  {
    name: "browser.inspect",
    label: "Inspect browser page",
    description:
      "Inspect an open page in the approved browser session. Returns an accessibility snapshot and, for vision-capable models, a screenshot.",
    risk: "low",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "browser.act",
    label: "Use browser page",
    description:
      "Perform one validated browser action in the approved task-scoped session, then inspect the resulting page state.",
    risk: "high",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "browser.close",
    label: "Close controlled browser",
    description: "Close this coworker's controlled browser and revoke its active grant.",
    risk: "low",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "computer.start_session",
    label: "Start computer use",
    description:
      "Request task-scoped permission to use the shared computer and start it if needed. State the actual goal. Required before any work on the shared computer, including making files there. All coworkers share this one Linux desktop, its files, and its browser.",
    risk: "high",
    defaultPolicy: "approval",
    volatile: true,
  },
  {
    name: "computer.screenshot",
    label: "Look at computer screen",
    description: "Capture the shared computer's desktop. Vision-capable models receive the image.",
    risk: "low",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "computer.act",
    label: "Use computer desktop",
    description:
      "Perform one mouse, keyboard, or open-URL action on the shared computer's desktop, then capture the resulting screen.",
    risk: "high",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "computer.execute",
    label: "Run computer command",
    description:
      "Run a shell command inside the shared computer (never on the user's own machine). Returns exit code, stdout, and stderr.",
    risk: "high",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "computer.list_files",
    label: "List computer files",
    description: "List a directory inside the shared computer.",
    risk: "low",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "computer.read_file",
    label: "Read computer file",
    description: "Read a text file inside the shared computer.",
    risk: "low",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "computer.write_file",
    label: "Write computer file",
    description: "Create or replace a text file inside the shared computer.",
    risk: "medium",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "computer.upload_file",
    label: "Copy file to computer",
    description: "Copy a file from this coworker's workspace to the shared computer (workspace → computer). Not a way to make a file on the computer: make it there with computer.execute or computer.write_file. Never replaces an existing computer file unless overwrite is true.",
    risk: "medium",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "computer.download_file",
    label: "Copy file from computer",
    description: "Copy a file from the shared computer into this coworker's workspace as an artifact (computer → workspace).",
    risk: "medium",
    defaultPolicy: "automatic",
    volatile: true,
  },
  { name: "skills.run", label: "Run skill script", description: "Execute a packaged script from an enabled skill with explicit authorized input files and an output destination. Returns registered artifacts.", risk: "medium", defaultPolicy: "automatic", idempotency: "call" },
  { name: "files.roots", label: "List file roots", description: "List workspace and granted folder root IDs, permissions, and default output destination.", risk: "low", defaultPolicy: "automatic", volatile: true },
  {
    name: "files.list",
    label: "List workspace files",
    description: "List files and folders inside this coworker's approved workspace.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "files.read",
    label: "Read workspace file",
    description: "Read a UTF-8 text file inside this coworker's approved workspace.",
    risk: "low",
    defaultPolicy: "automatic",
    volatile: true,
  },
  {
    name: "files.write",
    label: "Create workspace file",
    description: "Create or replace a UTF-8 file inside this coworker's approved workspace.",
    risk: "medium",
    defaultPolicy: "automatic",
    idempotency: "call",
  },
  {
    name: "files.edit",
    label: "Edit workspace text",
    description: "Replace one exact, unique text match in a UTF-8 workspace file, or append when oldText is empty. Read first and supply its revision. Managed context changes require user approval.",
    risk: "medium",
    defaultPolicy: "automatic",
    idempotency: "call",
  },
  {
    name: "folders.list",
    label: "List shared folders",
    description:
      "List the folders and access modes the user granted this coworker, or browse the files inside one of them. Call without arguments to see every granted folder.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "folders.read",
    label: "Read shared folder document",
    description:
      "Read a document or file from a user-granted folder. Extracts text from PDF, Word DOCX, Excel XLSX, and PowerPoint PPTX documents and reads text files directly. Writing requires an explicit read-write grant.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "invoice.create",
    label: "Create invoice",
    description:
      "Create a deterministic invoice directly in the PDF, Word DOCX, Markdown, or plain-text format explicitly selected by the user. This creates the final file; do not call documents.export afterward.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "documents.export",
    label: "Export office document",
    description:
      "Create PDF, Word DOCX, Excel XLSX, CSV, or PowerPoint PPTX files directly from polished semantic Markdown, or convert an existing Markdown/text workspace file. Use a Markdown table with a header row for Excel or CSV. For new documents, supply the final content and name so no intermediate Markdown file is created. Files are created in this coworker's workspace, never on the shared computer; when the user wants the file made on the computer, make it there with the computer tools instead.",
    risk: "medium",
    defaultPolicy: "automatic",
  },
  {
    name: "email.create_draft",
    label: "Create email draft",
    description: "Create an RFC 822 email draft in the coworker's workspace.",
    risk: "low",
    defaultPolicy: "automatic",
  },
  {
    name: "schedules.create",
    label: "Create schedule",
    description:
      "Create a durable one-time reminder or recurring schedule in the app's local scheduler. Use this by default whenever the user asks to schedule work, set a reminder, follow up later, or run something at a date or time. Do not create an ICS, Markdown, or other file for scheduling unless the user explicitly asks for a file export. The future task input must describe the work itself, not ask to create another schedule.",
    risk: "medium",
    defaultPolicy: "approval",
  },
  {
    name: "email.send",
    label: "Send email",
    description: "Send an email through the configured email integration.",
    risk: "high",
    defaultPolicy: "approval",
  },
  {
    name: "telegram.send",
    label: "Send Telegram message",
    description:
      "Send a message, and optionally workspace files, to the user's paired Telegram chat through the connected Telegram bot.",
    risk: "high",
    defaultPolicy: "approval",
  },
  {
    name: "discord.send",
    label: "Send Discord message",
    description:
      "Send a message, and optionally workspace files, to the user's paired Discord channel or thread through the connected Discord bot.",
    risk: "high",
    defaultPolicy: "approval",
  },
] as const satisfies readonly ToolCatalogEntry[];

export type ToolName = (typeof toolCatalog)[number]["name"];

export function getToolCatalogEntry(name: string): ToolCatalogEntry | undefined {
  return toolCatalog.find((tool) => tool.name === name);
}
