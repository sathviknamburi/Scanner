import { useState, useEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import { Html5Qrcode } from "html5-qrcode";
import { toast } from "react-hot-toast";
import { FaQrcode, FaCamera, FaKeyboard, FaCheckCircle, FaExclamationTriangle, FaRedo, FaTimesCircle } from "react-icons/fa";
import Navbar from "../../components/layout/Navbar/Navbar";
import Button from "../../components/ui/Button/Button";
import Input from "../../components/ui/Input/Input";
import Loader from "../../components/ui/Loader/Loader";
import { scanCheckIn, manualCheckIn } from "../../services/checkInApi";
import { getEvents } from "../../services/eventApi";
import "./Scanner.css";


// Web Audio API Sound Synthesizer (Zero network or audio file dependencies)
const playScanSound = (type = "success") => {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();

        if (type === "success") {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);

            osc.type = "sine";
            osc.frequency.setValueAtTime(880, ctx.currentTime);
            osc.frequency.setValueAtTime(1320, ctx.currentTime + 0.08);

            gain.gain.setValueAtTime(0.3, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.2);

            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.2);

            if (navigator.vibrate) navigator.vibrate(120);
        } else if (type === "warning") {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);

            osc.type = "triangle";
            osc.frequency.setValueAtTime(440, ctx.currentTime);
            osc.frequency.setValueAtTime(330, ctx.currentTime + 0.1);

            gain.gain.setValueAtTime(0.3, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.25);

            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.25);

            if (navigator.vibrate) navigator.vibrate([100, 60, 100]);
        } else {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);

            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(260, ctx.currentTime);
            osc.frequency.setValueAtTime(180, ctx.currentTime + 0.12);

            gain.gain.setValueAtTime(0.25, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);

            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.3);

            if (navigator.vibrate) navigator.vibrate([150]);
        }
    } catch (e) {}
};

const ERROR_MESSAGES = {
    SESSION_NOT_STARTED: "Check-in for this session has not started yet.",
    SESSION_ENDED: "Check-in for this session has ended.",
    EVENT_NOT_STARTED: "Event has not started yet.",
    INVALID_QR: "This QR code is invalid or not recognized.",
    NOT_REGISTERED: "This participant is NOT registered for the selected event.",
    INVALID_REGISTRATION: "Registration record found, but participant details are incomplete.",
    LOOKUP_FAILED: "Failed to verify registration in the database.",
    CHECKIN_DISABLED: "Check-In is not enabled for this event.",
    NO_ACTIVE_SESSION: "There is currently no active check-in session.",
    SESSION_NOT_FOUND: "Session was not found for this event.",
    PARTICIPANT_NOT_FOUND: "Participant was not found for this event.",
    EVENT_NOT_FOUND: "Event was not found. Please select a valid event.",
    ALREADY_CHECKED_IN: "Participant is already checked in for this session.",
    INVALID_EVENT_ID: "Invalid Event ID provided.",
};

const getScanSourceLabel = (scanSource) => {
    if (scanSource === "acm_card") return "ACM ID Card QR";
    if (scanSource === "email_qr") return "Email QR Pass";
    if (scanSource === "manual") return "Manual Entry";
    return "Direct QR";
};

