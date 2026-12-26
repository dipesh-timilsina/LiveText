
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import helmet from "helmet";
import { createServer } from "http";
import { Server } from "socket.io";
import { randomInt, randomUUID, timingSafeEqual } from "crypto";
import path from "path";
import multer from "multer";
import { createClient } from "@supabase/supabase-js";
import pool from "./db.js";

dotenv.config();

const app = express();
const httpServer = createServer(app);

const PORT = process.env.PORT || 5000;
const BUCKET = "livetext-files";
const MAX_FILE_SIZE = 50 * 1024 * 1024;

// SUPABASE CONFIGURATION
const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY
);

// ALLOWED FILE TYPES
const allowedMimeTypes = [
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
    "text/csv",
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
    "application/zip",
    "application/x-zip-compressed"
];

// ALLOWED FRONTEND ORIGINS
const allowedOrigins = [
    "http://localhost:5173",
    "http://localhost:5174",
    "http://localhost:5175",
    "https://sharelivetext.vercel.app",
    "https://synctext.vercel.app",
    "https://live-text-xi.vercel.app",
    "https://synctext.dipeshtimilsina.com.np",
    process.env.CLIENT_URL?.replace(/\/$/, "")
].filter(Boolean);

// MULTER CONFIGURATION
const storage = multer.memoryStorage();

const upload = multer({
    storage,
    limits: {
        fileSize: MAX_FILE_SIZE
    },
    fileFilter: (req, file, callback) => {
        if (!allowedMimeTypes.includes(file.mimetype)) {
            return callback(
                new Error("This file type is not supported.")
            );
        }

        callback(null, true);
    }
});

// VALID ROOM KEY
const isValidRoomKey = (key) => {
    return (
        typeof key === "string" &&
        (/^\d{4}$/.test(key) || /^[a-f0-9]{32}$/.test(key))
    );
};

// MIDDLEWARE
app.use(helmet());

app.use(cors({
    origin: allowedOrigins,
    methods: ["GET", "POST", "PUT", "DELETE"]
}));

app.use(express.json({ limit: "100kb" }));

// SOCKET.IO
const io = new Server(httpServer, {
    cors: {
        origin: allowedOrigins,
        methods: ["GET", "POST"]
    }
});

// CHECK ROOM EXISTS
async function roomExists(roomKey) {
    const result = await pool.query(
        "SELECT room_key FROM rooms WHERE room_key = $1",
        [roomKey]
    );

    return result.rows.length > 0;
}

// UPLOAD MIDDLEWARE ERROR HANDLER
function handleUpload(req, res, next) {
    upload.single("file")(req, res, (error) => {
        if (error) {
            return res.status(400).json({
                success: false,
                message:
                    error.code === "LIMIT_FILE_SIZE"
                        ? "File size cannot exceed 50 MB."
                        : error.message
            });
        }

        next();
    });
}


// ADMIN AUTHENTICATION — set ADMIN_SECRET in the backend environment.
function requireAdmin(req, res, next) {
    const configuredSecret = process.env.ADMIN_SECRET;
    const suppliedSecret = req.get("x-admin-key") || "";
    if (!configuredSecret) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    const suppliedBuffer = Buffer.from(suppliedSecret);
    const configuredBuffer = Buffer.from(configuredSecret);
    if (suppliedBuffer.length !== configuredBuffer.length || !timingSafeEqual(suppliedBuffer, configuredBuffer)) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    next();
}


// Track actual room access separately from content edits. This also upgrades existing databases.
await pool.query(`
    ALTER TABLE rooms
    ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ
`);
await pool.query("UPDATE rooms SET last_activity_at = COALESCE(last_activity_at, updated_at)");
await pool.query(`
    ALTER TABLE rooms
    ALTER COLUMN last_activity_at SET DEFAULT NOW(),
    ALTER COLUMN last_activity_at SET NOT NULL
`);

// ROOT ROUTE
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "SyncText API is running"
    });
});

// DATABASE TEST
app.get("/api/db-test", async (req, res) => {
    try {
        const result = await pool.query("SELECT NOW()");

        res.json({
            success: true,
            message: "Neon database connected successfully",
            time: result.rows[0].now
        });
    } catch (error) {
        console.error("Database test failed:", error);

        res.status(500).json({
            success: false,
            message: "Database connection failed"
        });
    }
});

