import crypto from "crypto";
import QRCode from "qrcode";
import mongoose from "mongoose";
import CheckIn from "../models/CheckIn.js";
import Event from "../models/Event.js";
import {
    cleanMemberId,
    findRegistrationInMongo,
    hasMongoRegistrationSource,
    parseScannedQr,
    resolveIsMember,
} from "./registrationLookupService.js";


// ============================================================
// QR TOKEN
// ============================================================

const generateQrToken = () => {
    return crypto.randomBytes(32).toString("hex");
};


// ============================================================
// PARTICIPANT IDENTITY
// ============================================================

/*
 * Determine the universal participant identity.
 *
 * ACE member:
 *     participantId = ACE ID
 *     aceId = ACE ID
 *     memberType = "ace"
 *
 * Non-ACE participant:
 *     participantId = email
 *     aceId = null
 *     memberType = "non-ace"
 */
const getParticipantIdentity = (participant = {}) => {
    const email = String(participant.email || "")
        .trim()
        .toLowerCase();

    if (!email) {
        throw new Error("Participant email is required.");
    }

    // Must match recipientService.normalizePeople()'s normalization
    // exactly (uppercase, ignoring placeholders like "N/A" / "NONE").
    const aceId = cleanMemberId(participant.aceId || participant.acmId || "");
    const isMember = resolveIsMember({
        ...participant,
        acmId: aceId,
    });

    if (isMember) {
        return {
            participantId: aceId || email,
            aceId: aceId || null,
            memberType: "ace",
            isMember: true,
        };
    }

    return {
        participantId: email,
        aceId: null,
        memberType: "non-ace",
        isMember: false,
    };
};

const escapeRegex = (value = "") =>
    String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const buildVerificationPayload = ({
    isRegistered,
    isMember,
    scanSource = "direct",
    verifyId = null,
    source = "checkIn",
}) => ({
    isRegistered: Boolean(isRegistered),
    isMember: typeof isMember === "boolean" ? isMember : null,
    memberLabel:
        typeof isMember === "boolean"
            ? isMember
                ? "ACM Member"
                : "Non-ACM"
            : "Unknown",
    scanSource,
    verifyId: verifyId || null,
    source,
});


// ============================================================
// TIME HELPERS
// ============================================================

/*
 * Convert HH:MM into minutes from midnight.
 *
 * "09:30" -> 570
 * "13:30" -> 810
 */
const timeToMinutes = (time = "") => {
    const [hours, minutes] = String(time)
        .split(":")
        .map(Number);

    if (
        Number.isNaN(hours) ||
        Number.isNaN(minutes) ||
        hours < 0 ||
        hours > 23 ||
        minutes < 0 ||
        minutes > 59
    ) {
        return null;
    }

    return hours * 60 + minutes;
};


// ============================================================
// IST DATE / TIME
// ============================================================

/*
 * Get today's date in YYYY-MM-DD format.
 *
 * Application currently assumes IST.
 */
const getCurrentDateIST = () => {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
    }).format(new Date());
};


/*
 * Get current time in IST as minutes from midnight.
 *
 * Example:
 * 10:30 AM -> 630
 */
const getCurrentTimeMinutesIST = () => {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(new Date());

    const hour = Number(
        parts.find((part) => part.type === "hour")?.value
    );

    const minute = Number(
        parts.find((part) => part.type === "minute")?.value
    );

    return hour * 60 + minute;
};


// ============================================================
// CURRENT SESSION
// ============================================================

/*
 * Find the session that is currently active.
 */
/*
 * Find the session that is currently active.
 * Strict time window: Opens 30 minutes before startTime and closes 30 minutes after endTime.
 */
export const getCurrentSession = (event) => {
    const sessions = event?.checkIn?.sessions || [];

    if (!sessions.length) {
        return null;
    }

    const currentDate = getCurrentDateIST();
    const currentMinutes = getCurrentTimeMinutesIST();

    // Check for session active in current time window (+30 min early grace, +30 min late grace)
    const activeSession = sessions.find((session) => {
        if (session.date !== currentDate) {
            return false;
        }

        const startMinutes = timeToMinutes(session.startTime);
        const endMinutes = timeToMinutes(session.endTime);

        if (startMinutes === null || endMinutes === null) {
            return false;
        }

        const graceStartMinutes = Math.max(0, startMinutes - 30);
        const graceEndMinutes = Math.min(1439, endMinutes + 30);

        return currentMinutes >= graceStartMinutes && currentMinutes <= graceEndMinutes;
    });

    return activeSession || null;
};