function Scanner() {
    const { qrToken: routeQrToken } = useParams();

    const [mode, setMode] = useState("camera"); // 'camera' | 'manual'
    const [scanning, setScanning] = useState(false);
    const [startingScanner, setStartingScanner] = useState(false);
    const [processing, setProcessing] = useState(false);
    const [cameraError, setCameraError] = useState("");
    const [scanResult, setScanResult] = useState(null);
    const [lastScanType, setLastScanType] = useState(null); // 'success' | 'warning' | 'error'

    // Manual check-in states
    const [manualForm, setManualForm] = useState({
        eventId: localStorage.getItem("last_event_id") || "",
        memberType: "ace", // 'ace' (ACM Member) | 'non-ace' (Non-ACM)
        participantId: "",
        sessionId: "",
    });

    // Optional event selection for admins
    const [eventsList, setEventsList] = useState([]);
    const [eventsLoaded, setEventsLoaded] = useState(false);
    const [selectedEventObj, setSelectedEventObj] = useState(null);

    const html5QrCodeRef = useRef(null);
    const autoResumeTimerRef = useRef(null);
    const selectedEventIdRef = useRef(localStorage.getItem("last_event_id") || "");
    const modeRef = useRef("camera");
    const processingRef = useRef(false);
    const scanningRef = useRef(false);
    const handledRouteTokenRef = useRef(null);
    const scannerRegionId = "qr-reader-region";

    useEffect(() => {
        modeRef.current = mode;
    }, [mode]);

    useEffect(() => {
        scanningRef.current = scanning;
    }, [scanning]);

    let currentUser = null;
    try {
        currentUser = JSON.parse(localStorage.getItem("user") || "null");
    } catch {
        currentUser = null;
    }

    // Load available events to facilitate manual check-in
    useEffect(() => {
        getEvents(1, 100, "all")
            .then((data) => {
                const list = data?.events || [];
                setEventsList(list);

                if (list.length > 0) {
                    const savedId = localStorage.getItem("last_event_id");
                    const matched = list.find((ev) => ev._id === savedId);
                    const evolvex = list.find((ev) =>
                        String(ev.eventName || "").toLowerCase().includes("evolvex")
                    );
                    const active = matched || evolvex || list[0];
                    setSelectedEventObj(active);
                    selectedEventIdRef.current = active._id;

                    const activeSessions = active.checkIn?.sessions || [];
                    const defaultSessionId = activeSessions[0]?.sessionId || "";

                    setManualForm((prev) => ({
                        ...prev,
                        eventId: active._id,
                        sessionId: defaultSessionId,
                    }));
                    localStorage.setItem("last_event_id", active._id);
                } else {
                    setSelectedEventObj(null);
                    selectedEventIdRef.current = "";
                }
            })
            .catch((err) => {
                console.error("Failed to load events for scanner:", err);
            })
            .finally(() => {
                setEventsLoaded(true);
            });
    }, []);

    const handleEventChange = (newEventId) => {
        const found = eventsList.find((ev) => ev._id === newEventId);
        setSelectedEventObj(found || null);
        selectedEventIdRef.current = newEventId || "";
        const defaultSessionId = found?.checkIn?.sessions?.[0]?.sessionId || "";

        setManualForm((prev) => ({
            ...prev,
            eventId: newEventId,
            sessionId: defaultSessionId,
        }));

        if (newEventId) {
            localStorage.setItem("last_event_id", newEventId);
        }
    };

    // Handle token from URL if loaded as /checkin/scan/:qrToken (wait for events to load so activeEventId is accurate)
    useEffect(() => {
        if (!routeQrToken || !eventsLoaded) return;
        if (handledRouteTokenRef.current === routeQrToken) return;
        handledRouteTokenRef.current = routeQrToken;
        handleScanToken(routeQrToken);
    }, [routeQrToken, eventsLoaded]);

    const extractToken = (rawText) => {
        if (!rawText) return "";
        const clean = rawText.trim();
        // Check if QR text contains Xcelerate verification URL
        if (clean.includes("/verify/")) {
            const parts = clean.split("/verify/");
            return parts[1]?.split("?")[0]?.split("/")[0]?.trim() || clean;
        }
        // Check if QR text contains URL like .../checkin/scan/<token>
        if (clean.includes("/checkin/scan/")) {
            const parts = clean.split("/checkin/scan/");
            return parts[1]?.split("?")[0]?.split("/")[0]?.trim() || clean;
        }
        return clean;
    };

    const handleScanToken = async (rawToken) => {
        if (processingRef.current) return;
        const rawScan = String(rawToken || "").trim();
        const token = extractToken(rawScan);
        if (!token) return;

        const activeEventId = selectedEventIdRef.current || manualForm.eventId || null;

        try {
            processingRef.current = true;
            setProcessing(true);
            setScanResult(null);

            const res = await scanCheckIn(token, activeEventId, rawScan);

            if (res.success) {
                setScanResult({
                    type: "success",
                    title: "Check-In Successful",
                    message: res.message || "Participant checked in successfully.",
                    participant: res.participant,
                    session: res.session,
                    attendance: res.attendance,
                    verification: res.verification,
                });
                setLastScanType("success");
                playScanSound("success");
                toast.success("Check-In Successful!");
            }
        } catch (err) {
            const data = err.response?.data;
            const code = data?.code || "INVALID_QR";
            const userMsg = data?.message || ERROR_MESSAGES[code] || "Failed to process scan.";

            if (code === "ALREADY_CHECKED_IN") {
                setScanResult({
                    type: "warning",
                    title: "Already Checked In",
                    message: userMsg,
                    participant: data?.participant,
                    session: data?.session,
                    attendance: data?.attendance,
                    verification: data?.verification,
                });
                setLastScanType("warning");
                playScanSound("warning");
                toast.error(userMsg);
            } else {
                setScanResult({
                    type: "error",
                    title: code === "NOT_REGISTERED" ? "Not Registered" : "Check-In Failed",
                    message: userMsg,
                    participant: data?.participant,
                    verification: data?.verification,
                });
                setLastScanType("error");
                playScanSound("error");
                toast.error(userMsg);
            }
        } finally {
            processingRef.current = false;
            setProcessing(false);
            if (autoResumeTimerRef.current) {
                clearTimeout(autoResumeTimerRef.current);
                autoResumeTimerRef.current = null;
            }
            // Only auto-resume when actively scanning in camera mode
            if (modeRef.current === "camera" && scanningRef.current) {
                autoResumeTimerRef.current = setTimeout(() => {
                    if (modeRef.current === "camera" && scanningRef.current) {
                        resumeScanner();
                    }
                }, 2500);
            }
        }
    };

    // Camera Lifecycle
    const startScanner = async () => {
        if (startingScanner || scanning) return;
        setCameraError("");
        setScanResult(null);

        try {
            setStartingScanner(true);
            const element = document.getElementById(scannerRegionId);
            if (!element) {
                throw new Error(`HTML Element with id=${scannerRegionId} not found`);
            }

            if (!html5QrCodeRef.current) {
                html5QrCodeRef.current = new Html5Qrcode(scannerRegionId);
            }

            if (html5QrCodeRef.current.isScanning) {
                console.log("Scanner is already scanning.");
                setScanning(true);
                return;
            }

            const config = {
                fps: 10,
                qrbox: { width: 260, height: 260 },
                videoConstraints: {
                    facingMode: "environment",
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                },
            };

            await html5QrCodeRef.current.start(
                { facingMode: "environment" },
                config,
                (decodedText) => {
                    // Stop scanning temporarily after detect to prevent spamming
                    pauseScanner();
                    handleScanToken(decodedText);
                },
                () => {
                    // Scanning in progress...
                }
            );

            setScanning(true);
        } catch (err) {
            console.error("Camera start error:", err);
            let message = "Camera access is unavailable. Use Manual Check-In instead.";

            if (err?.name === "NotAllowedError" || String(err).includes("Permission")) {
                message = "Camera permission was denied. Please grant permission or use Manual Check-In.";
            } else if (err?.name === "NotFoundError" || String(err).includes("NotFound")) {
                message = "No camera found on this device. Use Manual Check-In.";
            } else if (window.isSecureContext === false && window.location.hostname !== "localhost") {
                message = "Camera requires HTTPS in production. Use Manual Check-In.";
            }

            setCameraError(message);
            setScanning(false);
            toast.error(message);
        } finally {
            setStartingScanner(false);
        }
    };

    const stopScanner = async () => {
        if (autoResumeTimerRef.current) {
            clearTimeout(autoResumeTimerRef.current);
            autoResumeTimerRef.current = null;
        }
        if (html5QrCodeRef.current) {
            try {
                if (html5QrCodeRef.current.isScanning) {
                    await html5QrCodeRef.current.stop();
                }
            } catch (err) {
                console.error("Camera stop error:", err);
            } finally {
                scanningRef.current = false;
                setScanning(false);
            }
        } else {
            scanningRef.current = false;
            setScanning(false);
        }
    };

    const pauseScanner = async () => {
        if (html5QrCodeRef.current) {
            try {
                if (html5QrCodeRef.current.isScanning) {
                    await html5QrCodeRef.current.pause(false);
                }
            } catch (e) {
                // Ignore pause error
            }
        }
    };

    const resumeScanner = async () => {
        if (autoResumeTimerRef.current) {
            clearTimeout(autoResumeTimerRef.current);
            autoResumeTimerRef.current = null;
        }
        if (modeRef.current !== "camera" || processingRef.current || startingScanner) return;
        setScanResult(null);
        if (html5QrCodeRef.current && scanningRef.current) {
            try {
                html5QrCodeRef.current.resume();
            } catch (e) {
                startScanner();
            }
        } else {
            startScanner();
        }
    };

    useEffect(() => {
        return () => {
            if (autoResumeTimerRef.current) {
                clearTimeout(autoResumeTimerRef.current);
            }
            if (html5QrCodeRef.current) {
                try {
                    if (html5QrCodeRef.current.isScanning) {
                        html5QrCodeRef.current.stop().catch(() => {});
                    }
                } catch (e) {}
            }
        };
    }, []);

    // Manual Submit
    const handleManualSubmit = async (e) => {
        e.preventDefault();
        if (processingRef.current) return;

        const trimmedEventId = manualForm.eventId.trim();
        const trimmedParticipantId = manualForm.participantId.trim();
        const trimmedSessionId = manualForm.sessionId.trim();

        if (!trimmedEventId) {
            toast.error("Event is required. Please select or enter an Event.");
            return;
        }

        if (!trimmedParticipantId) {
            toast.error(
                manualForm.memberType === "ace"
                    ? "ACM ID is required."
                    : "Regd ID is required."
            );
            return;
        }

        if (!trimmedSessionId) {
            toast.error("Session is required. Please select or enter a Session ID.");
            return;
        }

        try {
            processingRef.current = true;
            setProcessing(true);
            setScanResult(null);

            localStorage.setItem("last_event_id", trimmedEventId);

            const res = await manualCheckIn({
                eventId: trimmedEventId,
                participantId: trimmedParticipantId,
                sessionId: trimmedSessionId,
                memberType: manualForm.memberType,
            });

            if (res.success) {
                setScanResult({
                    type: "success",
                    title: "Manual Check-In Successful",
                    message: res.message || "Participant manually checked in successfully.",
                    participant: res.participant,
                    session: res.session,
                    attendance: res.attendance,
                    verification: res.verification,
                });
                setLastScanType("success");
                setManualForm((prev) => ({
                    ...prev,
                    participantId: "",
                }));
                playScanSound("success");
                toast.success(res.message || "Check-In Successful!");
            }
        } catch (err) {
            const data = err.response?.data;
            const code = data?.code || "ERROR";
            const userMsg = data?.message || (code && ERROR_MESSAGES[code]) || "Failed to process manual check-in.";

            if (code === "ALREADY_CHECKED_IN") {
                setScanResult({
                    type: "warning",
                    title: "Already Checked In",
                    message: userMsg,
                    participant: data?.participant,
                    session: data?.session,
                    attendance: data?.attendance,
                    verification: data?.verification,
                });
                setLastScanType("warning");
                toast.error(userMsg);
            } else {
                setScanResult({
                    type: "error",
                    title: "Manual Check-In Failed",
                    message: userMsg,
                    participant: data?.participant,
                    verification: data?.verification,
                });
                setLastScanType("error");
                toast.error(userMsg);
            }
        } finally {
            processingRef.current = false;
            setProcessing(false);
        }
    };

    return (
        <>
            <Navbar />

            <div className="scanner-container">
                {/* Header Card */}
                <div className="scanner-header-card">
                    <div className="scanner-title-group">
                        <div className="scanner-icon-circle">
                            <FaQrcode />
                        </div>
                        <div>
                            <h1>ACM Attendance Scanner</h1>
                            <p>Scan participant QR codes or perform manual check-in for active sessions.</p>
                        </div>
                    </div>

                    <div className="mode-toggle">
                        <button
                            className={mode === "camera" ? "mode-btn active" : "mode-btn"}
                            onClick={() => {
                                modeRef.current = "camera";
                                setMode("camera");
                                setScanResult(null);
                            }}
                        >
                            <FaCamera /> Scan QR
                        </button>
                        <button
                            className={mode === "manual" ? "mode-btn active" : "mode-btn"}
                            onClick={() => {
                                modeRef.current = "manual";
                                stopScanner();
                                setMode("manual");
                                setScanResult(null);
                            }}
                        >
                            <FaKeyboard /> Manual Entry
                        </button>
                    </div>
                </div>

                {/* Main Content Area */}
                <div className="scanner-content-grid">
                    {/* Left/Scanner Box */}
                    <div className="scanner-panel">
                        {eventsList.length > 0 && (
                            <div className="scanner-event-bar">
                                <label htmlFor="scanner-event-select">Active Event</label>
                                <select
                                    id="scanner-event-select"
                                    value={manualForm.eventId}
                                    onChange={(e) => handleEventChange(e.target.value)}
                                >
                                    {eventsList.map((ev) => (
                                        <option key={ev._id} value={ev._id}>
                                            {ev.eventName} ({new Date(ev.eventDate).toLocaleDateString()})
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="camera-section" style={{ display: mode === "camera" ? "block" : "none" }}>
                            <div className="camera-viewport-wrap">
                                <div id={scannerRegionId} className="qr-viewport"></div>

                                {!scanning && !processing && (
                                    <div className="camera-overlay-placeholder">
                                        <FaCamera className="placeholder-icon" />
                                        <p>Camera is currently idle</p>
                                        <Button onClick={startScanner} disabled={startingScanner}>
                                            {startingScanner ? "Starting Camera..." : "Start Camera"}
                                        </Button>
                                    </div>
                                )}

                                {processing && (
                                    <div className="camera-overlay-processing">
                                        <Loader />
                                        <p>Processing check-in...</p>
                                    </div>
                                )}
                            </div>

                            {scanResult && mode === "camera" && (
                                <div className={`camera-quick-badge ${scanResult.type}`} style={{
                                    marginTop: "12px",
                                    padding: "12px 16px",
                                    borderRadius: "8px",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    fontWeight: "600",
                                    fontSize: "0.95rem",
                                    background: scanResult.type === "success" ? "#dcfce7" : scanResult.type === "warning" ? "#fef3c7" : "#fee2e2",
                                    color: scanResult.type === "success" ? "#166534" : scanResult.type === "warning" ? "#92400e" : "#991b1b",
                                    border: `1px solid ${scanResult.type === "success" ? "#bbf7d0" : scanResult.type === "warning" ? "#fde68a" : "#fecaca"}`
                                }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                        {scanResult.type === "success" ? <FaCheckCircle /> : scanResult.type === "warning" ? <FaExclamationTriangle /> : <FaTimesCircle />}
                                        <span>
                                            {scanResult.participant?.name ? `${scanResult.participant.name} (${scanResult.participant.participantId || "ID"}): ${scanResult.message}` : scanResult.message || scanResult.title}
                                        </span>
                                    </div>
                                    <Button variant="outline" size="sm" onClick={resumeScanner} style={{ padding: "4px 8px", fontSize: "0.8rem", marginLeft: "8px" }}>
                                        <FaRedo /> Next
                                    </Button>
                                </div>
                            )}

                            {cameraError && (
                                <div className="camera-error-banner">
                                    <FaExclamationTriangle />
                                    <span>{cameraError}</span>
                                </div>
                            )}

                            <div className="camera-controls">
                                {scanning ? (
                                    <Button variant="secondary" onClick={stopScanner}>
                                        Stop Camera
                                    </Button>
                                ) : (
                                    <Button onClick={startScanner} disabled={startingScanner}>
                                        {startingScanner ? "Starting Camera..." : "Start Camera"}
                                    </Button>
                                )}

                                <Button
                                    variant="secondary"
                                    onClick={() => {
                                        modeRef.current = "manual";
                                        stopScanner();
                                        setMode("manual");
                                    }}
                                >
                                    Use Manual Entry
                                </Button>
                            </div>
                        </div>

                        <div className="manual-section" style={{ display: mode === "manual" ? "block" : "none" }}>
                            <form className="manual-form" onSubmit={handleManualSubmit}>
                                <h2>Manual Check-In</h2>
                                <p className="helper-text">
                                    Select whether the participant is an ACM member or Non-ACM, then enter their ID.
                                </p>

                                {eventsList.length > 0 ? (
                                    <div className="input-group">
                                        <label>Select Event</label>
                                        <select
                                            value={manualForm.eventId}
                                            onChange={(e) => handleEventChange(e.target.value)}
                                        >
                                            {eventsList.map((ev) => (
                                                <option key={ev._id} value={ev._id}>
                                                    {ev.eventName} ({new Date(ev.eventDate).toLocaleDateString()})
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                ) : (
                                    <Input
                                        label="Event ID"
                                        placeholder="Paste Event ID (MongoDB ObjectId)"
                                        value={manualForm.eventId}
                                        onChange={(e) =>
                                            setManualForm((prev) => ({
                                                ...prev,
                                                eventId: e.target.value,
                                            }))
                                        }
                                        required
                                    />
                                )}

                                <div className="input-group">
                                    <label>Participant Type</label>
                                    <div className="member-type-toggle" role="radiogroup" aria-label="Participant Type">
                                        <button
                                            type="button"
                                            className={manualForm.memberType === "ace" ? "member-type-btn active" : "member-type-btn"}
                                            onClick={() => {
                                                setManualForm((prev) => ({
                                                    ...prev,
                                                    memberType: "ace",
                                                    participantId: "",
                                                }));
                                                setScanResult(null);
                                            }}
                                        >
                                            ACM Member
                                        </button>
                                        <button
                                            type="button"
                                            className={manualForm.memberType === "non-ace" ? "member-type-btn active" : "member-type-btn"}
                                            onClick={() => {
                                                setManualForm((prev) => ({
                                                    ...prev,
                                                    memberType: "non-ace",
                                                    participantId: "",
                                                }));
                                                setScanResult(null);
                                            }}
                                        >
                                            Non-ACM
                                        </button>
                                    </div>
                                </div>

                                <Input
                                    label={manualForm.memberType === "ace" ? "ACM ID" : "Regd ID"}
                                    placeholder={
                                        manualForm.memberType === "ace"
                                            ? "Enter ACM ID (e.g. 25ACMB001 or 25ACEB001)"
                                            : "Enter Regd ID (e.g. 24B91A0501)"
                                    }
                                    value={manualForm.participantId}
                                    onChange={(e) =>
                                        setManualForm({
                                            ...manualForm,
                                            participantId: e.target.value,
                                        })
                                    }
                                    required
                                />

                                {selectedEventObj?.checkIn?.sessions?.length > 0 ? (
                                    <div className="input-group">
                                        <label>Select Session</label>
                                        <select
                                            value={manualForm.sessionId}
                                            onChange={(e) =>
                                                setManualForm({
                                                    ...manualForm,
                                                    sessionId: e.target.value,
                                                })
                                            }
                                        >
                                            {selectedEventObj.checkIn.sessions.map((s) => (
                                                <option key={s.sessionId} value={s.sessionId}>
                                                    {s.name} ({s.date} {s.startTime}-{s.endTime})
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                ) : (
                                    <Input
                                        label="Session ID"
                                        placeholder="Enter Session ID (e.g. session-1)"
                                        value={manualForm.sessionId}
                                        onChange={(e) =>
                                            setManualForm({
                                                ...manualForm,
                                                sessionId: e.target.value,
                                            })
                                        }
                                        required
                                    />
                                )}

                                <Button type="submit" disabled={processing}>
                                    {processing ? "Checking In..." : "Submit Manual Check-In"}
                                </Button>
                            </form>
                        </div>
                    </div>

                    {/* Right/Result Box */}
                    <div className="result-panel">
                        <h2>Attendance Status</h2>

                        {scanResult ? (
                            <div className={`scan-result-card ${scanResult.type}`}>
                                <div className="result-header">
                                    {scanResult.type === "success" && <FaCheckCircle className="status-icon success" />}
                                    {scanResult.type === "warning" && <FaExclamationTriangle className="status-icon warning" />}
                                    {scanResult.type === "error" && <FaTimesCircle className="status-icon error" />}

                                    <div>
                                        <h3>{scanResult.title}</h3>
                                        <p className="result-msg">{scanResult.message}</p>
                                    </div>
                                </div>

                                {scanResult.verification && (
                                    <div className="verification-badges">
                                        <span
                                            className={`v-badge ${
                                                scanResult.verification.isRegistered
                                                    ? "registered"
                                                    : "not-registered"
                                            }`}
                                        >
                                            {scanResult.verification.isRegistered
                                                ? "Registered ✓"
                                                : "Not Registered ✗"}
                                        </span>

                                        {scanResult.verification.isMember !== null && (
                                            <span
                                                className={`v-badge ${
                                                    scanResult.verification.isMember
                                                        ? "member"
                                                        : "non-member"
                                                }`}
                                            >
                                                {scanResult.verification.isMember
                                                    ? "ACM Member"
                                                    : "Non-ACM"}
                                            </span>
                                        )}

                                        <span className="v-badge source">
                                            {getScanSourceLabel(scanResult.verification.scanSource)}
                                        </span>
                                    </div>
                                )}

                                {scanResult.participant && (
                                    <div className="participant-info-block">
                                        <div className="info-item">
                                            <span>Participant Name</span>
                                            <strong>{scanResult.participant.name}</strong>
                                        </div>

                                        <div className="info-item">
                                            <span>Member Type</span>
                                            <span className={`member-tag ${scanResult.participant.memberType}`}>
                                                {scanResult.participant.memberType === "ace" ? "ACM Member" : "Non-Member"}
                                            </span>
                                        </div>

                                        <div className="info-item">
                                            <span>Reg No / ID</span>
                                            <strong>{scanResult.participant.participantId || scanResult.participant.registrationNumber || "N/A"}</strong>
                                        </div>

                                        <div className="info-item">
                                            <span>Email</span>
                                            <strong>{scanResult.participant.email}</strong>
                                        </div>
                                    </div>
                                )}

                                {scanResult.session && (
                                    <div className="session-info-block">
                                        <h4>Session Details</h4>
                                        <div className="info-item">
                                            <span>Session Name</span>
                                            <strong>{scanResult.session.name}</strong>
                                        </div>
                                        <div className="info-item">
                                            <span>Date & Time</span>
                                            <strong>
                                                {scanResult.session.date}{" "}
                                                {scanResult.session.startTime
                                                    ? `(${scanResult.session.startTime} - ${scanResult.session.endTime})`
                                                    : ""}
                                            </strong>
                                        </div>
                                    </div>
                                )}

                                {scanResult.attendance && (
                                    <div className="attendance-summary-block">
                                        <h4>Attendance Progress</h4>
                                        <div className="progress-grid">
                                            <div className="progress-box">
                                                <span>Attended</span>
                                                <strong>
                                                    {scanResult.attendance.attendedSessions} / {scanResult.attendance.totalSessions}
                                                </strong>
                                            </div>
                                            <div className="progress-box">
                                                <span>Percentage</span>
                                                <strong>{scanResult.attendance.percentage}%</strong>
                                            </div>
                                            <div className="progress-box">
                                                <span>Eligibility</span>
                                                <strong className={scanResult.attendance.eligible ? "eligible" : "not-eligible"}>
                                                    {scanResult.attendance.eligible ? "Eligible" : "Not Eligible"}
                                                </strong>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                <div className="result-actions">
                                    <Button onClick={resumeScanner} disabled={processing || startingScanner}>
                                        <FaRedo /> Scan Next
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <div className="empty-result-state">
                                <FaQrcode className="empty-icon" />
                                <p>Ready to scan QR codes or submit manual attendance records.</p>
                                <span className="helper-hint">Position the QR code within the camera frame.</span>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </>
    );
}

export default Scanner;
