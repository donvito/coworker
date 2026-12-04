import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  computerProviderAvailable,
  computerProviderIds,
  computerProviderLabels,
  computerProviderNeedsCredential,
  computerResolutions,
  type ComputerProviderId,
  type ComputerSettings,
} from "@shared/computer";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { errorText, useComputerState } from "./use-computer";

const providerNotes: Record<ComputerProviderId, string> = {
  docker:
    "Runs on this machine in an unprivileged container. Needs Docker Desktop or Docker Engine. The first start builds the desktop image, which takes a few minutes.",
  e2b: "Cloud desktop sandbox. Stopping pauses it and keeps files, software, and open programs.",
  daytona:
    "Cloud sandbox with computer use. Stopping keeps files and software; open programs are closed.",
  cloudflare:
    "Runs in your own Cloudflare account through a bridge Worker you deploy once (Workers Paid plan). See resources/computer/cloudflare-bridge.",
};

const credentialLabels: Record<ComputerProviderId, string> = {
  docker: "",
  e2b: "E2B API key",
  daytona: "Daytona API key",
  cloudflare: "Bridge token",
};

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <label className="settings-row">
      <span>
        <strong>{title}</strong>
        {hint ? <small>{hint}</small> : null}
      </span>
      {children}
    </label>
  );
}