// CREATE ROOM
app.post("/api/rooms", async (req, res) => {
    try {
        let roomKey = null;

        for (let attempt = 0; attempt < 30; attempt++) {
            const candidate = randomInt(0, 10000)
                .toString()
                .padStart(4, "0");

            const result = await pool.query(
                `INSERT INTO rooms (room_key)
                 VALUES ($1)
                 ON CONFLICT (room_key) DO NOTHING
                 RETURNING room_key`,
                [candidate]
            );

            if (result.rows.length > 0) {
                roomKey = result.rows[0].room_key;
                break;
            }
        }

        if (!roomKey) {
            return res.status(503).json({
                success: false,
                message: "Could not generate an available room key."
            });
        }

        res.status(201).json({
            success: true,
            roomKey
        });
    } catch (error) {
        console.error("Room creation failed:", error);

        res.status(500).json({
            success: false,
            message: "Could not create room"
        });
    }
});

// GET ROOM
app.get("/api/rooms/:roomKey", async (req, res) => {
    try {
        const { roomKey } = req.params;

        const result = await pool.query(
            `SELECT room_key, content, created_at, updated_at
             FROM rooms
             WHERE room_key = $1`,
            [roomKey]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Room not found"
            });
        }

        res.json({
            success: true,
            room: result.rows[0]
        });
    } catch (error) {
        console.error("Room retrieval failed:", error);

        res.status(500).json({
            success: false,
            message: "Could not retrieve room"
        });
    }
});

// UPDATE ROOM CONTENT
app.put("/api/rooms/:roomKey", async (req, res) => {
    try {
        const { roomKey } = req.params;
        const { content } = req.body;

        if (typeof content !== "string") {
            return res.status(400).json({
                success: false,
                message: "Content must be text"
            });
        }

        if (content.length > 100000) {
            return res.status(413).json({
                success: false,
                message: "Text exceeds the 100KB limit"
            });
        }

        const result = await pool.query(
            `UPDATE rooms
             SET content = $1, updated_at = NOW()
             WHERE room_key = $2
             RETURNING room_key, content, updated_at`,
            [content, roomKey]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Room not found"
            });
        }

        res.json({
            success: true,
            room: result.rows[0]
        });
    } catch (error) {
        console.error("Room update failed:", error);

        res.status(500).json({
            success: false,
            message: "Could not update room"
        });
    }
});

// UPLOAD ATTACHMENT
app.post(
    "/api/rooms/:roomKey/attachments",
    handleUpload,
    async (req, res) => {
        let storagePath = null;

        try {
            const { roomKey } = req.params;

            if (!isValidRoomKey(roomKey)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid room key"
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "Please select a file"
                });
            }

            if (!(await roomExists(roomKey))) {
                return res.status(404).json({
                    success: false,
                    message: "Room not found"
                });
            }

            const originalName = path
                .basename(req.file.originalname)
                .replace(/[\r\n]/g, "")
                .slice(0, 255);

            const extension = path
                .extname(originalName)
                .toLowerCase();

            const safeName = `${randomUUID()}${extension}`;

            storagePath = `${roomKey}/${safeName}`;

            const { error: uploadError } = await supabase
                .storage
                .from(BUCKET)
                .upload(storagePath, req.file.buffer, {
                    contentType: req.file.mimetype,
                    upsert: false
                });

            if (uploadError) {
                throw uploadError;
            }

            const result = await pool.query(
                `INSERT INTO attachments
                 (room_key, file_name, storage_path, mime_type, file_size)
                 VALUES ($1, $2, $3, $4, $5)
                 RETURNING id, room_key, file_name, mime_type,
                           file_size, created_at`,
                [
                    roomKey,
                    originalName,
                    storagePath,
                    req.file.mimetype,
                    req.file.size
                ]
            );

            // Only notify this room after storage and database writes succeed.
            io.to(roomKey).emit("attachments-changed", { roomKey });

            res.status(201).json({
                success: true,
                message: "File uploaded successfully",
                attachment: result.rows[0]
            });

        } catch (error) {
            console.error("File upload failed:", error);

            if (storagePath) {
                await supabase.storage
                    .from(BUCKET)
                    .remove([storagePath])
                    .catch(() => {});
            }

            res.status(500).json({
                success: false,
                message: "Could not upload file"
            });
        }
    }
);

// LIST ROOM ATTACHMENTS
app.get("/api/rooms/:roomKey/attachments", async (req, res) => {
    try {
        const { roomKey } = req.params;

        if (!isValidRoomKey(roomKey)) {
            return res.status(400).json({
                success: false,
                message: "Invalid room key"
            });
        }

        if (!(await roomExists(roomKey))) {
            return res.status(404).json({
                success: false,
                message: "Room not found"
            });
        }

        const result = await pool.query(
            `SELECT id, room_key, file_name, mime_type,
                    file_size, created_at
             FROM attachments
             WHERE room_key = $1
             ORDER BY created_at DESC`,
            [roomKey]
        );

        res.json({
            success: true,
            attachments: result.rows
        });

    } catch (error) {
        console.error("Attachment listing failed:", error);

        res.status(500).json({
            success: false,
            message: "Could not retrieve attachments"
        });
    }
});