/*
 * Generate clear explanation when no session is active.
 */
export const getInactiveSessionReason = (event) => {
    const sessions = event?.checkIn?.sessions || [];
    if (!sessions.length) {
        return {
            code: "NO_SESSIONS_CONFIGURED",
            message: "No check-in sessions are configured for this event.",
        };
    }

    const currentDate = getCurrentDateIST();
    const currentMinutes = getCurrentTimeMinutesIST();

    const formatMinutesToTime = (min) => {
        const h = Math.floor(min / 60);
        const m = min % 60;
        const ampm = h >= 12 ? "PM" : "AM";
        const h12 = h % 12 || 12;
        return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${ampm}`;
    };

    // 1. Check if there's an upcoming session today
    const upcomingToday = sessions
        .filter((s) => s.date === currentDate)
        .sort((a, b) => (timeToMinutes(a.startTime) || 0) - (timeToMinutes(b.startTime) || 0))
        .find((s) => {
            const start = timeToMinutes(s.startTime);
            return start !== null && (start - 30) > currentMinutes;
        });

    if (upcomingToday) {
        const startMin = timeToMinutes(upcomingToday.startTime);
        const opensAt = formatMinutesToTime(Math.max(0, startMin - 30));
        return {
            code: "SESSION_NOT_STARTED",
            message: `Check-in for "${upcomingToday.name || upcomingToday.sessionId}" has not started yet. Opens at ${opensAt} IST (30 mins before ${upcomingToday.startTime}).`,
        };
    }

    // 2. Check if sessions today have ended
    const todaySessions = sessions.filter((s) => s.date === currentDate);
    if (todaySessions.length > 0) {
        const futureSession = sessions
            .filter((s) => s.date > currentDate)
            .sort((a, b) => a.date.localeCompare(b.date))[0];

        if (futureSession) {
            return {
                code: "SESSION_ENDED",
                message: `Today's check-in sessions have closed. Next session "${futureSession.name}" is on ${futureSession.date} at ${futureSession.startTime}.`,
            };
        }

        return {
            code: "SESSION_ENDED",
            message: "All check-in sessions for today have concluded.",
        };
    }

    // 3. Event is on future date
    const futureSession = sessions
        .filter((s) => s.date > currentDate)
        .sort((a, b) => a.date.localeCompare(b.date))[0];

    if (futureSession) {
        return {
            code: "EVENT_NOT_STARTED",
            message: `Event has not started yet. First session starts on ${futureSession.date} at ${futureSession.startTime}.`,
        };
    }

    return {
        code: "NO_ACTIVE_SESSION",
        message: "Check-in is currently closed. No active session available.",
    };
};


// ============================================================
// CREATE CHECK-IN FOR ONE PARTICIPANT
// ============================================================

/*
 * Create or retrieve a CheckIn record for one participant.
 *
 * One participant gets ONE QR token for the entire event.
 */
