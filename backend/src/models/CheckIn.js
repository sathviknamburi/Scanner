import mongoose from "mongoose";

const sessionAttendanceSchema = new mongoose.Schema(
    {
        sessionId: {
            type: String,
            required: true,
        },

        date: {
            type: String,
            required: true,
        },

        sessionName: {
            type: String,
            required: true,
        },

        checkedIn: {
            type: Boolean,
            default: false,
        },

        checkedInAt: {
            type: Date,
            default: null,
        },

        method: {
            type: String,
            enum: ["qr", "manual"],
            default: "qr",
        },
    },
    { _id: false }
);

const checkInSchema = new mongoose.Schema(
    {
        eventId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Event",
            required: true,
            index: true,
        },

        /*
         * Universal participant identifier.
         *
         * ACE member:
         *     participantId = ACE ID
         *
         * Non-ACE participant:
         *     participantId = email
         */
        participantId: {
            type: String,
            required: true,
            trim: true,
        },

        /*
         * ACE ID is optional because
         * non-ACE participants do not have one.
         */
        aceId: {
            type: String,
            default: null,
            trim: true,
        },

        /*
         * Optional college registration number (Regd ID),
         * used for manual check-in of non-ACM participants.
         */
        regNo: {
            type: String,
            default: null,
            trim: true,
            uppercase: true,
        },

        /*
         * Optional ACM / ID card verification ID extracted from
         * QR verification URLs (e.g. https://.../verify/<id>).
         * Non-unique globally so the same ACM ID card can be used
         * across multiple events.
         */
        verifyId: {
            type: String,
            default: null,
            trim: true,
        },

        /*
         * Raw/normalized ACM or registration status metadata.
         */
        isRegistered: {
            type: Boolean,
            default: true,
        },

        registrationSource: {
            type: String,
            enum: ["csv", "excel", "googleSheet", "mongodb", "manual", null],
            default: null,
        },

        /*
         * Helps us know which type of participant this is.
         * "ace" = ACM/ACE Member, "non-ace" = Non-Member
         */
        memberType: {
            type: String,
            enum: ["ace", "non-ace"],
            required: true,
        },

        name: {
            type: String,
            required: true,
            trim: true,
        },

        email: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
        },

        qrToken: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },

        sessions: {
            type: [sessionAttendanceSchema],
            default: [],
        },

        totalSessions: {
            type: Number,
            default: 0,
        },

        attendedSessions: {
            type: Number,
            default: 0,
        },

        attendancePercentage: {
            type: Number,
            default: 0,
        },

        eligible: {
            type: Boolean,
            default: false,
        },
    },
    {
        timestamps: true,
    }
);

/*
 * A participant can appear only once
 * for a particular event.
 *
 * ACE:
 *   eventId + ACE123
 *
 * Non-ACE:
 *   eventId + person@email.com
 */
checkInSchema.index(
    {
        eventId: 1,
        participantId: 1,
    },
    {
        unique: true,
    }
);

checkInSchema.index(
    {
        eventId: 1,
        verifyId: 1,
    },
    {
        sparse: true,
    }
);

checkInSchema.index(
    {
        eventId: 1,
        regNo: 1,
    },
    {
        sparse: true,
    }
);

checkInSchema.index(
    {
        eventId: 1,
        email: 1,
    }
);

const CheckIn = mongoose.model("CheckIn", checkInSchema);

export default CheckIn;