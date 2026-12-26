
import { useState, useEffect, useRef } from "react";
import "./App.css";
import PdfConverter from "./components/PdfConverter.jsx";
import AdminPortal from "./components/AdminPortal.jsx";

import {
    createRoom,
    deleteRoom
} from "./services/api";

import API_URL from "./services/api";

import {
    socket,
    connectSocket,
    disconnectSocket,
    joinRoom,
    sendText
} from "./services/socket";

const MAX_FILE_SIZE = 50 * 1024 * 1024;

const API_FILE_TYPES =
    ".pdf,.doc,.docx,.txt,.csv,.jpg,.jpeg,.png,.gif,.webp,.zip";

const ROOM_STORAGE_KEY = "synctext.activeRoom.v1";

function readStoredRoom() {
    // The hidden admin page must never join a saved room.
    if (window.location.pathname === "/_room-admin") return null;
    try {
        const saved = JSON.parse(localStorage.getItem(ROOM_STORAGE_KEY) || "null");
        return saved && typeof saved.key === "string" &&
            (/^\d{4}$/.test(saved.key) || /^[a-f0-9]{32}$/.test(saved.key))
            ? { key: saved.key, createdAt: typeof saved.createdAt === "string" ? saved.createdAt : null }
            : null;
    } catch {
        return null;
    }
}

function rememberRoom(session) {
    try {
        localStorage.setItem(ROOM_STORAGE_KEY, JSON.stringify(session));
    } catch {
        // Storage may be disabled by the browser; the current session still works.
    }
}

function forgetRoom(session) {
    try {
        const saved = JSON.parse(localStorage.getItem(ROOM_STORAGE_KEY) || "null");
        if (!session || (saved?.key === session.key && saved.createdAt === session.createdAt)) {
            localStorage.removeItem(ROOM_STORAGE_KEY);
        }
    } catch {
        // Storage may be disabled.
    }
}