export const createCheckInForParticipant = async ({
    event,
    participant,
}) => {
    if (!event?._id) {
        throw new Error("Event is required.");
    }

    const {
        participantId,
        aceId,
        memberType,
    } = getParticipantIdentity(participant);


    const normalizedEmail = String(
        participant.email
    )
        .trim()
        .toLowerCase();


    /*
     * Participant identity is:
     *
     * ACE:
     *     eventId + ACE ID
     *
     * Non-ACE:
     *     eventId + email
     */
    let checkIn = await CheckIn.findOne({
        eventId: event._id,
        participantId,
    });


    /*
     * Return existing record (backfilling verifyId/member status if newly provided).
     */
    if (checkIn) {
        let dirty = false;
        if (participant.verifyId && !checkIn.verifyId) {
            checkIn.verifyId = String(participant.verifyId).trim();
            dirty = true;
        }
        if (participant.regNo && !checkIn.regNo) {
            checkIn.regNo = String(participant.regNo).trim().toUpperCase();
            dirty = true;
        }
        if (participant.isRegistered === false && checkIn.isRegistered !== false) {
            checkIn.isRegistered = false;
            dirty = true;
        }
        if (dirty) {
            await checkIn.save();
        }
        return checkIn;
    }


    /*
     * Create one QR token for the participant.
     */
    const qrToken = generateQrToken();


    /*
     * Snapshot the event sessions into
     * the participant's attendance record.
     */
    const sessions = (
        event.checkIn?.sessions || []
    ).map((session) => ({
        sessionId: session.sessionId,

        date: session.date,

        sessionName: session.name,

        checkedIn: false,

        checkedInAt: null,

        method: "qr",
    }));


    /*
     * Create CheckIn record.
     */
    checkIn = await CheckIn.create({
        eventId: event._id,

        participantId,

        aceId,

        regNo: participant.regNo ? String(participant.regNo).trim().toUpperCase() : null,

        verifyId: participant.verifyId ? String(participant.verifyId).trim() : null,

        isRegistered: participant.isRegistered !== false,

        registrationSource:
            participant.registrationSource ||
            event.checkIn?.participantSource ||
            null,

        memberType,

        name:
            participant.name ||
            normalizedEmail.split("@")[0],

        email: normalizedEmail,

        qrToken,

        sessions,

        totalSessions: sessions.length,

        attendedSessions: 0,

        attendancePercentage: 0,

        eligible: false,
    });


    return checkIn;
};


// ============================================================
// CREATE CHECK-IN RECORDS FOR ALL PARTICIPANTS
// ============================================================

export const createCheckInsForParticipants = async ({
    event,
    participants = [],
}) => {
    if (!event?._id) {
        throw new Error("Event is required.");
    }

    if (!event.checkIn?.enabled) {
        throw new Error(
            "Check-In is not enabled for this event."
        );
    }

    if (!participants.length) {
        throw new Error("No participants found.");
    }


    const results = {
        created: [],
        existing: [],
        failed: [],
    };


    for (const participant of participants) {
        try {

            const {
                participantId,
            } = getParticipantIdentity(
                participant
            );


            /*
             * Check using the universal participant ID.
             */
            const existing =
                await CheckIn.findOne({
                    eventId: event._id,
                    participantId,
                });


            if (existing) {
                results.existing.push(existing);
                continue;
            }


            const checkIn =
                await createCheckInForParticipant({
                    event,
                    participant,
                });


            results.created.push(checkIn);

        } catch (error) {

            results.failed.push({
                participantId:
                    participant?.participantId ||
                    participant?.aceId ||
                    participant?.email ||
                    "",

                aceId:
                    participant?.aceId || null,

                email:
                    participant?.email || "",

                error: error.message,
            });
        }
    }


    return results;
};


// ============================================================
// GENERATE PARTICIPANT QR
// ============================================================

/*
 * Generate the QR image.
 *
 * QR contains the frontend scanner URL.
 *
 * Scanning it does NOT directly mark attendance.
 */
export const generateParticipantQr = async ({
    eventId,
    qrToken,
}) => {
    if (!eventId) {
        throw new Error("Event ID is required.");
    }

    if (!qrToken) {
        throw new Error("QR token is required.");
    }

    if (!process.env.FRONTEND_URL) {
        throw new Error(
            "FRONTEND_URL is not configured."
        );
    }


    const checkInUrl =
        `${process.env.FRONTEND_URL}/checkin/scan/${qrToken}`;


    const qrBuffer = await QRCode.toBuffer(
        checkInUrl,
        {
            type: "png",

            errorCorrectionLevel: "H",

            width: 600,

            margin: 2,
        }
    );


    return {
        buffer: qrBuffer,
        url: checkInUrl,
    };
};


// ============================================================
// RECALCULATE ATTENDANCE
// ============================================================

export const recalculateAttendance = async (
    checkIn,
    event
) => {
    const totalSessions =
        event?.checkIn?.sessions?.length || checkIn.sessions.length || 1;


    const attendedSessions =
        checkIn.sessions.filter(
            (session) =>
                session.checkedIn === true
        ).length;


    const attendancePercentage =
        totalSessions > 0
            ? Math.round(
                (attendedSessions /
                    totalSessions) *
                100
            )
            : 0;


    const requiredAttendance =
        event.checkIn?.attendanceRequired ?? 75;


    checkIn.totalSessions =
        totalSessions;

    checkIn.attendedSessions =
        attendedSessions;

    checkIn.attendancePercentage =
        attendancePercentage;

    checkIn.eligible =
        attendancePercentage >=
        requiredAttendance;


    await checkIn.save();


    return checkIn;
};


