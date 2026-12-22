import mongoose from "mongoose";

// Cache external MongoDB connections by URI so QR scans never open a new socket per scan.
const externalConnections = new Map();

const PLACEHOLDER_IDS = new Set([
    "",
    "N/A",
    "NA",
    "NONE",
    "NIL",
    "NULL",
    "UNDEFINED",
    "NO",
    "FALSE",
    "-",
    "--",
    "0",
    "NON-ACM",
    "NON ACM",
    "NON-ACE",
    "NON ACE",
    "NON MEMBER",
    "NON-MEMBER",
]);

const MEMBER_TRUE_VALUES = new Set([
    "true",
    "yes",
    "y",
    "1",
    "acm",
    "ace",
    "member",
    "acm member",
    "ace member",
    "active",
    "verified",
    "paid",
]);

const MEMBER_FALSE_VALUES = new Set([
    "false",
    "no",
    "n",
    "0",
    "non-acm",
    "non acm",
    "non-ace",
    "non ace",
    "non-member",
    "non member",
    "guest",
    "outsider",
    "external",
]);

const UNREGISTERED_STATUSES = new Set([
    "cancelled",
    "canceled",
    "rejected",
    "unpaid",
    "not_registered",
    "not registered",
    "withdrawn",
    "deleted",
]);

const escapeRegex = (value = "") =>
    String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const caseInsensitiveExact = (value = "") =>
    new RegExp(`^${escapeRegex(String(value).trim())}$`, "i");

const normalizePhone = (value = "") => {
    const digits = String(value ?? "").replace(/\D/g, "");
    if (digits.length < 10) return "";
    return digits.slice(-10);
};

const parseCollectionList = (value) => {
    if (!value) return [];
    if (Array.isArray(value)) {
        return value.map((v) => String(v || "").trim()).filter(Boolean);
    }
    return String(value)
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
};

export const cleanMemberId = (value = "") => {
    const cleaned = String(value ?? "").trim().toUpperCase();
    if (!cleaned || PLACEHOLDER_IDS.has(cleaned)) {
        return "";
    }
    // Reject payment references mistakenly stored in acm_id fields (e.g. ACE_REG.students)
    if (cleaned.startsWith("OFFLINE-") || cleaned.startsWith("OFFLINE ")) {
        return "";
    }
    return cleaned;
};

/**
 * Parse a scanned QR value and identify whether it came from an
 * ACM ID card verification URL (/verify/<id>), an emailed Check-In QR
 * (/checkin/scan/<token>), or a direct token/ID/email string.
 */
export const parseScannedQr = (rawValue = "") => {
    const raw = String(rawValue ?? "").trim();
    if (!raw) {
        return {
            raw: "",
            token: "",
            scanSource: "unknown",
        };
    }

    const extractSegment = (text, marker) => {
        const idx = text.indexOf(marker);
        if (idx === -1) return "";
        const after = text.slice(idx + marker.length);
        const segment = after.split("?")[0].split("#")[0].split("/")[0].trim();
        try {
            return decodeURIComponent(segment);
        } catch {
            return segment;
        }
    };

    if (raw.includes("/verify/")) {
        const token = extractSegment(raw, "/verify/");
        return {
            raw,
            token: token || raw,
            scanSource: "acm_card",
        };
    }

    if (raw.includes("/checkin/scan/")) {
        const token = extractSegment(raw, "/checkin/scan/");
        return {
            raw,
            token: token || raw,
            scanSource: "email_qr",
        };
    }

    return {
        raw,
        token: raw,
        scanSource: "direct",
    };
};

export const extractMemberId = (doc = {}) => {
    const candidates = [
        doc.acmId,
        doc.acm_id,
        doc.ACM_ID,
        doc.aceId,
        doc.ace_id,
        doc.ACE_ID,
        doc.originalAceId,
        doc.membershipId,
        doc.membership_id,
        doc.memberId,
        doc.member_id,
    ];

    for (const candidate of candidates) {
        const cleaned = cleanMemberId(candidate);
        if (cleaned) return cleaned;
    }

    return "";
};

