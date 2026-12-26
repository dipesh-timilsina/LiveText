
import { io } from "socket.io-client";

const SOCKET_URL =
    import.meta.env.DEV
        ? (import.meta.env.VITE_SOCKET_URL || "http://localhost:5000").replace(/\/$/, "")
        : "https://livetext-api.onrender.com";

export const socket = io(SOCKET_URL, {
    autoConnect: false,
    transports: ["websocket", "polling"]
});

export function connectSocket() {
    if (!socket.connected) {
        socket.connect();
    }
}

export function disconnectSocket() {
    // Also cancel an in-flight connection or automatic reconnect.
    socket.disconnect();
}

export function joinRoom(roomKey, createdAt = null) {
    return new Promise((resolve, reject) => {
        const request = createdAt ? { roomKey, createdAt } : roomKey;
        socket.timeout(20000).emit("join-room", request, (timeoutError, response) => {
            if (timeoutError) {
                reject(new Error("Connection timed out. Please try again."));
            } else if (response?.success) {
                resolve(response);
            } else {
                const error = new Error(response?.message || "Unable to join room");
                error.code = response?.code || (
                    response?.message === "Room not found" ? "ROOM_NOT_FOUND" :
                    response?.message === "Invalid room key" ? "INVALID_ROOM" : null
                );
                reject(error);
            }
        });
    });
}

export function sendText(roomKey, content) {
    return new Promise((resolve, reject) => {
        if (!socket.connected) {
            reject(new Error("Connection lost. Please wait for reconnection."));
            return;
        }
        socket.timeout(20000).emit("edit-text", { roomKey, content }, (timeoutError, response) => {
            if (timeoutError) {
                reject(new Error("Text synchronization timed out."));
            } else if (response?.success) {
                resolve(response);
            } else {
                reject(new Error(response?.message || "Unable to save text"));
            }
        });
    });
}
