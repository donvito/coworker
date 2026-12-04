#!/usr/bin/env python3
"""WebSocket-to-TCP bridge for the VNC server, for desktops that ship without noVNC.

Usage: vnc-bridge.py LISTEN_PORT VNC_PORT
"""
import base64
import hashlib
import socket
import struct
import sys
import threading

GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_HEADER = 16384


def read_exact(conn, size):
    data = b""
    while len(data) < size:
        chunk = conn.recv(size - len(data))
        if not chunk:
            raise ConnectionError("closed")
        data += chunk
    return data


def send_frame(conn, opcode, payload, lock):
    size = len(payload)
    if size < 126:
        header = struct.pack("!BB", 0x80 | opcode, size)
    elif size < 65536:
        header = struct.pack("!BBH", 0x80 | opcode, 126, size)
    else:
        header = struct.pack("!BBQ", 0x80 | opcode, 127, size)
    with lock:
        conn.sendall(header + payload)


def handshake(conn):
    request = b""
    while b"\r\n\r\n" not in request:
        chunk = conn.recv(4096)
        if not chunk or len(request) > MAX_HEADER:
            return False
        request += chunk
    lines = request.split(b"\r\n\r\n", 1)[0].decode("latin-1").split("\r\n")
    headers = {}
    for line in lines[1:]:
        if ":" in line:
            name, value = line.split(":", 1)
            headers[name.strip().lower()] = value.strip()
    key = headers.get("sec-websocket-key")
    if "websocket" not in headers.get("upgrade", "").lower() or not key:
        conn.sendall(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        return False
    accept = base64.b64encode(hashlib.sha1(key.encode() + GUID).digest()).decode()
    response = (
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        f"Sec-WebSocket-Accept: {accept}\r\n"
    )
    offered = [item.strip() for item in headers.get("sec-websocket-protocol", "").split(",") if item.strip()]
    if offered:
        response += f"Sec-WebSocket-Protocol: {'binary' if 'binary' in offered else offered[0]}\r\n"
    conn.sendall((response + "\r\n").encode())
    return True


def client_to_vnc(client, vnc, lock):
    try:
        while True:
            first, second = read_exact(client, 2)
            opcode = first & 0x0F
            size = second & 0x7F
            if size == 126:
                size = struct.unpack("!H", read_exact(client, 2))[0]
            elif size == 127:
                size = struct.unpack("!Q", read_exact(client, 8))[0]
            mask = read_exact(client, 4) if second & 0x80 else None
            payload = read_exact(client, size) if size else b""
            if mask:
                payload = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
            if opcode == 0x8:
                send_frame(client, 0x8, b"", lock)
                break
            if opcode == 0x9:
                send_frame(client, 0xA, payload, lock)
            elif opcode in (0x0, 0x1, 0x2):
                vnc.sendall(payload)
    except (ConnectionError, OSError):
        pass
    finally:
        for conn in (vnc, client):
            try:
                conn.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def serve(client, vnc_port):
    lock = threading.Lock()
    vnc = None
    try:
        client.settimeout(15)
        if not handshake(client):
            return
        client.settimeout(None)
        vnc = socket.create_connection(("127.0.0.1", vnc_port), timeout=10)
        vnc.settimeout(None)
        threading.Thread(target=client_to_vnc, args=(client, vnc, lock), daemon=True).start()
        while True:
            data = vnc.recv(65536)
            if not data:
                break
            send_frame(client, 0x2, data, lock)
        send_frame(client, 0x8, b"", lock)
    except (ConnectionError, OSError):
        pass
    finally:
        for conn in (vnc, client):
            if conn:
                try:
                    conn.close()
                except OSError:
                    pass


def main():
    listen_port, vnc_port = int(sys.argv[1]), int(sys.argv[2])
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("0.0.0.0", listen_port))
    server.listen(16)
    while True:
        client, _ = server.accept()
        threading.Thread(target=serve, args=(client, vnc_port), daemon=True).start()


if __name__ == "__main__":
    main()