/**
 * Determine whether a registration/member document belongs to an ACM/ACE member.
 */
export const resolveIsMember = (doc = {}) => {
    const explicitCandidates = [
        doc.isAcmMember,
        doc.is_acm_member,
        doc.isMember,
        doc.is_member,
        doc.acmMember,
        doc.member,
        doc.memberStatus,
        doc.member_status,
        doc.membershipStatus,
        doc.membership_status,
        doc.memberType,
        doc.member_type,
    ];

    for (const candidate of explicitCandidates) {
        if (typeof candidate === "boolean") {
            return candidate;
        }
        if (candidate === null || candidate === undefined) continue;
        const normalized = String(candidate).trim().toLowerCase();
        if (!normalized) continue;
        if (MEMBER_TRUE_VALUES.has(normalized)) return true;
        if (MEMBER_FALSE_VALUES.has(normalized)) return false;
    }

    const memberId = extractMemberId(doc);
    return Boolean(memberId);
};

export const extractVerifyId = (doc = {}) => {
    const candidates = [
        doc.verifyId,
        doc.verify_id,
        doc.cardId,
        doc.card_id,
        doc.acmCardId,
        doc.acm_card_id,
        doc.passId,
        doc.pass_id,
        doc.verificationId,
        doc.verification_id,
        doc.token,
    ];

    for (const candidate of candidates) {
        const val = String(candidate ?? "").trim();
        if (val) return val;
    }

    // If a verification URL is stored on the doc, extract its /verify/<id> segment.
    const urlCandidates = [
        doc.verifyUrl,
        doc.verify_url,
        doc.idCardUrl,
        doc.cardUrl,
        doc.qrUrl,
    ];
    for (const u of urlCandidates) {
        const parsed = parseScannedQr(u);
        if (parsed.scanSource === "acm_card" && parsed.token) {
            return parsed.token;
        }
    }

    return "";
};

export const resolveIsRegistered = (doc = {}) => {
    if (doc.registered === false || doc.isRegistered === false || doc.is_registered === false) {
        return false;
    }
    const status = String(
        doc.registrationStatus ?? doc.registration_status ?? doc.status ?? ""
    )
        .trim()
        .toLowerCase();

    if (status && UNREGISTERED_STATUSES.has(status)) {
        return false;
    }
    return true;
};

/**
 * Normalize a MongoDB registration or member document into the Check-In participant shape.
 */
export const normalizeRegistrationDoc = (doc = {}) => {
    const email = String(
        doc.email ?? doc.mail ?? doc.emailAddress ?? doc.userEmail ?? ""
    )
        .trim()
        .toLowerCase();

    const name = String(
        doc.name ?? doc.fullName ?? doc.full_name ?? doc.studentName ?? doc.participantName ?? ""
    ).trim();

    const phone = normalizePhone(
        doc.phone ??
            doc.mobile ??
            doc.phoneNumber ??
            doc.phone_number ??
            doc.whatsappNumber ??
            doc.whatsapp_number ??
            doc.contact ??
            ""
    );

    const rawMemberId = extractMemberId(doc);
    const originalAceId = cleanMemberId(doc.originalAceId ?? "");
    const regNo = cleanMemberId(
        doc.regNo ?? doc.reg_no ?? doc.registrationNumber ?? doc.registration_number ?? doc.rollNo ?? doc.roll_no ?? ""
    );

    const isMember = resolveIsMember(doc);
    const memberType = isMember ? "ace" : "non-ace";
    const aceId = isMember ? (rawMemberId || regNo || null) : null;

    const verifyId = extractVerifyId(doc) || null;
    const qrToken = String(doc.qrToken ?? doc.qr_token ?? "").trim() || null;

    const participantId = aceId || email || regNo || phone;

    return {
        participantId,
        aceId,
        originalAceId: originalAceId || null,
        memberType,
        isMember,
        verifyId,
        externalQrToken: qrToken,
        regNo: regNo || null,
        phone: phone || "",
        name: name || (email ? email.split("@")[0] : participantId),
        email,
        branch: String(doc.branch ?? doc.department ?? doc.dept ?? "").trim(),
        year: String(doc.year ?? "").trim(),
        isRegistered: resolveIsRegistered(doc),
        rawEventName: String(doc.eventName ?? doc.event_name ?? doc.event ?? "").trim(),
    };
};

