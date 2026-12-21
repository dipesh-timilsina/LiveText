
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

function App() {
    const [mode, setMode] = useState("create");
    const [roomKeyInput, setRoomKeyInput] = useState("");
    const [roomKey, setRoomKey] = useState("");
    const [content, setContent] = useState("");

    const [loading, setLoading] = useState(false);
    const [status, setStatus] = useState("");
    const [saveStatus, setSaveStatus] = useState("Saved");
    const [error, setError] = useState("");

    const [attachments, setAttachments] = useState([]);
    const [uploading, setUploading] = useState(false);
    const [loadingFiles, setLoadingFiles] = useState(false);

    const fileInputRef = useRef(null);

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

    // LOAD ROOM ATTACHMENTS
    const loadAttachments = async (key) => {
        try {
            setLoadingFiles(true);

            const result = await attachmentRequest(
                `/api/rooms/${encodeURIComponent(key)}/attachments`
            );

            setAttachments(result.attachments || []);

        } catch (err) {
            setError(err.message || "Could not load shared files");
        } finally {
            setLoadingFiles(false);
        }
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

            firstSave.current = true;
            pendingLocalSave.current = false;
            localTypingUntil.current = 0;

            setContent(joined.content || "");
            setAttachments([]);
            setRoomKey(result.roomKey);
            setStatus("Room created successfully");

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
            if (!roomKeyInput.trim()) {
                setError("Please enter a room key");
                return;
            }

            setLoading(true);
            setError("");
            setStatus("");

            connectSocket();

            const key = roomKeyInput.trim();
            const result = await joinRoom(key);

            firstSave.current = true;
            pendingLocalSave.current = false;
            localTypingUntil.current = 0;

            setContent(result.content || "");
            setRoomKey(key);
            setAttachments([]);
            setStatus("Joined room successfully");

            await loadAttachments(key);

        } catch (err) {
            setError(err.message || "Could not join room");
            disconnectSocket();
        } finally {
            setLoading(false);
        }
    };

    // RECEIVE REAL-TIME TEXT UPDATES
    useEffect(() => {
        if (!roomKey) return;

        const handleTextUpdate = (newContent) => {
            if (Date.now() < localTypingUntil.current) {
                return;
            }

            pendingLocalSave.current = false;
            setContent(newContent);
            setSaveStatus("Synced");
        };

        const handleRoomDeleted = () => {
            pendingLocalSave.current = false;

            setRoomKey("");
            setContent("");
            setAttachments([]);
            setStatus("");
            setError("This room has been deleted.");

            disconnectSocket();
        };

        socket.on("text-updated", handleTextUpdate);
        socket.on("room-deleted", handleRoomDeleted);

        return () => {
            socket.off("text-updated", handleTextUpdate);
            socket.off("room-deleted", handleRoomDeleted);
        };
    }, [roomKey]);

    // AUTOMATICALLY SAVE TEXT
    useEffect(() => {
        if (!roomKey) return;

        if (firstSave.current) {
            firstSave.current = false;
            return;
        }

        if (!pendingLocalSave.current) {
            return;
        }

        pendingLocalSave.current = false;
        setSaveStatus("Syncing...");

        const timer = setTimeout(async () => {
            try {
                await sendText(roomKey, content);
                setSaveStatus("Saved");
            } catch (err) {
                setSaveStatus("Save failed");
                setError(err.message || "Could not synchronize text");
            }
        }, 400);

        return () => clearTimeout(timer);

    }, [content, roomKey]);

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
        if (!files.length || !roomKey) return;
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
            try {
                setStatus("Uploading " + (uploaded + 1) + " of " + valid.length + ": " + file.name);
                const formData = new FormData();
                formData.append("file", file);
                const result = await attachmentRequest(
                    "/api/rooms/" + encodeURIComponent(roomKey) + "/attachments",
                    { method: "POST", body: formData }
                );
                setAttachments((previous) => [result.attachment, ...previous]);
                uploaded += 1;
            } catch (uploadError) {
                failures.push(file.name + ": " + uploadError.message);
            }
        }
        setStatus(uploaded + " of " + valid.length + " file(s) uploaded successfully.");
        if (failures.length) setError(failures.join(" | "));
        setUploading(false);
    };

    // UPLOAD A GENERATED PDF TO A ROOM
    const uploadPdfToRoom = async (key, blob, filename) => {
        const formData = new FormData();
        formData.append("file", blob, filename);
        const result = await attachmentRequest(
            "/api/rooms/" + encodeURIComponent(key) + "/attachments",
            { method: "POST", body: formData }
        );
        setAttachments((previous) => [result.attachment, ...previous]);
        setStatus(filename + " shared successfully in this room.");
    };

    const handleSharePdf = async (blob, filename) => {
        if (!roomKey) throw new Error("There is no active room to share this PDF in.");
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
            firstSave.current = true;
            pendingLocalSave.current = false;
            localTypingUntil.current = 0;
            setContent(joined.content || "");
            setAttachments([]);
            setRoomKey(result.roomKey);
            await uploadPdfToRoom(result.roomKey, blob, filename);
            setStatus("Room created. " + filename + " is now shared with anyone who has the room key.");
        } catch (err) {
            disconnectSocket();
            throw err;
        } finally {
            setLoading(false);
        }
    };

    // DOWNLOAD FILE
    const handleDownload = async (attachment) => {
        try {
            setError("");

            const result = await attachmentRequest(
                `/api/rooms/${encodeURIComponent(roomKey)}/attachments/${attachment.id}/download`
            );

            window.open(
                result.downloadUrl,
                "_blank",
                "noopener,noreferrer"
            );

            setStatus(`Downloading ${attachment.file_name}`);

        } catch (err) {
            setError(err.message || "Could not download file");
        }
    };

    // DELETE INDIVIDUAL FILE
    const handleDeleteAttachment = async (attachment) => {
        const confirmed = window.confirm(
            `Are you sure you want to delete "${attachment.file_name}"?`
        );

        if (!confirmed) return;

        try {
            setError("");

            await attachmentRequest(
                `/api/rooms/${encodeURIComponent(roomKey)}/attachments/${attachment.id}`,
                {
                    method: "DELETE"
                }
            );

            setAttachments((previous) =>
                previous.filter((file) => file.id !== attachment.id)
            );

            setStatus("File deleted successfully");

        } catch (err) {
            setError(err.message || "Could not delete file");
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
        if (window.confirm("Are you sure you want to clear all shared text?")) {
            localTypingUntil.current = Date.now() + 1200;
            pendingLocalSave.current = true;

            setContent("");
            setSaveStatus("Editing...");
            setStatus("Text cleared");
        }
    };

    // DELETE ROOM
    const handleDeleteRoom = async () => {
        if (!window.confirm(
            "Permanently delete this room, its text, and all uploaded files?"
        )) {
            return;
        }

        try {
            setLoading(true);
            setError("");

            await deleteRoom(roomKey);

            pendingLocalSave.current = false;

            setRoomKey("");
            setContent("");
            setAttachments([]);
            setStatus("Room deleted successfully");

            disconnectSocket();

        } catch (err) {
            setError(err.message || "Could not delete room");
        } finally {
            setLoading(false);
        }
    };

    // LEAVE ROOM
    const handleLeaveRoom = () => {
        pendingLocalSave.current = false;

        setRoomKey("");
        setContent("");
        setAttachments([]);
        setStatus("");
        setError("");

        disconnectSocket();
    };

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
                            <p>Anyone with this key can edit the text.</p>
                        </div>

                        <span className="live-indicator">
                            <span></span> Live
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
                                disabled={uploading || loading}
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
                                            >
                                                Download
                                            </button>

                                            <button
                                                className="delete-button"
                                                onClick={() => handleDeleteAttachment(attachment)}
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
                            disabled={loading}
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
