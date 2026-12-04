import asyncio

from fastapi import WebSocket, WebSocketDisconnect


class ConnectionHub:
    """Call within the session lock so snapshots, updates and replacement are ordered."""
    def __init__(self):
        self.sockets: dict[tuple[str, str], WebSocket] = {}

    async def connect(self, code: str, client: str, socket: WebSocket):
        await socket.accept()
        old = self.sockets.get((code, client))
        self.sockets[code, client] = socket
        if old:
            await self.close(old, 1000)

    @staticmethod
    async def close(socket: WebSocket, status: int):
        try:
            await asyncio.wait_for(socket.close(code=status), 2)
        except (RuntimeError, OSError, WebSocketDisconnect, TimeoutError):
            pass

    async def disconnect(self, code: str, client: str, socket: WebSocket) -> bool:
        if self.sockets.get((code, client)) is not socket:
            return False
        del self.sockets[code, client]
        return True

    async def send_to(self, code: str, client: str, event: str, payload: dict):
        socket = self.sockets.get((code, client))
        if socket:
            try:
                await asyncio.wait_for(socket.send_json({"type": event, "payload": payload}), 3)
            except (RuntimeError, OSError, WebSocketDisconnect, TimeoutError):
                # The receive loop owns detach and the corresponding offline notification.
                await self.close(socket, 1011)

    async def broadcast(self, code: str, event: str, payload: dict):
        for room, client in tuple(self.sockets):
            if room == code:
                await self.send_to(code, client, event, payload)

    async def end(self, code: str):
        for key, socket in list(self.sockets.items()):
            if key[0] == code:
                del self.sockets[key]
                await self.close(socket, 1000)