/**
 * Strip sensitive MongoDB credentials before sending Event.checkIn to clients.
 */
export const sanitizeCheckInConfigForClient = (checkIn) => {
    if (!checkIn) return checkIn;
    const copy = typeof checkIn.toObject === "function" ? checkIn.toObject() : { ...checkIn };
    const cfg = copy.sourceConfig && typeof copy.sourceConfig === "object"
        ? { ...copy.sourceConfig }
        : {};

    const hasCustomMongoUri = Boolean(cfg.mongoUri && String(cfg.mongoUri).trim());
    const hasCustomMembersMongoUri = Boolean(
        cfg.membersMongoUri && String(cfg.membersMongoUri).trim()
    );

    delete cfg.mongoUri;
    delete cfg.membersMongoUri;

    if (typeof cfg.eventUrl === "string" && /^mongodb(\+srv)?:\/\//i.test(cfg.eventUrl.trim())) {
        cfg.hasCustomMongoUri = true;
        cfg.eventUrl = "";
    } else if (hasCustomMongoUri) {
        cfg.hasCustomMongoUri = true;
    }

    if (hasCustomMembersMongoUri) {
        cfg.hasCustomMembersMongoUri = true;
    }

    copy.sourceConfig = cfg;
    return copy;
};

const extractDbNameFromUri = (uri = "") => {
    const match = String(uri).match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/i);
    return match?.[1] ? decodeURIComponent(match[1].trim()) : "";
};

const getMongoDbHandle = async ({ mongoUri, dbName }) => {
    const cleanUri = String(mongoUri || "").trim();
    const cleanDbName = String(dbName || "").trim();

    if (cleanUri && /^mongodb(\+srv)?:\/\//i.test(cleanUri)) {
        let conn = externalConnections.get(cleanUri);
        if (!conn) {
            conn = mongoose.createConnection(cleanUri, {
                serverSelectionTimeoutMS: 8000,
            });
            externalConnections.set(cleanUri, conn);
        }
        await conn.asPromise();
        const targetDb = cleanDbName || extractDbNameFromUri(cleanUri);
        return targetDb ? conn.useDb(targetDb, { useCache: true }).db : conn.db;
    }

    if (mongoose.connection.readyState !== 1) {
        throw new Error("Primary MongoDB connection is not ready.");
    }

    return cleanDbName
        ? mongoose.connection.useDb(cleanDbName, { useCache: true }).db
        : mongoose.connection.db;
};

