import api from "./api";

const formDataConfig = { headers: { "Content-Type": undefined } };

/**
 * Configure Check-In settings for an event (Admin only).
 */
export const configureCheckIn = async (eventId, checkInData) => {
    const response = await api.put(`/events/${eventId}/checkin`, checkInData);
    return response.data;
};

/**
 * Initialize Check-In records for all participants (Admin only).
 * Accepts FormData (for CSV/Excel upload) or JSON (for Google Sheet source).
 */
export const initializeCheckIn = async (eventId, data) => {
    const isFormData = data instanceof FormData;
    const response = await api.post(
        `/checkin/${eventId}/initialize`,
        data,
        isFormData ? formDataConfig : undefined
    );
    return response.data;
};

/**
 * Get all Check-In records for an event (Admin only).
 */
export const getEventCheckIns = async (eventId) => {
    const response = await api.get(`/checkin/${eventId}`);
    return response.data;
};

/**
 * Get a participant's QR code image blob (Admin only).
 * Uses universal participantId (ACE ID or Email).
 */
export const getParticipantQr = async (eventId, participantId) => {
    const response = await api.get(
        `/checkin/${eventId}/qr/${encodeURIComponent(participantId)}`,
        {
            responseType: "blob",
        }
    );
    return response.data;
};

/**
 * Process a QR scanner token (Admin + Scanner).
 * Passes eventId and rawScan so ACM ID card verification URLs (/verify/<id>)
 * are verified against the active event's registrations & membership status.
 */
export const scanCheckIn = async (qrToken, eventId = null, rawScan = "") => {
    const response = await api.post("/checkin/scan", {
        qrToken,
        eventId: eventId || undefined,
        rawScan: rawScan || undefined,
    });
    return response.data;
};

/**
 * Manual participant Check-In fallback (Admin + Scanner).
 * Supports ACM Member (ACM ID) and Non-ACM (Regd ID).
 */
export const manualCheckIn = async ({ eventId, participantId, sessionId, memberType }) => {
    const response = await api.post("/checkin/manual", {
        eventId,
        participantId: String(participantId).trim(),
        sessionId,
        memberType: memberType || undefined,
    });
    return response.data;
};