// DOWNLOAD ATTACHMENT
app.get(
    "/api/rooms/:roomKey/attachments/:attachmentId/download",
    async (req, res) => {
        try {
            const { roomKey, attachmentId } = req.params;

            if (!isValidRoomKey(roomKey)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid room key"
                });
            }

            if (!/^\d+$/.test(attachmentId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid attachment ID"
                });
            }

            const result = await pool.query(
                `SELECT file_name, storage_path
                 FROM attachments
                 WHERE id = $1 AND room_key = $2`,
                [attachmentId, roomKey]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Attachment not found"
                });
            }

            const file = result.rows[0];

            const { data, error } = await supabase
                .storage
                .from(BUCKET)
                .createSignedUrl(file.storage_path, 60, {
                    download: file.file_name
                });

            if (error) {
                throw error;
            }

            res.json({
                success: true,
                downloadUrl: data.signedUrl
            });

        } catch (error) {
            console.error("File download failed:", error);

            res.status(500).json({
                success: false,
                message: "Could not generate download link"
            });
        }
    }
);

// DELETE INDIVIDUAL ATTACHMENT
app.delete(
    "/api/rooms/:roomKey/attachments/:attachmentId",
    async (req, res) => {
        try {
            const { roomKey, attachmentId } = req.params;

            if (
                !isValidRoomKey(roomKey) ||
                !/^\d+$/.test(attachmentId)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid room or attachment ID"
                });
            }

            const result = await pool.query(
                `SELECT storage_path
                 FROM attachments
                 WHERE id = $1 AND room_key = $2`,
                [attachmentId, roomKey]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Attachment not found"
                });
            }

            const storagePath = result.rows[0].storage_path;

            const { error: storageError } = await supabase
                .storage
                .from(BUCKET)
                .remove([storagePath]);

            if (storageError) {
                throw storageError;
            }

            await pool.query(
                "DELETE FROM attachments WHERE id = $1 AND room_key = $2",
                [attachmentId, roomKey]
            );

            io.to(roomKey).emit("attachments-changed", { roomKey });

            res.json({
                success: true,
                message: "Attachment deleted successfully"
            });

        } catch (error) {
            console.error("Attachment deletion failed:", error);

            res.status(500).json({
                success: false,
                message: "Could not delete attachment"
            });
        }
    }
);

// DELETE ROOM AND ITS STORED FILES
app.delete("/api/rooms/:roomKey", async (req, res) => {
    try {
        const { roomKey } = req.params;

        const attachments = await pool.query(
            "SELECT storage_path FROM attachments WHERE room_key = $1",
            [roomKey]
        );

        const storagePaths = attachments.rows.map(
            (file) => file.storage_path
        );

        if (storagePaths.length > 0) {
            const { error } = await supabase
                .storage
                .from(BUCKET)
                .remove(storagePaths);

            if (error) {
                throw error;
            }
        }

        const result = await pool.query(
            "DELETE FROM rooms WHERE room_key = $1 RETURNING room_key",
            [roomKey]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Room not found"
            });
        }

        io.to(roomKey).emit("room-deleted", { roomKey });
        io.in(roomKey).socketsLeave(roomKey);

        res.json({
            success: true,
            message: "Room and its attachments deleted successfully"
        });

    } catch (error) {
        console.error("Room deletion failed:", error);

        res.status(500).json({
            success: false,
            message: "Could not delete room and its attachments"
        });
    }
});


// HIDDEN ADMIN API — never expose room listings without the server-side admin secret.
app.get("/api/admin/rooms", requireAdmin, async (req, res) => {
    try {
        const activeRoomKeys = Array.from(io.sockets.adapter.rooms.entries())
            .filter(([key, members]) => isValidRoomKey(key) && members.size > 0)
            .map(([key]) => key);
        const result = await pool.query(
            `SELECT r.room_key, r.created_at, r.updated_at, r.last_activity_at,
                    COUNT(a.id)::int AS attachment_count,
                    COALESCE(SUM(a.file_size), 0)::bigint AS attachment_bytes
             FROM rooms r
             LEFT JOIN attachments a ON a.room_key = r.room_key
             GROUP BY r.room_key, r.created_at, r.updated_at, r.last_activity_at
             ORDER BY r.last_activity_at DESC`
        );
        const activeSet = new Set(activeRoomKeys);
        const rooms = result.rows.map(room => ({
            ...room,
            is_active: activeSet.has(room.room_key)
        }));
        res.json({ success: true, totalRooms: rooms.length, rooms });
    } catch (error) {
        console.error("Admin room listing failed:", error);
        res.status(500).json({ success: false, message: "Could not retrieve inactive rooms" });
    }
});