// ============================================================
// QR CHECK-IN
// ============================================================

/*
 * Process a QR check-in.
 *
 * This is the MAIN attendance function.
 */
export const processCheckIn = async ({
    qrToken,
    eventId = null,
    rawScan = "",
}) => {
    const scanInput = rawScan || qrToken;
    if (!scanInput) {
        throw new Error("QR token is required.");
    }

    const scanInfo = parseScannedQr(scanInput);
    const cleanToken = scanInfo.token;
    const rawTrimmed = scanInfo.raw;

    if (!cleanToken) {
        return {
            success: false,
            code: "INVALID_QR",
            message: "Invalid or empty QR code.",
            verification: buildVerificationPayload({
                isRegistered: false,
                isMember: null,
                scanSource: scanInfo.scanSource,
            }),
        };
    }

    // Validate and resolve event scope when provided (strongly recommended for multi-event ACM ID cards)
    let scopedEvent = null;
    if (eventId) {
        if (!mongoose.Types.ObjectId.isValid(eventId)) {
            return {
                success: false,
                code: "INVALID_EVENT_ID",
                message: "Invalid Event ID provided.",
            };
        }
        scopedEvent = await Event.findById(eventId);
        if (!scopedEvent) {
            return {
                success: false,
                code: "EVENT_NOT_FOUND",
                message: "Selected event was not found.",
            };
        }
    }

    const tokenCI = new RegExp(`^${escapeRegex(cleanToken)}$`, "i");
    const upperToken = cleanToken.toUpperCase();
    const lowerToken = cleanToken.toLowerCase();

    const identityFilter = {
        $or: [
            { qrToken: cleanToken },
            { qrToken: rawTrimmed },
            { verifyId: tokenCI },
            { participantId: cleanToken },
            { participantId: upperToken },
            { participantId: lowerToken },
            { aceId: upperToken },
            { email: lowerToken },
        ],
    };

    const checkInQuery = scopedEvent
        ? { eventId: scopedEvent._id, ...identityFilter }
        : identityFilter;

    /*
     * 1. Find participant in CheckIn records for this event.
     */
    let checkIn = await CheckIn.findOne(checkInQuery);
    let dataSource = "checkIn";

    /*
     * 2. If not found in CheckIn and the selected event has a MongoDB
     *    registrations / members source configured, fetch live from MongoDB.
     */
    if (!checkIn && scopedEvent && hasMongoRegistrationSource(scopedEvent)) {
        let mongoResult = null;
        try {
            mongoResult = await findRegistrationInMongo({
                event: scopedEvent,
                token: cleanToken,
            });
        } catch (mongoErr) {
            console.error("MongoDB live registration lookup failed:", mongoErr);
            return {
                success: false,
                code: "LOOKUP_FAILED",
                message: `Failed to verify registration in MongoDB: ${mongoErr.message}`,
            };
        }

        if (mongoResult?.found && mongoResult.participant) {
            const p = mongoResult.participant;
            const isMember = Boolean(p.isMember);

            if (!mongoResult.isRegistered) {
                return {
                    success: false,
                    code: "NOT_REGISTERED",
                    message: `${p.name || p.email} is NOT registered for ${scopedEvent.eventName}.`,
                    participant: {
                        participantId: p.participantId || null,
                        aceId: p.aceId || null,
                        verifyId: p.verifyId || (scanInfo.scanSource === "acm_card" ? cleanToken : null),
                        memberType: isMember ? "ace" : "non-ace",
                        name: p.name || "",
                        email: p.email || "",
                    },
                    verification: buildVerificationPayload({
                        isRegistered: false,
                        isMember,
                        scanSource: scanInfo.scanSource,
                        verifyId: p.verifyId || (scanInfo.scanSource === "acm_card" ? cleanToken : null),
                        source: "mongodb",
                    }),
                };
            }

            if (!p.email) {
                return {
                    success: false,
                    code: "INVALID_REGISTRATION",
                    message: "Registration record found, but participant email is missing.",
                    verification: buildVerificationPayload({
                        isRegistered: true,
                        isMember,
                        scanSource: scanInfo.scanSource,
                        verifyId: p.verifyId || null,
                        source: "mongodb",
                    }),
                };
            }

            checkIn = await createCheckInForParticipant({
                event: scopedEvent,
                participant: {
                    ...p,
                    verifyId:
                        p.verifyId ||
                        (scanInfo.scanSource === "acm_card" ? cleanToken : null),
                    registrationSource: "mongodb",
                },
            });
            dataSource = "mongodb";
        } else if (mongoResult?.configured) {
            const isMember = Boolean(mongoResult.isMember);
            const m = mongoResult.participant;
            return {
                success: false,
                code: "NOT_REGISTERED",
                message: isMember
                    ? `${m?.name ? `${m.name} is an` : "Verified"} ACM Member, but NOT registered for ${scopedEvent.eventName}.`
                    : `Participant is NOT registered for ${scopedEvent.eventName}.`,
                participant: m
                    ? {
                        participantId: m.participantId || null,
                        aceId: m.aceId || null,
                        verifyId: m.verifyId || (scanInfo.scanSource === "acm_card" ? cleanToken : null),
                        memberType: isMember ? "ace" : "non-ace",
                        name: m.name || "",
                        email: m.email || "",
                    }
                    : undefined,
                verification: buildVerificationPayload({
                    isRegistered: false,
                    isMember: isMember ? true : (scanInfo.scanSource === "acm_card" ? false : null),
                    scanSource: scanInfo.scanSource,
                    verifyId: scanInfo.scanSource === "acm_card" ? cleanToken : null,
                    source: "mongodb",
                }),
            };
        }
    }

    if (!checkIn) {
        if (scopedEvent && scanInfo.scanSource === "acm_card") {
            return {
                success: false,
                code: "NOT_REGISTERED",
                message: `ACM ID card not registered for ${scopedEvent.eventName}.`,
                verification: buildVerificationPayload({
                    isRegistered: false,
                    isMember: null,
                    scanSource: "acm_card",
                    verifyId: cleanToken,
                    source: "checkIn",
                }),
            };
        }

        return {
            success: false,
            code: "INVALID_QR",
            message: scopedEvent
                ? `QR code not found or not registered for ${scopedEvent.eventName}.`
                : "Invalid or unrecognized QR code.",
            verification: buildVerificationPayload({
                isRegistered: false,
                isMember: null,
                scanSource: scanInfo.scanSource,
                verifyId: scanInfo.scanSource === "acm_card" ? cleanToken : null,
                source: "checkIn",
            }),
        };
    }

    /*
     * 3. Find event.
     */
    const event = scopedEvent || (await Event.findById(checkIn.eventId));

    if (!event) {
        return {
            success: false,
            code: "EVENT_NOT_FOUND",
            message: "Event associated with this QR was not found.",
        };
    }

    const isMember = checkIn.memberType === "ace";
    const verification = buildVerificationPayload({
        isRegistered: checkIn.isRegistered !== false,
        isMember,
        scanSource: scanInfo.scanSource,
        verifyId:
            checkIn.verifyId ||
            (scanInfo.scanSource === "acm_card" ? cleanToken : null),
        source: dataSource,
    });

    /*
     * 4. Reject explicitly unregistered records.
     */
    if (checkIn.isRegistered === false) {
        return {
            success: false,
            code: "NOT_REGISTERED",
            message: `${checkIn.name} is NOT registered for ${event.eventName}.`,
            participant: {
                participantId: checkIn.participantId,
                aceId: checkIn.aceId,
                verifyId: checkIn.verifyId || null,
                memberType: checkIn.memberType,
                name: checkIn.name,
                email: checkIn.email,
            },
            verification,
        };
    }

    /*
     * 5. Check whether check-in is enabled.
     */
    if (!event.checkIn?.enabled) {
        return {
            success: false,
            code: "CHECKIN_DISABLED",
            message: "Check-in is not enabled for this event.",
            verification,
        };
    }

    /*
     * 6. Determine active session (Strict window + 30 min grace).
     */
    const currentSession = getCurrentSession(event);

    if (!currentSession) {
        const inactiveReason = getInactiveSessionReason(event);
        return {
            success: false,
            code: inactiveReason.code,
            message: inactiveReason.message,
            participant: {
                participantId: checkIn.participantId,
                aceId: checkIn.aceId,
                verifyId: checkIn.verifyId || null,
                memberType: checkIn.memberType,
                name: checkIn.name,
                email: checkIn.email,
            },
            verification,
        };
    }

    /*
     * 7. Find or initialize matching participant session.
     */
    let attendanceSession = checkIn.sessions.find(
        (session) => session.sessionId === currentSession.sessionId
    );

    if (!attendanceSession) {
        checkIn.sessions.push({
            sessionId: currentSession.sessionId,
            date: currentSession.date,
            sessionName: currentSession.name,
            checkedIn: false,
            checkedInAt: null,
            method: "qr",
        });
        // Re-grab the Mongoose subdocument so subsequent mutations persist on save()
        attendanceSession = checkIn.sessions[checkIn.sessions.length - 1];
    }

    /*
     * 8. Prevent duplicate scanning.
     */
    if (attendanceSession.checkedIn) {
        return {
            success: false,
            code: "ALREADY_CHECKED_IN",
            message: "Participant is already checked in for this session.",
            participant: {
                participantId: checkIn.participantId,
                aceId: checkIn.aceId,
                verifyId: checkIn.verifyId || null,
                memberType: checkIn.memberType,
                name: checkIn.name,
                email: checkIn.email,
            },
            session: {
                sessionId: currentSession.sessionId,
                name: currentSession.name,
                date: currentSession.date,
            },
            attendance: {
                attendedSessions: checkIn.attendedSessions,
                totalSessions: checkIn.totalSessions,
                percentage: checkIn.attendancePercentage,
                eligible: checkIn.eligible,
            },
            verification,
        };
    }

    /*
     * 9. Record attendance (and remember verifyId if scanned from ACM ID card).
     */
    if (scanInfo.scanSource === "acm_card" && !checkIn.verifyId) {
        checkIn.verifyId = cleanToken;
    }

    attendanceSession.checkedIn = true;
    attendanceSession.checkedInAt = new Date();
    attendanceSession.method = "qr";

    /*
     * 10. Recalculate attendance.
     */
    await recalculateAttendance(checkIn, event);

    /*
     * 11. Return useful information to scanner UI.
     */
    return {
        success: true,
        code: "CHECKED_IN",
        message: "Participant checked in successfully.",
        participant: {
            participantId: checkIn.participantId,
            aceId: checkIn.aceId,
            verifyId: checkIn.verifyId || null,
            memberType: checkIn.memberType,
            name: checkIn.name,
            email: checkIn.email,
        },
        session: {
            sessionId: currentSession.sessionId,
            name: currentSession.name,
            date: currentSession.date,
            startTime: currentSession.startTime,
            endTime: currentSession.endTime,
        },
        attendance: {
            attendedSessions: checkIn.attendedSessions,
            totalSessions: checkIn.totalSessions,
            percentage: checkIn.attendancePercentage,
            eligible: checkIn.eligible,
        },
        verification,
    };
};