function numberOrNull(value: string): number | null {
  const parsed = Number(value);
  return value.trim() !== "" && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function ComputerSettingsSection() {
  const state = useComputerState();
  const [settings, setSettings] = useState<ComputerSettings | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [pendingProvider, setPendingProvider] = useState<ComputerProviderId | null>(null);
  const [deleting, setDeleting] = useState<ComputerProviderId | null>(null);
  const api = window.coworker.computer;

  useEffect(() => {
    void window.coworker.computer.getSettings().then(setSettings);
  }, []);

  if (!state || !settings) return <section className="settings-section" />;

  const run = async (work: () => Promise<string | void>) => {
    setWorking(true);
    setNotice(null);
    try {
      const text = await work();
      if (text) setNotice({ kind: "success", text });
    } catch (error) {
      setNotice({ kind: "error", text: errorText(error) });
    } finally {
      setWorking(false);
    }
  };

  const patch = (change: Partial<ComputerSettings>) =>
    run(async () => {
      await api.updateSettings(change);
      setSettings(await api.getSettings());
    });

  const provider = settings.provider;
  const capabilities = state.capabilities;
  const active = state.status === "running" || state.status === "starting" || state.status === "stopping";
  const hasComputer = state.hasComputer;

  function chooseProvider(next: ComputerProviderId) {
    if (next === provider) return;
    if (active) {
      setNotice({ kind: "error", text: "Stop the computer before changing the provider." });
      return;
    }
    if (hasComputer) setPendingProvider(next);
    else void patch({ provider: next });
  }

  function saveCredential(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const apiKey = String(new FormData(form).get("apiKey") ?? "").trim();
    if (!apiKey) return;
    void run(async () => {
      await api.setCredential(provider, apiKey);
      form.reset();
      return `${credentialLabels[provider]} saved.`;
    });
  }

  function testConnection(form: HTMLFormElement | null) {
    const typed = form ? String(new FormData(form).get("apiKey") ?? "").trim() : "";
    void run(async () => {
      const result = await api.test(provider, typed || undefined, settings?.bridgeUrl);
      if (!result.ok) throw new Error(result.message);
      return result.message;
    });
  }

  return (
    <section className="settings-section computer-settings">
      <span className="eyebrow">Computer</span>
      <h2>Shared computer</h2>
      <p>
        One sandboxed Linux desktop for this app. Every coworker uses the same desktop, browser,
        files, and installed software, and you can watch or take control from the Computer tab
        beside a chat. Coworkers also need the <strong>computer-use</strong> skill and ask for
        approval before each task that uses it.
      </p>
      {notice ? (
        <div className={notice.kind === "error" ? "settings-notice error" : "settings-notice"} role={notice.kind === "error" ? "alert" : "status"}>
          {notice.text}
        </div>
      ) : null}

      <div className="settings-rows">
        <Row title="Enable the computer" hint="When off, no computer is started and coworkers cannot use one.">
          <span className="toggle">
            <input
              aria-label="Enable the computer"
              checked={settings.enabled}
              disabled={working}
              onChange={(event) => void patch({ enabled: event.target.checked })}
              type="checkbox"
            />
            <span />
          </span>
        </Row>
      </div>

      <h3>Provider</h3>
      <div className="provider-grid model-provider-grid">
        {computerProviderIds.map((id) => {
          const available = computerProviderAvailable(id);
          return (
            <button
              aria-pressed={provider === id}
              className={`provider-card model-provider-card${provider === id ? " selected" : ""}`}
              disabled={working || !available}
              key={id}
              onClick={() => chooseProvider(id)}
              type="button"
            >
              <span>
                <strong>{computerProviderLabels[id]}</strong>
                <small>
                  {!available
                    ? "Coming soon"
                    : id === provider
                      ? "Selected"
                      : state.otherComputers.includes(id)
                        ? "Has a saved computer"
                        : "Available"}
                </small>
              </span>
            </button>
          );
        })}
      </div>
      <p>{providerNotes[provider]}</p>

      {provider === "cloudflare" ? (
        <div className="settings-rows">
          <Row title="Bridge URL" hint="Address of your deployed coworker-computer-bridge Worker.">
            <input
              aria-label="Bridge URL"
              defaultValue={settings.bridgeUrl}
              key={settings.bridgeUrl}
              onBlur={(event) => {
                if (event.target.value.trim() !== settings.bridgeUrl) void patch({ bridgeUrl: event.target.value.trim() });
              }}
              placeholder="https://coworker-computer-bridge.example.workers.dev"
              type="url"
            />
          </Row>
        </div>
      ) : null}

      {computerProviderNeedsCredential(provider) ? (
        <form className="inline-credential-form model-credential-form" key={provider} onSubmit={saveCredential}>
          <div className="credential-form-heading">
            <strong>{credentialLabels[provider]}</strong>
            <small>
              {state.credentialConfigured ? (
                <>
                  <span className="credential-saved">
                    <Icon name="check" />
                    Saved and encrypted
                  </span>
                  {" · enter a new value to replace it"}
                </>
              ) : (
                "Stored encrypted on this device. Coworkers never see it."
              )}
            </small>
          </div>
          <input
            aria-label={credentialLabels[provider]}
            autoComplete="off"
            name="apiKey"
            placeholder={state.credentialConfigured ? "Stored — enter to replace" : credentialLabels[provider]}
            type="password"
          />
          <div className="credential-form-actions">
            <button className="primary-button" disabled={working}>
              Save
            </button>
            <button
              className="secondary-button"
              disabled={working}
              onClick={(event) => testConnection(event.currentTarget.form)}
              type="button"
            >
              Test connection
            </button>
            {state.credentialConfigured ? (
              <button
                className="ghost-button danger"
                disabled={working || active}
                onClick={() => void run(async () => void (await api.setCredential(provider, null)))}
                type="button"
              >
                Remove
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <div className="data-actions">
          <button className="secondary-button" disabled={working} onClick={() => testConnection(null)} type="button">
            Test connection
          </button>
        </div>
      )}

      <h3>Machine</h3>
      <p>Changes apply the next time a computer is created or started.</p>
      <div className="settings-rows">
        {capabilities.resolution ? (
          <Row title="Screen resolution">
            <select
              aria-label="Screen resolution"
              disabled={working}
              onChange={(event) => {
                const [width, height] = event.target.value.split("x").map(Number);
                void patch({ resolution: { width: width!, height: height! } });
              }}
              value={`${settings.resolution.width}x${settings.resolution.height}`}
            >
              {computerResolutions.map((item) => (
                <option key={item.width} value={`${item.width}x${item.height}`}>
                  {item.width} × {item.height}
                </option>
              ))}
            </select>
          </Row>
        ) : null}
        {capabilities.image ? (
          <Row
            title={provider === "docker" ? "Image" : provider === "e2b" ? "Template" : "Snapshot"}
            hint="Leave empty to use the default desktop."
          >
            <input
              aria-label="Image"
              defaultValue={settings.image}
              key={`${provider}:${settings.image}`}
              onBlur={(event) => {
                if (event.target.value.trim() !== settings.image) void patch({ image: event.target.value.trim() });
              }}
              placeholder="Default"
            />
          </Row>
        ) : null}
        {capabilities.region ? (
          <Row title="Region" hint="Leave empty to use your account default.">
            <input
              aria-label="Region"
              defaultValue={settings.region}
              key={`${provider}:${settings.region}`}
              onBlur={(event) => {
                if (event.target.value.trim() !== settings.region) void patch({ region: event.target.value.trim() });
              }}
              placeholder="Default"
            />
          </Row>
        ) : null}
        {capabilities.resources ? (
          <Row title="Resources" hint={`CPU cores, memory (GB)${provider === "docker" ? "" : ", and disk (GB)"}. Empty uses the provider default.`}>
            <span className="computer-resource-inputs">
              {(
                [
                  ["cpus", "CPUs"],
                  ["memoryGb", "Memory"],
                  ["diskGb", "Disk"],
                ] as const
              )
                .filter(([key]) => key !== "diskGb" || provider !== "docker")
                .map(([key, label]) => (
                  <input
                    aria-label={label}
                    defaultValue={settings[key] ?? ""}
                    key={`${provider}:${key}:${settings[key]}`}
                    min={1}
                    onBlur={(event) => {
                      const value = numberOrNull(event.target.value);
                      if (value !== settings[key]) void patch({ [key]: value });
                    }}
                    placeholder={label}
                    type="number"
                  />
                ))}
            </span>
          </Row>
        ) : null}
      </div>

      <h3>Lifecycle</h3>
      <div className="settings-rows">
        <Row title="Start with the app" hint="Start the computer when Coworker opens.">
          <span className="toggle">
            <input
              aria-label="Start with the app"
              checked={settings.autoStart}
              disabled={working}
              onChange={(event) => void patch({ autoStart: event.target.checked })}
              type="checkbox"
            />
            <span />
          </span>
        </Row>
        <Row
          title="Stop when the app quits"
          hint={
            capabilities.persistentMemory
              ? "The computer is paused; files and open programs are kept."
              : "Files and installed software are kept. Running programs are closed."
          }
        >
          <span className="toggle">
            <input
              aria-label="Stop when the app quits"
              checked={settings.stopOnQuit}
              disabled={working}
              onChange={(event) => void patch({ stopOnQuit: event.target.checked })}
              type="checkbox"
            />
            <span />
          </span>
        </Row>
        <Row
          title="Stop when idle"
          hint="Minutes without coworker or user activity before the computer stops, which limits cloud spending. 0 never stops it."
        >
          <input
            aria-label="Idle minutes"
            defaultValue={settings.idleTimeoutMinutes}
            key={settings.idleTimeoutMinutes}
            max={1440}
            min={0}
            onBlur={(event) => {
              const value = Math.max(0, Math.round(Number(event.target.value) || 0));
              if (value !== settings.idleTimeoutMinutes) void patch({ idleTimeoutMinutes: value });
            }}
            type="number"
          />
        </Row>
      </div>

      <h3>Saved computers</h3>
      {hasComputer || state.otherComputers.length > 0 ? (
        <ul className="computer-saved-list">
          {[...(hasComputer ? [provider] : []), ...state.otherComputers].map((id) => (
            <li key={id}>
              <span>
                <strong>{computerProviderLabels[id]}</strong>
                <small>{id === provider ? `Current · ${state.status}` : "Kept from an earlier provider"}</small>
              </span>
              <button className="ghost-button danger" disabled={working} onClick={() => setDeleting(id)} type="button">
                Delete computer
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No computer has been created yet.</p>
      )}

      {pendingProvider ? (
        <ConfirmDialog
          busyLabel="Switching…"
          confirmLabel={`Switch to ${computerProviderLabels[pendingProvider]}`}
          eyebrow="Change provider"
          onCancel={() => setPendingProvider(null)}
          onConfirm={async () => {
            await patch({ provider: pendingProvider });
            setPendingProvider(null);
          }}
          title="Switch to a different computer?"
        >
          <p>
          Files and software on the {computerProviderLabels[provider]} computer are not moved. That
          computer is kept, and you can switch back to it or delete it under Saved computers. Cloud
          providers may keep charging for stored computers.
          </p>
        </ConfirmDialog>
      ) : null}
      {deleting ? (
        <ConfirmDialog
          busyLabel="Deleting…"
          confirmLabel="Delete computer"
          eyebrow="Delete computer"
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            const target = deleting;
            await run(async () => {
              await api.destroy(target);
              return `The ${computerProviderLabels[target]} computer was deleted.`;
            });
            setDeleting(null);
          }}
          title={`Delete the ${computerProviderLabels[deleting]} computer?`}
        >
          <p>
          Its files, installed software, and browser data are permanently deleted. This cannot be
          undone.
          </p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
