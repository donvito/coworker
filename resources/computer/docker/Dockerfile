# Desktop image for Coworker's shared computer. Runs unprivileged.
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8

RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb x11vnc novnc websockify xdotool scrot x11-utils x11-xserver-utils dbus-x11 \
      xfce4 xfce4-terminal mousepad \
      chromium fonts-liberation fonts-noto-core fonts-noto-color-emoji \
      python3 python3-pip python3-venv nodejs npm \
      git curl wget ca-certificates unzip zip jq nano less procps net-tools sudo xdg-utils tini \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --shell /bin/bash --uid 1000 coworker \
    && echo "coworker ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/coworker \
    && mkdir -p /workspace && chown coworker:coworker /workspace

COPY coworker-open-url /usr/local/bin/coworker-open-url
COPY start-desktop /usr/local/bin/start-desktop
COPY coworker-agent.js /usr/local/bin/coworker-agent
RUN chmod +x /usr/local/bin/coworker-open-url /usr/local/bin/start-desktop /usr/local/bin/coworker-agent \
    && update-alternatives --install /usr/bin/x-www-browser x-www-browser /usr/local/bin/coworker-open-url 200

USER coworker
WORKDIR /workspace
ENV DISPLAY=:0 RESOLUTION=1280x800 HOME=/home/coworker
EXPOSE 6080
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/start-desktop"]