const resolveSourceConfig = (event, overrideConfig = {}) => {
    const base = event?.checkIn?.sourceConfig || {};
    const cfg = { ...base, ...overrideConfig };
    const isEvolveX = /evolvex|evovlex/i.test(String(event?.eventName || ""));
    const explicitlyMongo =
        event?.checkIn?.participantSource === "mongodb" ||
        Boolean(String(cfg.mongoCollection || "").trim());

    const eventUrlStr = String(cfg.eventUrl || "").trim();
    const mongoUri =
        String(cfg.mongoUri || "").trim() ||
        (/^mongodb(\+srv)?:\/\//i.test(eventUrlStr) ? eventUrlStr : "") ||
        (explicitlyMongo || isEvolveX
            ? String(process.env.EVENT_REGISTRATIONS_MONGO_URI || "").trim()
            : "");

    const dbName =
        String(cfg.mongoDbName || "").trim() ||
        (explicitlyMongo || isEvolveX
            ? String(process.env.EVENT_REGISTRATIONS_DB_NAME || "").trim()
            : "");

    const collectionName =
        String(cfg.mongoCollection || "").trim() ||
        (explicitlyMongo || isEvolveX
            ? String(process.env.EVENT_REGISTRATIONS_COLLECTION || "").trim()
            : "");

    const eventFilter =
        String(cfg.mongoEventFilter || "").trim() ||
        String(event?.eventName || "").trim();

    // ACM All Members database (ACE_REG) — can live on a completely separate cluster!
    const membersMongoUri =
        String(cfg.membersMongoUri || "").trim() ||
        String(process.env.ACM_MEMBERS_MONGO_URI || "").trim() ||
        mongoUri;

    const membersDbName =
        String(cfg.membersDbName || "").trim() ||
        String(process.env.ACM_MEMBERS_DB_NAME || "").trim() ||
        extractDbNameFromUri(membersMongoUri) ||
        dbName;

    const membersCollections = parseCollectionList(
        cfg.membersCollections ||
            cfg.membersCollection ||
            process.env.ACM_MEMBERS_COLLECTIONS ||
            process.env.ACM_MEMBERS_COLLECTION
    ).filter((name) => {
        // ACE_REG.students holds ALL EvolveX students (including non-ACM with payment refs in acm_id),
        // so it must NEVER be treated as an ACM-only membership collection.
        return !(membersDbName.toLowerCase() === "ace_reg" && name.toLowerCase() === "students");
    });

    // Optional token-to-identity resolver collection (e.g. ACE_REG.students holds 16-char QR tokens + phone).
    // Matches here ONLY help resolve a scanned QR token to phone/acm_id — they NEVER assert isMember = true.
    const tokenResolverCollection =
        String(cfg.tokenResolverCollection || "").trim() ||
        String(process.env.ACM_TOKEN_COLLECTION || "").trim() ||
        (membersDbName.toLowerCase() === "ace_reg" ? "students" : "");

    return {
        mongoUri,
        dbName,
        collectionName,
        eventFilter,
        membersMongoUri,
        membersDbName,
        membersCollections,
        tokenResolverCollection,
    };
};

const buildEventFilterQuery = (eventFilter = "") => {
    const trimmed = String(eventFilter || "").trim();
    if (!trimmed) return {};
    const regex = caseInsensitiveExact(trimmed);
    return {
        $or: [
            { eventName: regex },
            { event_name: regex },
            { event: regex },
            { eventSlug: regex },
            { event_slug: regex },
            { title: regex },
        ],
    };
};

const buildIdentityQuery = (token = "") => {
    const clean = String(token || "").trim();
    if (!clean) return null;
    const exactCI = caseInsensitiveExact(clean);
    const clauses = [
        { verifyId: exactCI },
        { verify_id: exactCI },
        { cardId: exactCI },
        { card_id: exactCI },
        { acmCardId: exactCI },
        { token: clean },
        { qrToken: clean },
        { qr_token: clean },
        { acmId: exactCI },
        { acm_id: exactCI },
        { aceId: exactCI },
        { ace_id: exactCI },
        { originalAceId: exactCI },
        { membershipId: exactCI },
        { memberId: exactCI },
        { regNo: exactCI },
        { reg_no: exactCI },
        { registrationNumber: exactCI },
        { rollNo: exactCI },
        { email: exactCI },
        { mail: exactCI },
        { emailAddress: exactCI },
        { verifyUrl: new RegExp(`/verify/${escapeRegex(clean)}(?:[/?#]|$)`, "i") },
    ];

    const phone = normalizePhone(clean);
    if (phone && /^\+?[\d\s\-()]{10,}$/.test(clean)) {
        clauses.push({ phone: new RegExp(`${phone}$`) });
        clauses.push({ mobile: new RegExp(`${phone}$`) });
        clauses.push({ phoneNumber: new RegExp(`${phone}$`) });
        clauses.push({ whatsappNumber: new RegExp(`${phone}$`) });
    }

    if (mongoose.Types.ObjectId.isValid(clean)) {
        clauses.push({ _id: new mongoose.Types.ObjectId(clean) });
    }

    return { $or: clauses };
};

const buildMemberIndex = (docs = []) => {
    const byKey = new Map();
    for (const doc of docs) {
        const normalized = normalizeRegistrationDoc(doc);
        const keys = [
            normalized.email,
            normalized.aceId,
            normalized.originalAceId,
            normalized.regNo,
            normalized.verifyId,
            normalized.phone,
        ]
            .filter(Boolean)
            .map((k) => String(k).trim().toLowerCase());

        for (const key of keys) {
            if (!byKey.has(key)) {
                byKey.set(key, normalized);
            }
        }
    }
    return byKey;
};

const lookupInMemberIndex = (index, participant) => {
    const keys = [
        participant.email,
        participant.aceId,
        participant.originalAceId,
        participant.regNo,
        participant.verifyId,
        participant.phone,
    ]
        .filter(Boolean)
        .map((k) => String(k).trim().toLowerCase());

    for (const key of keys) {
        if (index.has(key)) return index.get(key);
    }
    return null;
};

const loadAllMemberDocs = async (cfg) => {
    if (!cfg.membersCollections.length) return [];
    const membersDb = await getMongoDbHandle({
        mongoUri: cfg.membersMongoUri,
        dbName: cfg.membersDbName,
    });
    const allDocs = [];
    for (const colName of cfg.membersCollections) {
        try {
            const docs = await membersDb.collection(colName).find({}).toArray();
            allDocs.push(...docs);
        } catch (err) {
            console.warn(`Could not read ACM members collection "${colName}":`, err.message);
        }
    }
    return allDocs;
};

/**
 * Optional read-only resolver for a QR token stored in a non-membership table
 * such as ACE_REG.students (which maps 16-char `token` -> `phone` / `acm_id`).
 * NEVER sets isMember = true; membership is decided strictly by `membersCollections`.
 */
const resolveTokenViaStudentsTable = async (cfg, token) => {
    if (!cfg.tokenResolverCollection || !cfg.membersMongoUri) return null;
    const clean = String(token || "").trim();
    if (!clean) return null;

    try {
        const membersDb = await getMongoDbHandle({
            mongoUri: cfg.membersMongoUri,
            dbName: cfg.membersDbName,
        });
        const exactCI = caseInsensitiveExact(clean);
        const doc = await membersDb.collection(cfg.tokenResolverCollection).findOne({
            $or: [{ token: clean }, { verifyId: exactCI }, { acm_id: exactCI }],
        });
        if (!doc) return null;
        return {
            phone: normalizePhone(doc.phone ?? doc.mobile ?? doc.whatsappNumber ?? ""),
            aceId: cleanMemberId(doc.acm_id ?? doc.aceId ?? ""),
            name: String(doc.name ?? "").trim(),
        };
    } catch (err) {
        console.warn(`Token resolver lookup warning (${cfg.tokenResolverCollection}):`, err.message);
        return null;
    }
};

/**
 * Find a student strictly across verified ACM member collections (e.g.
 * ACE_REG.registrations, ACE_REG.batch_2025).
 */
const findInMembersCollections = async (cfg, token) => {
    if (!cfg.membersCollections.length) return null;
    const identityQuery = buildIdentityQuery(token);
    if (!identityQuery) return null;

    const membersDb = await getMongoDbHandle({
        mongoUri: cfg.membersMongoUri,
        dbName: cfg.membersDbName,
    });

    let matched = null;
    for (const colName of cfg.membersCollections) {
        try {
            const doc = await membersDb.collection(colName).findOne(identityQuery);
            if (doc) {
                const normalized = normalizeRegistrationDoc(doc);
                if (!matched) {
                    matched = { ...normalized, isMember: true, memberType: "ace" };
                } else {
                    matched.email = matched.email || normalized.email;
                    matched.aceId = matched.aceId || normalized.aceId;
                    matched.originalAceId = matched.originalAceId || normalized.originalAceId;
                    matched.phone = matched.phone || normalized.phone;
                    matched.verifyId = matched.verifyId || normalized.verifyId;
                    matched.name = matched.name || normalized.name;
                    matched.branch = matched.branch || normalized.branch;
                    matched.year = matched.year || normalized.year;
                }
                if (matched.email && matched.aceId) {
                    break;
                }
            }
        } catch (err) {
            console.warn(`ACM members lookup warning (${colName}):`, err.message);
        }
    }

    return matched;
};

/**
 * Fetch all participants for an event from the configured MongoDB registration collection,
 * cross-checking membership status against all ACM member collections (e.g. ACE_REG).
 */
export const fetchMongoRegistrationsForEvent = async ({
    event,
    sourceConfig = {},
}) => {
    const cfg = resolveSourceConfig(event, sourceConfig);
    if (!cfg.collectionName) {
        throw new Error(
            "MongoDB collection name is required. Configure it in Check-In Settings (sourceConfig.mongoCollection)."
        );
    }

    const db = await getMongoDbHandle({
        mongoUri: cfg.mongoUri,
        dbName: cfg.dbName,
    });

    const collection = db.collection(cfg.collectionName);

    const query =
        cfg.eventFilter && cfg.eventFilter !== "*"
            ? buildEventFilterQuery(cfg.eventFilter)
            : {};

    let docs = await collection.find(query).toArray();

    // Dedicated event collection (e.g. evovlex_real_registrations) has no eventName field.
    if (docs.length === 0 && Object.keys(query).length > 0) {
        const sample = await collection.findOne({});
        const hasEventField =
            sample &&
            ("eventName" in sample ||
                "event_name" in sample ||
                "event" in sample ||
                "eventSlug" in sample ||
                "event_slug" in sample);
        if (!hasEventField) {
            docs = await collection.find({}).toArray();
        }
    }

    let memberIndex = null;
    if (cfg.membersCollections.length > 0) {
        try {
            const memberDocs = await loadAllMemberDocs(cfg);
            memberIndex = buildMemberIndex(memberDocs);
        } catch (err) {
            console.warn("Could not load ACM members database:", err.message);
        }
    }

    const seenKeys = new Set();
    const participants = [];

    for (const doc of docs) {
        const normalized = normalizeRegistrationDoc(doc);
        if (!normalized.isRegistered) continue;

        if (memberIndex) {
            const matchedMember = lookupInMemberIndex(memberIndex, normalized);
            if (matchedMember) {
                normalized.isMember = true;
                normalized.memberType = "ace";
                normalized.aceId = matchedMember.aceId || normalized.aceId || normalized.regNo || null;
                normalized.email = normalized.email || matchedMember.email;
                normalized.phone = normalized.phone || matchedMember.phone;
                normalized.verifyId = normalized.verifyId || matchedMember.verifyId || null;
                normalized.participantId = normalized.aceId || normalized.email || normalized.regNo || normalized.phone;
            }
        }

        const dedupeKey = normalized.email || normalized.participantId;
        if (!dedupeKey || seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

        if (!normalized.email) continue;
        participants.push(normalized);
    }

    return participants;
};

/**
 * Live lookup of a single student against BOTH:
 *   1. The ACM all-members database (e.g. ACE_REG: registrations, batch_2025, students)
 *   2. The event registrations database (e.g. test.evovlex_real_registrations)
 *
 * Returns:
 *   { configured, found, isRegistered, isMember, participant }
 */
export const findRegistrationInMongo = async ({
    event,
    token,
}) => {
    const cfg = resolveSourceConfig(event);
    if (!cfg.collectionName && !cfg.membersCollections.length) {
        return { configured: false, found: false, isRegistered: false, isMember: false, participant: null };
    }

    const identityQuery = buildIdentityQuery(token);
    if (!identityQuery) {
        return { configured: true, found: false, isRegistered: false, isMember: false, participant: null };
    }

    // 1. Check verified ACM All Members collections (ACE_REG.registrations, batch_2025).
    let memberMatch = await findInMembersCollections(cfg, token);

    // 1b. If not found directly, try resolving a QR `token` via the token table (ACE_REG.students)
    //     purely to get phone/acm_id — never to assume ACM membership.
    let tokenHint = null;
    if (!memberMatch) {
        tokenHint = await resolveTokenViaStudentsTable(cfg, token);
        if (tokenHint) {
            for (const key of [tokenHint.aceId, tokenHint.phone]) {
                if (!key) continue;
                memberMatch = await findInMembersCollections(cfg, key);
                if (memberMatch) break;
            }
        }
    }

    if (!cfg.collectionName) {
        return {
            configured: true,
            found: false,
            isRegistered: false,
            isMember: Boolean(memberMatch),
            participant: memberMatch,
        };
    }

    // 2. Check Event Participants DB (e.g. test.evovlex_real_registrations)
    const db = await getMongoDbHandle({
        mongoUri: cfg.mongoUri,
        dbName: cfg.dbName,
    });

    const collection = db.collection(cfg.collectionName);

    const identityClauses = [...identityQuery.$or];
    const extraKeys = [];
    if (memberMatch) {
        extraKeys.push(
            memberMatch.email,
            memberMatch.aceId,
            memberMatch.originalAceId,
            memberMatch.regNo,
            memberMatch.verifyId,
            memberMatch.phone
        );
    }
    if (tokenHint) {
        extraKeys.push(tokenHint.aceId, tokenHint.phone);
    }
    for (const extra of extraKeys) {
        if (!extra) continue;
        const extraQuery = buildIdentityQuery(extra);
        if (extraQuery?.$or) identityClauses.push(...extraQuery.$or);
    }

    const combinedIdentity = { $or: identityClauses };

    let query = combinedIdentity;
    if (cfg.eventFilter && cfg.eventFilter !== "*") {
        const sample = await collection.findOne({});
        const hasEventField =
            sample &&
            ("eventName" in sample ||
                "event_name" in sample ||
                "event" in sample ||
                "eventSlug" in sample ||
                "event_slug" in sample);
        if (hasEventField) {
            query = {
                $and: [buildEventFilterQuery(cfg.eventFilter), combinedIdentity],
            };
        }
    }

    const regDoc = await collection.findOne(query);
    if (!regDoc) {
        return {
            configured: true,
            found: false,
            isRegistered: false,
            isMember: Boolean(memberMatch),
            participant: memberMatch,
        };
    }

    const normalized = normalizeRegistrationDoc(regDoc);

    // If the student was found in the event DB first (e.g. scanned their emailed QR with email/regNo)
    // and we didn't yet find them in ACE_REG using the raw qrToken, cross-check ACE_REG by their
    // email / aceId / phone to be 100% certain whether they are an ACM member!
    let resolvedMember = memberMatch;
    if (!resolvedMember && cfg.membersCollections.length > 0) {
        for (const candidateKey of [
            normalized.aceId,
            normalized.email,
            normalized.regNo,
            normalized.phone,
            normalized.verifyId,
        ]) {
            if (!candidateKey) continue;
            resolvedMember = await findInMembersCollections(cfg, candidateKey);
            if (resolvedMember) break;
        }
    }

    if (resolvedMember) {
        normalized.isMember = true;
        normalized.memberType = "ace";
        normalized.aceId = resolvedMember.aceId || normalized.aceId || normalized.regNo || null;
        normalized.email = normalized.email || resolvedMember.email;
        normalized.phone = normalized.phone || resolvedMember.phone;
        normalized.verifyId = normalized.verifyId || resolvedMember.verifyId || null;
        normalized.participantId = normalized.aceId || normalized.email || normalized.regNo || normalized.phone;
    }

    return {
        configured: true,
        found: true,
        isRegistered: normalized.isRegistered,
        isMember: normalized.isMember,
        participant: normalized,
    };
};

export const hasMongoRegistrationSource = (event) => {
    const cfg = resolveSourceConfig(event);
    const isEvolveX = /evolvex|evovlex/i.test(String(event?.eventName || ""));
    const explicitlyMongo =
        event?.checkIn?.participantSource === "mongodb" ||
        Boolean(String(event?.checkIn?.sourceConfig?.mongoCollection || "").trim());
    if (!explicitlyMongo && !isEvolveX) {
        return false;
    }
    return Boolean(cfg.collectionName || cfg.membersCollections.length > 0);
};
