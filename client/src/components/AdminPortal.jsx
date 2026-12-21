import { useCallback, useState } from "react";
import API_URL from "../services/api";

export default function AdminPortal() {
  const [secret, setSecret] = useState("");
  const [authenticated, setAuthenticated] = useState(false);
  const [rooms, setRooms] = useState([]);
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const request = async (path, options = {}) => {
    const response = await fetch(API_URL + path, {
      ...options,
      headers: { ...(options.headers || {}), "x-admin-key": secret }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "Admin request failed");
    return data;
  };

  const loadRooms = useCallback(async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await request("/api/admin/rooms");
      setRooms(data.rooms || []);
      setSelected([]);
      setAuthenticated(true);
    } catch (err) {
      setAuthenticated(false);
      setError(err.message || "Could not load rooms");
    } finally {
      setBusy(false);
    }
  }, [secret]);

  const login = async (e) => {
    e.preventDefault();
    await loadRooms();
  };

  const deleteRooms = async (targets, confirmation) => {
    if (!targets.length || !window.confirm(confirmation)) return;
    setBusy(true);
    setError("");
    setNotice("");
    const deleted = [];
    const failed = [];
    for (const room of targets) {
      try {
        await request("/api/admin/rooms/" + encodeURIComponent(room.room_key), { method: "DELETE" });
        deleted.push(room.room_key);
      } catch {
        failed.push(room.room_key);
      }
    }
    setRooms(current => current.filter(room => !deleted.includes(room.room_key)));
    setSelected(current => current.filter(key => !deleted.includes(key)));
    if (failed.length) {
      setError("Could not delete " + failed.length + " room(s): " + failed.join(", ") + ". Refresh and try again.");
    }
    if (deleted.length) {
      setNotice("Successfully deleted " + deleted.length + " room(s), including their uploaded files.");
    }
    setBusy(false);
  };

  const toggleRoom = (roomKey) => {
    setSelected(current => current.includes(roomKey)
      ? current.filter(key => key !== roomKey)
      : [...current, roomKey]);
  };

  const allSelected = rooms.length > 0 && selected.length === rooms.length;

  const formatDate = value => new Date(value).toLocaleString();
  const formatBytes = value => {
    const bytes = Number(value || 0);
    if (!bytes) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return (bytes / Math.pow(1024, index)).toFixed(index ? 1 : 0) + " " + units[index];
  };

  return <main className="admin-page">
    <div className="admin-top">
      <a href="/" className="admin-brand">SyncText <span>/ Admin</span></a>
      <span className="admin-lock">PRIVATE CONSOLE</span>
    </div>
    <section className="admin-panel">
      <h1>Room management</h1>
      <p>View every room currently stored in SyncText, check its activity and storage, and delete rooms you no longer need.</p>
      {!authenticated ? <form onSubmit={login} className="admin-login">
        <label>Admin access key</label>
        <input type="password" autoComplete="current-password" value={secret} onChange={e => setSecret(e.target.value)} placeholder="Enter admin secret" required />
        <button className="primary" disabled={busy}>{busy ? "Verifying..." : "Open Admin Portal"}</button>
      </form> : <>
        <div className="admin-controls">
          <span>All rooms</span>
          <button className="secondary" onClick={loadRooms} disabled={busy}>Refresh</button>
        </div>
        <div className="admin-summary"><strong>{rooms.length}</strong><span>total room(s)</span></div>
        {rooms.length > 0 && <div className="admin-bulk-controls">
          <label className="admin-select-all">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={e => setSelected(e.target.checked ? rooms.map(room => room.room_key) : [])}
              disabled={busy}
            />
            Select all ({rooms.length})
          </label>
          <span>{selected.length} selected</span>
          <button className="delete-button" onClick={() => deleteRooms(
            rooms.filter(room => selected.includes(room.room_key)),
            "Permanently delete " + selected.length + " selected room(s) and all their uploaded files? This cannot be undone."
          )} disabled={busy || selected.length === 0}>
            Delete Selected
          </button>
          <button className="delete-button" onClick={() => deleteRooms(
            rooms,
            "DANGER: Permanently delete ALL " + rooms.length + " rooms and every uploaded file in them? This cannot be undone."
          )} disabled={busy || rooms.length === 0}>
            Delete All
          </button>
        </div>}
        {busy ? <p className="admin-empty">Working…</p> : rooms.length === 0 ? <p className="admin-empty">There are no rooms in the database.</p> :
          <div className="admin-room-list">{rooms.map(room => <article className="admin-room" key={room.room_key}>
            <label className="admin-room-check">
              <input type="checkbox" checked={selected.includes(room.room_key)} onChange={() => toggleRoom(room.room_key)} disabled={busy} />
            </label>
            <div className="admin-room-main">
              <strong>Room {room.room_key} <span className={room.is_active ? "admin-status active" : "admin-status"}>{room.is_active ? "Active now" : "Inactive"}</span></strong>
              <small>Last active: {formatDate(room.last_activity_at)}</small>
              <small>Created: {formatDate(room.created_at)}</small>
              <small>{room.attachment_count} file(s) · {formatBytes(room.attachment_bytes)}</small>
            </div>
            <button className="delete-button" onClick={() => deleteRooms(
              [room],
              (room.is_active ? "This room currently has connected users. " : "") +
              "Permanently delete room " + room.room_key + " and all its uploaded files? This cannot be undone."
            )} disabled={busy}>Delete Room</button>
          </article>)}</div>
        }
      </>}
      {error && <div className="error">{error}</div>}
      {notice && <div className="message">{notice}</div>}
    </section>
    <p className="admin-footnote">This private page is not linked from the public navigation. Access is protected by a server-side admin key.</p>
  </main>;
}
