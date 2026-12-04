import type { ComputerCommandResult, ComputerFileEntry } from "@shared/computer";
import { shellQuote, type ExecOptions, type MouseButton } from "./provider";

type Exec = (command: string, options?: ExecOptions) => Promise<ComputerCommandResult>;

const buttonNumbers: Record<MouseButton, number> = { left: 1, middle: 2, right: 3 };
const scrollButtons = { up: 4, down: 5, left: 6, right: 7 } as const;

const keyAliases: Record<string, string> = {
  enter: "Return",
  return: "Return",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  space: "space",
  backspace: "BackSpace",
  delete: "Delete",
  del: "Delete",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "Page_Up",
  pagedown: "Page_Down",
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  shift: "shift",
  cmd: "super",
  meta: "super",
  super: "super",
  win: "super",
};

/** Convert names such as "Ctrl+L" or "Enter" to an xdotool key chord. */
export function xdotoolKey(key: string): string {
  const chord = key
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => keyAliases[part.toLowerCase()] ?? part)
    .join("+");
  if (!/^[A-Za-z0-9_+]+$/.test(chord)) throw new Error(`Unsupported key: ${key}`);
  return chord;
}

/**
 * Desktop input, screenshots, and file listing for any Linux computer that
 * has an X display with xdotool and scrot, driven only through shell commands.
 */
export class X11Driver {
  constructor(
    private readonly exec: Exec,
    private readonly display = ":0",
  ) {}

  private async run(command: string, timeoutMs = 20_000): Promise<string> {
    const result = await this.exec(`export DISPLAY=${this.display}; ${command}`, { timeoutMs });
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || result.stdout.trim() || `Desktop command failed (${result.exitCode})`);
    }
    return result.stdout;
  }

  /** Capture the screen; `readFile` fetches the image without the command-output limit. */
  async screenshot(readFile: (path: string) => Promise<Buffer>): Promise<Buffer> {
    const file = `/tmp/coworker-shot-${Date.now()}.png`;
    await this.run(`scrot --pointer --overwrite ${file}`, 30_000);
    try {
      return await readFile(file);
    } finally {
      await this.exec(`rm -f ${file}`, { timeoutMs: 10_000 }).catch(() => undefined);
    }
  }

  async moveMouse(x: number, y: number): Promise<void> {
    await this.run(`xdotool mousemove --sync ${x} ${y}`);
  }

  async click(x: number, y: number, button: MouseButton, count: number): Promise<void> {
    await this.run(
      `xdotool mousemove --sync ${x} ${y} click --repeat ${count} --delay 80 ${buttonNumbers[button]}`,
    );
  }

  async drag(from: [number, number], to: [number, number]): Promise<void> {
    await this.run(
      `xdotool mousemove --sync ${from[0]} ${from[1]} mousedown 1 sleep 0.15 mousemove --sync ${to[0]} ${to[1]} sleep 0.15 mouseup 1`,
    );
  }

  async scroll(x: number, y: number, direction: keyof typeof scrollButtons, amount: number): Promise<void> {
    await this.run(
      `xdotool mousemove --sync ${x} ${y} click --repeat ${amount} --delay 40 ${scrollButtons[direction]}`,
    );
  }

  async typeText(text: string): Promise<void> {
    for (let index = 0; index < text.length; index += 200) {
      await this.run(`xdotool type --delay 12 -- ${shellQuote(text.slice(index, index + 200))}`, 60_000);
    }
  }

  async pressKeys(keys: string[]): Promise<void> {
    await this.run(`xdotool key --delay 60 ${keys.map(xdotoolKey).join(" ")}`);
  }

  async openUrl(url: string): Promise<void> {
    await this.exec(
      `export DISPLAY=${this.display}; (coworker-open-url ${shellQuote(url)} || xdg-open ${shellQuote(url)}) >/tmp/coworker-open-url.log 2>&1`,
      { background: true },
    );
  }
}

export async function listFilesWithShell(exec: Exec, path: string): Promise<ComputerFileEntry[]> {
  const result = await exec(
    `cd ${shellQuote(path)} && find . -mindepth 1 -maxdepth 1 -printf '%y\\t%s\\t%f\\n' | head -n 1000`,
    { timeoutMs: 20_000 },
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `Cannot list ${path}`);
  const base = path.endsWith("/") ? path : `${path}/`;
  return result.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [type, size, ...name] = line.split("\t");
      const fileName = name.join("\t");
      return { name: fileName, path: `${base}${fileName}`, directory: type === "d", size: Number(size) || 0 };
    })
    .sort((left, right) =>
      left.directory === right.directory ? left.name.localeCompare(right.name) : left.directory ? -1 : 1,
    );
}
