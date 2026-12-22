import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import eventRoutes from "./routes/eventRoutes.js";
import certificateRoutes from "./routes/certificateRoutes.js";
import errorMiddleware from "./middleware/errorMiddleware.js";
import templateRoutes from "./routes/templateRoutes.js";
import connectDB from "./config/db.js";
import dns from "dns"
import automationRoutes from "./routes/automationRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import marketingRoutes from "./routes/marketingRoutes.js";
import checkInRoutes from "./routes/checkInRoutes.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dns.setServers(["8.8.8.8", "8.8.4.4"]);
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const app = express();

const PORT = process.env.PORT || 5000;

connectDB();

const allowedOrigins = (process.env.FRONTEND_URL || "http://localhost:5173")
    .split(",")
    .map((s) => s.trim());

app.use(
    cors({
        origin: (origin, callback) => {
            if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes("*")) {
                return callback(null, true);
            }
            return callback(null, true);
        },
        credentials: true,
    })
);
app.use(express.json({ limit: "2mb" }));

// Health check endpoints for uptime monitors / cron-jobs
app.get(["/", "/health", "/api/health"], (req, res) => {
    res.status(200).json({
        status: "ok",
        service: "ACE Events Backend",
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
    });
});

app.use("/api/auth", authRoutes);
app.use("/auth", authRoutes);
app.use("/api/certificates", certificateRoutes);
app.use("/api/checkin", checkInRoutes);
app.use("/checkin", checkInRoutes);
app.use("/api/events", eventRoutes);
app.use("/events", eventRoutes);
app.use("/api/templates", templateRoutes);
app.use("/api/automation", automationRoutes);
app.use("/api/marketing", marketingRoutes);

app.use(errorMiddleware);



app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});