function App() {
    const [initialSession] = useState(readStoredRoom);
    const [mode, setMode] = useState("create");
    const [roomKeyInput, setRoomKeyInput] = useState("");
    const [roomKey, setRoomKey] = useState(initialSession?.key || "");
    const [roomReady, setRoomReady] = useState(false);
    const [content, setContent] = useState("");

    const [loading, setLoading] = useState(false);
    const [status, setStatus] = useState("");
    const [saveStatus, setSaveStatus] = useState("Saved");
    const [error, setError] = useState("");

    const [attachments, setAttachments] = useState([]);
    const [uploading, setUploading] = useState(false);
    const [loadingFiles, setLoadingFiles] = useState(Boolean(initialSession));

    const fileInputRef = useRef(null);
    const activeSessionRef = useRef(initialSession);
    const joinedSocketRef = useRef(null);
    const attachmentRequestId = useRef(0);

    const firstSave = useRef(true);
    const pendingLocalSave = useRef(false);
    const localTypingUntil = useRef(0);

    // API REQUEST HELPER
    const attachmentRequest = async (endpoint, options = {}) => {
        const response = await fetch(`${API_URL}${endpoint}`, options);

        let data = {};

        try {
            data = await response.json();
        } catch {
            throw new Error("Invalid server response");
        }

        if (!response.ok) {
            throw new Error(data.message || "Something went wrong");
        }

        return data;
    };

    // Load the authoritative attachment list. Ignore responses from an old
    // room or superseded requests, so fast uploads/deletes cannot bring back stale files.
    const loadAttachments = async (key, showLoading = false) => {
        const session = activeSessionRef.current;
        if (!session || session.key !== key) return;
        const requestId = ++attachmentRequestId.current;
        const current = () => activeSessionRef.current === session &&
            attachmentRequestId.current === requestId;
        if (showLoading) setLoadingFiles(true);
        try {
            const result = await attachmentRequest(
                `/api/rooms/${encodeURIComponent(key)}/attachments`
            );
            if (current()) setAttachments(result.attachments || []);
        } catch (err) {
            if (current() && showLoading) setError(err.message || "Could not load shared files");
        } finally {
            if (current()) setLoadingFiles(false);
        }
    };

    const activateRoom = (key, joined, message) => {
        const session = { key, createdAt: joined.createdAt || null };
        activeSessionRef.current = session;
        joinedSocketRef.current = socket.id;
        ++attachmentRequestId.current;
        rememberRoom(session);

        firstSave.current = true;
        pendingLocalSave.current = false;
        localTypingUntil.current = 0;
        setContent(joined.content || "");
        setAttachments([]);
        setLoadingFiles(true);
        setRoomKey(key);
        setRoomReady(socket.connected);
        setSaveStatus(socket.connected ? "Saved" : "Reconnecting...");
        setStatus(message);
    };

    const exitRoom = (message = "", errorMessage = "") => {
        forgetRoom(activeSessionRef.current);
        activeSessionRef.current = null;
        joinedSocketRef.current = null;
        ++attachmentRequestId.current;
        firstSave.current = true;
        pendingLocalSave.current = false;
        localTypingUntil.current = 0;
        setRoomReady(false);
        setRoomKey("");
        setRoomKeyInput("");
        setContent("");
        setAttachments([]);
        setLoadingFiles(false);
        setUploading(false);
        setSaveStatus("Saved");
        setStatus(message);
        setError(errorMessage);
        disconnectSocket();
    };

    // CREATE ROOM
    const handleCreateRoom = async () => {
        try {
            setLoading(true);
            setError("");
            setStatus("");
            const result = await createRoom();
            connectSocket();
            const joined = await joinRoom(result.roomKey);
            activateRoom(result.roomKey, joined, "Room created successfully");
        } catch (err) {
            setError(err.message || "Could not create room");
            disconnectSocket();
        } finally {
            setLoading(false);
        }
    };

    // JOIN ROOM
    const handleJoinRoom = async () => {
        try {
            const key = roomKeyInput.trim();
            if (!key) {
                setError("Please enter a room key");
                return;
            }
            setLoading(true);
            setError("");
            setStatus("");
            connectSocket();
            const result = await joinRoom(key);
            activateRoom(key, result, "Joined room successfully");
        } catch (err) {
            setError(err.message || "Could not join room");
            disconnectSocket();
        } finally {
            setLoading(false);
        }
    };

    // Restore the saved room on page load and rejoin after every Socket.IO
    // reconnect. Joining is confirmed by the server before editing is enabled.
    useEffect(() => {
        if (!roomKey) return;
        const session = activeSessionRef.current;
        if (!session || session.key !== roomKey) return;
        let cancelled = false;
        let joiningSocket = null;
        let retryTimer;
        const current = () => !cancelled && activeSessionRef.current === session;

        const resumeRoom = async () => {
            if (!current() || !socket.connected) return;
            const connectionId = socket.id;
            if (joinedSocketRef.current === connectionId) {
                loadAttachments(roomKey, true);
                return;
            }
            if (joiningSocket === connectionId) return;
            joiningSocket = connectionId;
            try {
                const joined = await joinRoom(roomKey, session.createdAt);
                if (!current() || socket.id !== connectionId) return;
                session.createdAt = joined.createdAt || session.createdAt;
                rememberRoom(session);
                joinedSocketRef.current = connectionId;
                firstSave.current = true;
                pendingLocalSave.current = false;
                localTypingUntil.current = 0;
                setContent(joined.content || "");
                setRoomReady(true);
                setSaveStatus("Saved");
                setError("");
                setStatus("Room connected");
                loadAttachments(roomKey, true);
            } catch (err) {
                if (!current() || socket.id !== connectionId) return;
                if (["ROOM_NOT_FOUND", "ROOM_REPLACED", "INVALID_ROOM"].includes(err.code)) {
                    exitRoom("", "Your saved room no longer exists.");
                } else {
                    setRoomReady(false);
                    setError("Could not reconnect yet. Retrying automatically...");
                    clearTimeout(retryTimer);
                    retryTimer = setTimeout(resumeRoom, 5000);
                }
            } finally {
                if (joiningSocket === connectionId) joiningSocket = null;
            }
        };

        const handleTextUpdate = (newContent) => {
            if (!current() || Date.now() < localTypingUntil.current) return;
            pendingLocalSave.current = false;
            setContent(newContent);
            setSaveStatus("Synced");
        };

        const handleAttachmentsChanged = (event) => {
            if (current() && event?.roomKey === roomKey) loadAttachments(roomKey);
        };

        const handleRoomDeleted = (event) => {
            if (current() && (!event?.roomKey || event.roomKey === roomKey)) {
                exitRoom("", "This room has been deleted.");
            }
        };

        const handleDisconnect = () => {
            if (!current()) return;
            joinedSocketRef.current = null;
            setRoomReady(false);
            setSaveStatus("Reconnecting...");
            setStatus("Connection lost. Reconnecting...");
        };

        const handleConnectError = () => {
            if (current()) setStatus("Reconnecting to your room...");
        };

        const refreshOnReturn = () => {
            if (!current() || document.visibilityState === "hidden") return;
            if (!socket.connected) connectSocket();
            else if (joinedSocketRef.current === socket.id) loadAttachments(roomKey);
            else resumeRoom();
        };

        socket.on("connect", resumeRoom);
        socket.on("connect_error", handleConnectError);
        socket.on("disconnect", handleDisconnect);
        socket.on("text-updated", handleTextUpdate);
        socket.on("attachments-changed", handleAttachmentsChanged);
        socket.on("room-deleted", handleRoomDeleted);
        window.addEventListener("focus", refreshOnReturn);
        window.addEventListener("online", refreshOnReturn);
        document.addEventListener("visibilitychange", refreshOnReturn);

        if (socket.connected) resumeRoom();
        else connectSocket();

        // A low-frequency visible-tab refresh also recovers any missed notification.
        const refreshTimer = setInterval(refreshOnReturn, 30000);
        return () => {
            cancelled = true;
            clearTimeout(retryTimer);
            clearInterval(refreshTimer);
            socket.off("connect", resumeRoom);
            socket.off("connect_error", handleConnectError);
            socket.off("disconnect", handleDisconnect);
            socket.off("text-updated", handleTextUpdate);
            socket.off("attachments-changed", handleAttachmentsChanged);
            socket.off("room-deleted", handleRoomDeleted);
            window.removeEventListener("focus", refreshOnReturn);
            window.removeEventListener("online", refreshOnReturn);
            document.removeEventListener("visibilitychange", refreshOnReturn);
        };
    }, [roomKey]);

    // AUTOMATICALLY SAVE TEXT
    useEffect(() => {
        if (!roomKey || !roomReady) return;

        if (firstSave.current) {
            firstSave.current = false;
            return;
        }

        if (!pendingLocalSave.current) {
            return;
        }

        pendingLocalSave.current = false;
        setSaveStatus("Syncing...");

        const session = activeSessionRef.current;
        const timer = setTimeout(async () => {
            if (activeSessionRef.current !== session) return;
            try {
                await sendText(roomKey, content);
                if (activeSessionRef.current === session) setSaveStatus("Saved");
            } catch (err) {
                if (activeSessionRef.current === session) {
                    setSaveStatus("Save failed");
                    setError(err.message || "Could not synchronize text");
                }
            }
        }, 400);

        return () => clearTimeout(timer);

    }, [content, roomKey, roomReady]);

    // HANDLE LOCAL TYPING
    const handleEditorChange = (e) => {
        localTypingUntil.current = Date.now() + 1200;
        pendingLocalSave.current = true;

        setContent(e.target.value);
        setSaveStatus("Editing...");
    };

    // UPLOAD MULTIPLE FILES
    const handleFileUpload = async (e) => {
        const files = Array.from(e.target.files || []);
        if (!files.length || !roomKey || !roomReady) return;
        const session = activeSessionRef.current;
        e.target.value = "";
        const valid = files.filter((file) => file.size <= MAX_FILE_SIZE);
        const rejected = files.length - valid.length;
        if (!valid.length) {
            setError("Each file must be 50 MB or smaller.");
            return;
        }
        setUploading(true);
        setError(rejected ? rejected + " file(s) skipped because they exceed 50 MB." : "");
        let uploaded = 0;
        const failures = [];
        for (const file of valid) {
            if (activeSessionRef.current !== session) return;
            try {
                setStatus("Uploading " + (uploaded + 1) + " of " + valid.length + ": " + file.name);
                const formData = new FormData();
                formData.append("file", file);
                await attachmentRequest(
                    "/api/rooms/" + encodeURIComponent(roomKey) + "/attachments",
                    { method: "POST", body: formData }
                );
                if (activeSessionRef.current !== session) return;
                // Fetch the same authoritative list other room members receive.
                loadAttachments(roomKey);
                uploaded += 1;
            } catch (uploadError) {
                failures.push(file.name + ": " + uploadError.message);
            }
        }
        if (activeSessionRef.current !== session) return;
        setStatus(uploaded + " of " + valid.length + " file(s) uploaded successfully.");
        if (failures.length) setError(failures.join(" | "));
        setUploading(false);
    };

    // UPLOAD A GENERATED PDF TO A ROOM
    const uploadPdfToRoom = async (key, blob, filename) => {
        const session = activeSessionRef.current;
        if (!session || session.key !== key) throw new Error("No active room.");
        const formData = new FormData();
        formData.append("file", blob, filename);
        await attachmentRequest(
            "/api/rooms/" + encodeURIComponent(key) + "/attachments",
            { method: "POST", body: formData }
        );
        if (activeSessionRef.current === session) {
            loadAttachments(key);
            setStatus(filename + " shared successfully in this room.");
        }
    };

    const handleSharePdf = async (blob, filename) => {
        if (!roomKey || !roomReady) throw new Error("Wait for the room to reconnect before sharing.");
        await uploadPdfToRoom(roomKey, blob, filename);
    };

    // Create a room automatically when the user chooses Create Room & Share.
    const handleCreateRoomAndSharePdf = async (blob, filename) => {
        setLoading(true);
        setError("");
        try {
            const result = await createRoom();
            connectSocket();
            const joined = await joinRoom(result.roomKey);
            activateRoom(result.roomKey, joined, "Room created successfully");
            await uploadPdfToRoom(result.roomKey, blob, filename);
            if (activeSessionRef.current?.key === result.roomKey) {
                setStatus("Room created. " + filename + " is now shared with anyone who has the room key.");
            }
        } catch (err) {
            if (!activeSessionRef.current) disconnectSocket();
            throw err;
        } finally {
            setLoading(false);
        }
    };

    // DOWNLOAD FILE
    const handleDownload = async (attachment) => {
        if (!roomReady) return;
        const session = activeSessionRef.current;
        try {
            setError("");

            const result = await attachmentRequest(
                `/api/rooms/${encodeURIComponent(roomKey)}/attachments/${attachment.id}/download`
            );

            if (activeSessionRef.current !== session) return;
            window.open(
                result.downloadUrl,
                "_blank",
                "noopener,noreferrer"
            );

            setStatus(`Downloading ${attachment.file_name}`);

        } catch (err) {
            if (activeSessionRef.current === session) setError(err.message || "Could not download file");
        }
    };

    // DELETE INDIVIDUAL FILE
    const handleDeleteAttachment = async (attachment) => {
        const confirmed = window.confirm(
            `Are you sure you want to delete "${attachment.file_name}"?`
        );

        if (!confirmed || !roomReady) return;
        const session = activeSessionRef.current;

        try {
            setError("");

            await attachmentRequest(
                `/api/rooms/${encodeURIComponent(roomKey)}/attachments/${attachment.id}`,
                {
                    method: "DELETE"
                }
            );

            if (activeSessionRef.current === session) {
                loadAttachments(roomKey);
                setStatus("File deleted successfully");
            }

        } catch (err) {
            if (activeSessionRef.current === session) setError(err.message || "Could not delete file");
        }
    };

    // FORMAT FILE SIZE
    const formatFileSize = (bytes) => {
        if (!bytes || bytes <= 0) return "0 Bytes";

        const units = ["Bytes", "KB", "MB", "GB"];
        const index = Math.floor(Math.log(bytes) / Math.log(1024));

        return `${(bytes / Math.pow(1024, index)).toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
    };

    // FORMAT DATE
    const formatDate = (date) => {
        return new Date(date).toLocaleString();
    };

    // FILE ICON
    const getFileIcon = (file) => {
        if (file.mime_type?.startsWith("image/")) {
            return "🖼️";
        }

        if (file.mime_type === "application/pdf") {
            return "📕";
        }

        if (file.mime_type?.includes("word")) {
            return "📘";
        }

        if (file.mime_type === "text/plain") {
            return "📄";
        }

        if (file.mime_type === "text/csv") {
            return "📊";
        }

        if (file.mime_type?.includes("zip")) {
            return "🗜️";
        }

        return "📁";
    };

    // COPY ROOM KEY
    const copyRoomKey = async () => {
        try {
            await navigator.clipboard.writeText(roomKey);
            setStatus("Room key copied!");
            setError("");
        } catch {
            setError("Unable to copy room key");
        }
    };

    // COPY TEXT
    const copyText = async () => {
        try {
            await navigator.clipboard.writeText(content);
            setStatus("Text copied successfully!");
            setError("");
        } catch {
            setError("Unable to copy text");
        }
    };

    // CLEAR TEXT
    const clearText = () => {
        if (roomReady && window.confirm("Are you sure you want to clear all shared text?")) {
            localTypingUntil.current = Date.now() + 1200;
            pendingLocalSave.current = true;

            setContent("");
            setSaveStatus("Editing...");
            setStatus("Text cleared");
        }
    };

    // DELETE ROOM
    const handleDeleteRoom = async () => {
        if (!roomReady || !window.confirm(
            "Permanently delete this room, its text, and all uploaded files?"
        )) return;
        const session = activeSessionRef.current;
        try {
            setLoading(true);
            setError("");
            await deleteRoom(roomKey);
            // The server also broadcasts deletion. Do not clear a different room.
            if (activeSessionRef.current === session) exitRoom("Room deleted successfully");
            else if (!activeSessionRef.current) {
                setError("");
                setStatus("Room deleted successfully");
            }
        } catch (err) {
            if (activeSessionRef.current === session) setError(err.message || "Could not delete room");
        } finally {
            setLoading(false);
        }
    };

    // LEAVE ROOM: this only ends the local session, not the actual room.
    const handleLeaveRoom = () => exitRoom();

    if (window.location.pathname === "/_room-admin") return <AdminPortal />;

    return (
        <div className="app">

            <header className="header">
                <a href="/" className="logo">
                    SyncText<span>.</span>
                </a>

                <p>Share text instantly across your devices.</p>
            </header>

            {!roomKey ? (

                <main className="container">

                    <div className="tabs">
                        <button
                            className={mode === "create" ? "active" : ""}
                            onClick={() => {
                                setMode("create");
                                setError("");
                                setStatus("");
                            }}
                        >
                            Create Room
                        </button>

                        <button
                            className={mode === "join" ? "active" : ""}
                            onClick={() => {
                                setMode("join");
                                setError("");
                                setStatus("");
                            }}
                        >
                            Join Room
                        </button>
                    </div>

                    {mode === "create" ? (

                        <section>
                            <h2>Create a new room</h2>

                            <p>
                                Start a shared text room and get a unique
                                access key to share with anyone.
                            </p>

                            <button
                                className="primary"
                                onClick={handleCreateRoom}
                                disabled={loading}
                            >
                                {loading ? "Creating..." : "Create Room"}
                            </button>
                        </section>

                    ) : (

                        <section>
                            <h2>Join an existing room</h2>

                            <p>
                                Enter the room access key to access
                                and edit shared text.
                            </p>

                            <input
                                type="text"
                                placeholder="Enter room access key"
                                value={roomKeyInput}
                                onChange={(e) =>
                                    setRoomKeyInput(e.target.value)
                                }
                            />

                            <button
                                className="primary"
                                onClick={handleJoinRoom}
                                disabled={loading}
                            >
                                {loading ? "Joining..." : "Join Room"}
                            </button>
                        </section>
                    )}

                    {error && <div className="error">{error}</div>}
                    {status && <div className="message">{status}</div>}

                    <PdfConverter onShare={handleSharePdf} onCreateRoomAndShare={handleCreateRoomAndSharePdf} hasRoom={false} />

                </main>

            ) : (

                <main className="editor-container">

                    <div className="room-header">

                        <div>
                            <h2>Shared Text Room</h2>
                            <p>{roomReady ? "Anyone with this key can edit the text." : "Restoring your room. Please wait, or leave to return to the home page."}</p>
                        </div>

                        <span className="live-indicator">
                            <span></span> {roomReady ? "Live" : "Reconnecting..."}
                        </span>

                    </div>

                    <div className="room-key-box">

                        <div>
                            <small>ROOM ACCESS KEY</small>
                            <strong>{roomKey}</strong>
                        </div>

                        <button onClick={copyRoomKey}>
                            Copy Key
                        </button>

                    </div>

                    <div className="editor-toolbar">

                        <span>{content.length} characters</span>

                        <div className="save-status">
                            {saveStatus}
                        </div>

                    </div>

                    <textarea
                        className="editor"
                        placeholder="Start typing here... Your text will automatically sync with everyone in this room."
                        value={content}
                        onChange={handleEditorChange}
                        spellCheck="false"
                        disabled={!roomReady}
                    />

                    <div className="editor-actions">

                        <button
                            className="secondary"
                            onClick={copyText}
                        >
                            Copy Text
                        </button>

                        <button
                            className="secondary"
                            onClick={clearText}
                            disabled={!roomReady}
                        >
                            Clear Text
                        </button>

                    </div>

                    <PdfConverter onShare={handleSharePdf} onCreateRoomAndShare={handleCreateRoomAndSharePdf} hasRoom={true} />

                    {/* FILE SHARING SECTION */}
                    <section className="attachments-section">

                        <div className="attachments-header">
                            <div>
                                <h2>Shared Files</h2>
                                <p>
                                    Upload and share documents and images
                                    with everyone in this room.
                                </p>
                            </div>

                            <button
                                className="primary"
                                onClick={() => fileInputRef.current?.click()}
                                disabled={uploading || loading || !roomReady}
                            >
                                {uploading ? "Uploading..." : "+ Upload Files"}
                            </button>
                        </div>

                        <input
                            ref={fileInputRef}
                            type="file"
                            multiple
                            accept={API_FILE_TYPES}
                            onChange={handleFileUpload}
                            style={{ display: "none" }}
                        />

                        <p className="file-limit">
                            Select multiple files at once. Maximum 50 MB per file.
                            Supported: PDF, Word, TXT, CSV, images and ZIP.
                        </p>

                        {loadingFiles ? (

                            <p className="files-empty">
                                Loading shared files...
                            </p>

                        ) : attachments.length === 0 ? (

                            <div className="files-empty">
                                <span>📂</span>
                                <p>No files shared yet.</p>
                                <small>Upload a document or image to get started.</small>
                            </div>

                        ) : (

                            <div className="attachment-list">

                                {attachments.map((attachment) => (

                                    <div
                                        className="attachment-item"
                                        key={attachment.id}
                                    >

                                        <div className="attachment-info">

                                            <span className="attachment-icon">
                                                {getFileIcon(attachment)}
                                            </span>

                                            <div className="attachment-details">
                                                <strong title={attachment.file_name}>
                                                    {attachment.file_name}
                                                </strong>

                                                <small>
                                                    {formatFileSize(Number(attachment.file_size))}
                                                    {" · "}
                                                    {formatDate(attachment.created_at)}
                                                </small>
                                            </div>

                                        </div>

                                        <div className="attachment-actions">

                                            <button
                                                className="secondary"
                                                onClick={() => handleDownload(attachment)}
                                                disabled={!roomReady}
                                            >
                                                Download
                                            </button>

                                            <button
                                                className="delete-button"
                                                onClick={() => handleDeleteAttachment(attachment)}
                                                disabled={!roomReady}
                                            >
                                                Delete
                                            </button>

                                        </div>

                                    </div>

                                ))}

                            </div>

                        )}

                    </section>

                    <div className="room-footer">

                        <button
                            className="leave-button"
                            onClick={handleLeaveRoom}
                        >
                            Leave Room
                        </button>

                        <button
                            className="delete-button"
                            onClick={handleDeleteRoom}
                            disabled={loading || !roomReady}
                        >
                            Delete Room
                        </button>

                    </div>

                    {status && <div className="message">{status}</div>}
                    {error && <div className="error">{error}</div>}

                </main>

            )}

            <footer>
                <div>SyncText © 2026 <span>Simple. Fast. Synchronized.</span></div>
                <div className="developer-credit">
                    Developed by{" "}
                    <a href="https://timilsinadipesh.com.np/" target="_blank" rel="noopener noreferrer">
                        Dipesh Timilsina
                    </a>
                </div>
            </footer>

        </div>
    );
}

export default App;
