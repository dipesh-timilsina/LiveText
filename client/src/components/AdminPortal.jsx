import { useCallback, useState } from "react";
import API_URL from "../services/api";

export default function AdminPortal() {
  const [secret, setSecret] = useState("");
  const [authenticated, setAuthenticated] = useState(false);
  const [days, setDays] = useState("7");
  const [rooms, setRooms] = useState([]);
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

  const loadRooms = useCallback(async (period = days) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await request("/api/admin/rooms?inactiveDays=" + encodeURIComponent(period));
      setRooms(data.rooms || []);
      setAuthenticated(true);
    } catch (err) {
      setAuthenticated(false);
      setError(err.message || "Could not load rooms");
    } finally {
      setBusy(false);
    }
  }, [secret, days]);

  const login = async (e) => {
    e.preventDefault();
    await loadRooms(days);
  };

  const removeRoom = async (room) => {
    if (!window.confirm("Permanently delete room " + room.room_key + " and all its uploaded files? This cannot be undone.")) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request("/api/admin/rooms/" + encodeURIComponent(room.room_key), { method: "DELETE" });
      setRooms(current => current.filter(item => item.room_key !== room.room_key));
      setNotice("Room " + room.room_key + " and its files were deleted.");
    } catch (err) {
      setError(err.message || "Could not delete room");
    } finally {
      setBusy(false);
    }
  };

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
      <p>Review rooms that have had no recent activity and remove old rooms with their stored files.</p>
      {!authenticated ? <form onSubmit={login} className="admin-login">
        <label>Admin access key</label>
        <input type="password" autoComplete="current-password" value={secret} onChange={e => setSecret(e.target.value)} placeholder="Enter admin secret" required />
        <button className="primary" disabled={busy}>{busy ? "Verifying..." : "Open Admin Portal"}</button>
      </form> : <>
        <div className="admin-controls">
          <label>Inactive for
            <select value={days} onChange={e => { setDays(e.target.value); loadRooms(e.target.value); }}>
              <option value="1">More than 1 day</option>
              <option value="3">More than 3 days</option>
              <option value="7">More than 7 days</option>
              <option value="14">More than 14 days</option>
              <option value="30">More than 30 days</option>
              <option value="90">More than 90 days</option>
            </select>
          </label>
          <button className="secondary" onClick={() => loadRooms(days)} disabled={busy}>Refresh</button>
        </div>
        <div className="admin-summary"><strong>{rooms.length}</strong><span>inactive room(s)</span></div>
        {busy ? <p className="admin-empty">Loading rooms…</p> : rooms.length === 0 ? <p className="admin-empty">No rooms match this inactivity period.</p> :
          <div className="admin-room-list">{rooms.map(room => <article className="admin-room" key={room.room_key}>
            <div className="admin-room-main">
              <strong>Room {room.room_key}</strong>
              <small>Last active: {formatDate(room.last_activity_at)}</small>
              <small>Created: {formatDate(room.created_at)}</small>
              <small>{room.attachment_count} file(s) · {formatBytes(room.attachment_bytes)}</small>
            </div>
            <button className="delete-button" onClick={() => removeRoom(room)} disabled={busy}>Delete Room</button>
          </article>)}</div>
        }
      </>}
      {error && <div className="error">{error}</div>}
      {notice && <div className="message">{notice}</div>}
    </section>
    <p className="admin-footnote">This private page is not linked from the public navigation. Access is protected by a server-side admin key.</p>
  </main>;
}
