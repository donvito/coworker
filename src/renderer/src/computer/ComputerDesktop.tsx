import { useEffect, useRef, useState } from "react";
import RFB from "@novnc/novnc";
import { errorText } from "./use-computer";

type Link = "connecting" | "connected" | "disconnected";

/** Live remote desktop. Input reaches the computer only while `interactive` is set. */
export function ComputerDesktop({
  interactive,
  reconnectKey,
  onLinkChange,
}: {
  interactive: boolean;
  reconnectKey: number;
  onLinkChange?: (link: Link) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);
  const interactiveRef = useRef(interactive);
  const [link, setLink] = useState<Link>("connecting");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onLinkChange?.(link);
  }, [link, onLinkChange]);

  useEffect(() => {
    interactiveRef.current = interactive;
    if (rfb.current) {
      rfb.current.viewOnly = !interactive;
      if (interactive) rfb.current.focus();
    }
  }, [interactive]);

  useEffect(() => {
    let cancelled = false;
    let client: RFB | null = null;
    let retry: number | undefined;
    let attempts = 0;

    const connect = async () => {
      setLink("connecting");
      try {
        const connection = await window.coworker.computer.connectDesktop();
        if (cancelled || !host.current) return;
        host.current.replaceChildren();
        client = new RFB(host.current, connection.url, {
          credentials: connection.password ? { password: connection.password } : undefined,
          shared: true,
        });
        client.scaleViewport = true;
        client.resizeSession = false;
        client.focusOnClick = true;
        client.background = "transparent";
        client.viewOnly = !interactiveRef.current;
        client.addEventListener("connect", () => {
          attempts = 0;
          setError(null);
          setLink("connected");
        });
        client.addEventListener("disconnect", () => {
          // noVNC logs an error when a closed session is disconnected again.
          client = null;
          if (cancelled) return;
          rfb.current = null;
          setLink("disconnected");
          // Reconnect after short network drops; give up after a few tries.
          if (attempts < 5) {
            attempts += 1;
            retry = window.setTimeout(() => void connect(), 1000 * attempts);
          }
        });
        client.addEventListener("securityfailure", () =>
          setError("The desktop rejected the connection."),
        );
        rfb.current = client;
      } catch (reason) {
        if (cancelled) return;
        setError(errorText(reason));
        setLink("disconnected");
      }
    };
    void connect();

    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      rfb.current = null;
      try {
        client?.disconnect();
      } catch {
        // Already closed.
      }
    };
  }, [reconnectKey]);

  return (
    <div className={`computer-desktop ${interactive ? "interactive" : "view-only"}`}>
      <div className="computer-desktop-screen" ref={host} />
      {link !== "connected" ? (
        <div className="computer-desktop-overlay" role="status">
          {link === "connecting" ? "Connecting to the desktop…" : (error ?? "Desktop disconnected.")}
        </div>
      ) : null}
    </div>
  );
}