app.delete("/api/admin/rooms/:roomKey", requireAdmin, async (req, res) => {
    try {
        const { roomKey } = req.params;
        if (!isValidRoomKey(roomKey)) {
            return res.status(400).json({ success: false, message: "Invalid room key" });
        }
        const attachments = await pool.query(
            "SELECT storage_path FROM attachments WHERE room_key = $1",
            [roomKey]
        );
        const storagePaths = attachments.rows.map(file => file.storage_path);
        if (storagePaths.length) {
            const { error } = await supabase.storage.from(BUCKET).remove(storagePaths);
            if (error) throw error;
        }
        const result = await pool.query(
            "DELETE FROM rooms WHERE room_key = $1 RETURNING room_key",
            [roomKey]
        );
        if (!result.rows.length) {
            return res.status(404).json({ success: false, message: "Room not found" });
        }
        io.to(roomKey).emit("room-deleted", { roomKey });
        io.in(roomKey).socketsLeave(roomKey);
        res.json({ success: true, message: "Inactive room and its files deleted" });
    } catch (error) {
        console.error("Admin room deletion failed:", error);
        res.status(500).json({ success: false, message: "Could not delete room and its files" });
    }
});

// SOCKET.IO CONNECTION
io.on("connection", (socket) => {
    console.log("User connected:", socket.id);

    socket.on("join-room", async (request, callback) => {
        // Older clients pass the key as a string. Returning clients also pass
        // the room's creation timestamp so a recycled key cannot restore a different room.
        const roomKey = typeof request === "string" ? request : request?.roomKey;
        const savedCreatedAt = typeof request === "object" ? request?.createdAt : null;
        try {
            if (!isValidRoomKey(roomKey)) {
                return callback?.({
                    success: false,
                    code: "INVALID_ROOM",
                    message: "Invalid room key"
                });
            }

            const result = await pool.query(
                "SELECT content, created_at FROM rooms WHERE room_key = $1",
                [roomKey]
            );

            if (result.rows.length === 0) {
                return callback?.({
                    success: false,
                    code: "ROOM_NOT_FOUND",
                    message: "Room not found"
                });
            }

            const createdAt = new Date(result.rows[0].created_at).toISOString();
            if (savedCreatedAt && savedCreatedAt !== createdAt) {
                return callback?.({
                    success: false,
                    code: "ROOM_REPLACED",
                    message: "The saved room no longer exists"
                });
            }
            // A connection should receive updates from only its active room.
            for (const previousRoom of socket.rooms) {
                if (previousRoom !== roomKey && isValidRoomKey(previousRoom)) {
                    await socket.leave(previousRoom);
                }
            }
            await socket.join(roomKey);
            await pool.query("UPDATE rooms SET last_activity_at = NOW() WHERE room_key = $1", [roomKey]);

            callback?.({
                success: true,
                content: result.rows[0].content,
                createdAt
            });

        } catch (error) {
            console.error("Join room failed:", error);

            callback?.({
                success: false,
                message: "Could not join room"
            });
        }
    });

    socket.on("edit-text", async (payload, callback) => {
        try {
            const { roomKey, content } = payload || {};

            if (
                !isValidRoomKey(roomKey) ||
                typeof content !== "string" ||
                content.length > 100000 ||
                !socket.rooms.has(roomKey)
            ) {
                return callback?.({
                    success: false,
                    message: "Invalid room or content"
                });
            }

            const result = await pool.query(
                `UPDATE rooms
                 SET content = $1, updated_at = NOW(), last_activity_at = NOW()
                 WHERE room_key = $2
                 RETURNING room_key`,
                [content, roomKey]
            );

            if (result.rows.length === 0) {
                return callback?.({
                    success: false,
                    message: "Room no longer exists"
                });
            }

            socket.to(roomKey).emit("text-updated", content);

            callback?.({ success: true });

        } catch (error) {
            console.error("Text synchronization failed:", error);

            callback?.({
                success: false,
                message: "Could not synchronize text"
            });
        }
    });

    socket.on("disconnect", async () => {
        console.log("User disconnected:", socket.id);
        for (const roomKey of socket.rooms) {
            if (!isValidRoomKey(roomKey)) continue;
            try {
                await pool.query("UPDATE rooms SET last_activity_at = NOW() WHERE room_key = $1", [roomKey]);
            } catch (error) {
                console.error("Could not update room activity on disconnect:", error);
            }
        }
    });
});

// START SERVER
httpServer.listen(PORT, () => {
    console.log(`LiveText server running on port ${PORT}`);
});

// HANDLE SHUTDOWN
process.on("SIGTERM", async () => {
    await pool.end();
    httpServer.close();
});