// ============================================================
// MANUAL CHECK-IN
// ============================================================

/*
 * Manual check-in.
 *
 * Supports both:
 *
 * ACE:
 *     participantId = ACE ID
 *
 * Non-ACE:
 *     participantId = email
 */
export const processManualCheckIn = async ({
    eventId,
    participantId,
    sessionId,
    memberType = null,
}) => {
    if (!eventId) {
        return {
            success: false,
            code: "EVENT_NOT_FOUND",
            message: "Event ID is required.",
        };
    }

    if (!mongoose.Types.ObjectId.isValid(eventId)) {
        return {
            success: false,
            code: "EVENT_NOT_FOUND",
            message: "Invalid Event ID provided.",
        };
    }

    const requestedType =
        memberType === "acm" || memberType === "ace"
            ? "ace"
            : memberType === "non-acm" || memberType === "non-ace"
              ? "non-ace"
              : null;

    if (!participantId) {
        return {
            success: false,
            code: "PARTICIPANT_NOT_FOUND",
            message:
                requestedType === "ace"
                    ? "ACM ID is required."
                    : requestedType === "non-ace"
                      ? "Regd ID is required."
                      : "Participant ID is required.",
        };
    }

    if (!sessionId) {
        return {
            success: false,
            code: "SESSION_NOT_FOUND",
            message: "Session ID is required.",
        };
    }

    /*
     * 1. Find event.
     */
    const event = await Event.findById(eventId);

    if (!event) {
        return {
            success: false,
            code: "EVENT_NOT_FOUND",
            message: "Event was not found.",
        };
    }

    /*
     * 2. Check whether check-in is enabled.
     */
    if (!event.checkIn?.enabled) {
        return {
            success: false,
            code: "CHECKIN_DISABLED",
            message: "Check-in is not enabled for this event.",
        };
    }

    /*
     * 3. Find requested session.
     */
    const eventSession = event.checkIn?.sessions?.find(
        (session) => session.sessionId === sessionId
    );

    if (!eventSession) {
        return {
            success: false,
            code: "SESSION_NOT_FOUND",
            message: "Session was not found for this event.",
        };
    }

    const rawParticipantId = String(participantId).trim();

    const normalizedParticipantId = rawParticipantId.includes("@")
        ? rawParticipantId.toLowerCase()
        : rawParticipantId.toUpperCase();

    const rawCI = new RegExp(`^${escapeRegex(rawParticipantId)}$`, "i");

    /*
     * 4. Find participant in CheckIn records for this event.
     */
    let checkIn = await CheckIn.findOne({
        eventId: event._id,
        $or: [
            { participantId: normalizedParticipantId },
            { aceId: normalizedParticipantId },
            { regNo: normalizedParticipantId },
            { verifyId: rawCI },
            { email: rawParticipantId.toLowerCase() },
            { qrToken: rawParticipantId },
        ],
    });
    let dataSource = "checkIn";

    /*
     * 5. If not yet in CheckIn and MongoDB registration source is configured,
     *    fetch live from ACE_REG + event registrations DB (supports ACM ID & Regd ID).
     */
    if (!checkIn && hasMongoRegistrationSource(event)) {
        let mongoResult = null;
        try {
            mongoResult = await findRegistrationInMongo({
                event,
                token: rawParticipantId,
            });
        } catch (mongoErr) {
            console.error("MongoDB manual lookup failed:", mongoErr);
            return {
                success: false,
                code: "LOOKUP_FAILED",
                message: `Failed to verify registration in MongoDB: ${mongoErr.message}`,
            };
        }

        if (mongoResult?.found && mongoResult.participant) {
            const p = mongoResult.participant;
            const isMember = Boolean(p.isMember);

            if (!mongoResult.isRegistered) {
                return {
                    success: false,
                    code: "NOT_REGISTERED",
                    message: `${p.name || p.email} is NOT registered for ${event.eventName}.`,
                    participant: {
                        participantId: p.participantId || null,
                        aceId: p.aceId || null,
                        regNo: p.regNo || null,
                        verifyId: p.verifyId || null,
                        memberType: isMember ? "ace" : "non-ace",
                        name: p.name || "",
                        email: p.email || "",
                    },
                    verification: buildVerificationPayload({
                        isRegistered: false,
                        isMember,
                        scanSource: "manual",
                        verifyId: p.verifyId || null,
                        source: "mongodb",
                    }),
                };
            }

            if (!p.email) {
                return {
                    success: false,
                    code: "INVALID_REGISTRATION",
                    message: "Registration record found, but participant email is missing.",
                    verification: buildVerificationPayload({
                        isRegistered: true,
                        isMember,
                        scanSource: "manual",
                        verifyId: p.verifyId || null,
                        source: "mongodb",
                    }),
                };
            }

            checkIn = await createCheckInForParticipant({
                event,
                participant: {
                    ...p,
                    registrationSource: "mongodb",
                },
            });
            dataSource = "mongodb";
        } else if (mongoResult?.configured) {
            const isMember = Boolean(mongoResult.isMember);
            const m = mongoResult.participant;
            return {
                success: false,
                code: "NOT_REGISTERED",
                message: isMember
                    ? `${m?.name ? `${m.name} is an` : "Verified"} ACM Member, but NOT registered for ${event.eventName}.`
                    : `No ${requestedType === "ace" ? "ACM ID" : requestedType === "non-ace" ? "Regd ID" : "participant"} "${rawParticipantId}" found registered for ${event.eventName}.`,
                participant: m
                    ? {
                          participantId: m.participantId || null,
                          aceId: m.aceId || null,
                          regNo: m.regNo || null,
                          verifyId: m.verifyId || null,
                          memberType: isMember ? "ace" : "non-ace",
                          name: m.name || "",
                          email: m.email || "",
                      }
                    : undefined,
                verification: buildVerificationPayload({
                    isRegistered: false,
                    isMember: isMember ? true : null,
                    scanSource: "manual",
                    source: "mongodb",
                }),
            };
        }
    }

    if (!checkIn) {
        return {
            success: false,
            code: "PARTICIPANT_NOT_FOUND",
            message:
                requestedType === "ace"
                    ? `No participant with ACM ID "${rawParticipantId}" was found for ${event.eventName}.`
                    : requestedType === "non-ace"
                      ? `No participant with Regd ID "${rawParticipantId}" was found for ${event.eventName}.`
                      : "Participant was not found for this event.",
        };
    }

    /*
     * 6. Find or initialize participant's attendance session.
     */
    let attendanceSession = checkIn.sessions.find(
        (session) => session.sessionId === sessionId
    );

    if (!attendanceSession) {
        checkIn.sessions.push({
            sessionId: eventSession.sessionId,
            date: eventSession.date,
            sessionName: eventSession.name,
            checkedIn: false,
            checkedInAt: null,
            method: "manual",
        });
        // Re-grab the Mongoose subdocument so subsequent mutations persist on save()
        attendanceSession = checkIn.sessions[checkIn.sessions.length - 1];
    }

    const isMember = checkIn.memberType === "ace";
    const verification = buildVerificationPayload({
        isRegistered: checkIn.isRegistered !== false,
        isMember,
        scanSource: "manual",
        verifyId: checkIn.verifyId || null,
        source: dataSource,
    });

    const typeNote =
        requestedType && requestedType !== checkIn.memberType
            ? isMember
                ? " (Note: This student is actually an ACM Member.)"
                : " (Note: This student is actually Non-ACM.)"
            : "";

    /*
     * 7. Prevent duplicate attendance.
     */
    if (attendanceSession.checkedIn) {
        return {
            success: false,
            code: "ALREADY_CHECKED_IN",
            message: `Participant is already checked in for this session.${typeNote}`,
            participant: {
                participantId: checkIn.participantId,
                aceId: checkIn.aceId,
                regNo: checkIn.regNo || null,
                verifyId: checkIn.verifyId || null,
                memberType: checkIn.memberType,
                name: checkIn.name,
                email: checkIn.email,
            },
            session: {
                sessionId: eventSession.sessionId,
                name: eventSession.name,
                date: eventSession.date,
            },
            attendance: {
                attendedSessions: checkIn.attendedSessions,
                totalSessions: checkIn.totalSessions,
                percentage: checkIn.attendancePercentage,
                eligible: checkIn.eligible,
            },
            verification,
        };
    }

    /*
     * 8. Mark manual attendance.
     */
    attendanceSession.checkedIn = true;
    attendanceSession.checkedInAt = new Date();
    attendanceSession.method = "manual";

    /*
     * 9. Recalculate attendance.
     */
    await recalculateAttendance(checkIn, event);

    return {
        success: true,
        code: "CHECKED_IN",
        message: `Participant manually checked in successfully.${typeNote}`,
        participant: {
            participantId: checkIn.participantId,
            aceId: checkIn.aceId,
            regNo: checkIn.regNo || null,
            verifyId: checkIn.verifyId || null,
            memberType: checkIn.memberType,
            name: checkIn.name,
            email: checkIn.email,
        },
        session: {
            sessionId: eventSession.sessionId,
            name: eventSession.name,
            date: eventSession.date,
        },
        attendance: {
            attendedSessions: checkIn.attendedSessions,
            totalSessions: checkIn.totalSessions,
            percentage: checkIn.attendancePercentage,
            eligible: checkIn.eligible,
        },
        verification,
    };
};
